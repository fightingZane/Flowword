using System.Runtime.InteropServices.WindowsRuntime;
using FlowWord.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.ApplicationModel.DataTransfer;
using Windows.Graphics;
using Windows.Graphics.Imaging;

namespace FlowWord.UI;

// ClipboardTools 处理主动剪贴板翻译、可选英文监听，以及只复制文字的框选 OCR
internal static class ClipboardTools
{
    internal const string AutoCopy = "native.autoClipboard";
    internal const string KeepLines = "native.silentOcrKeepLines";
    private static bool busy;
    private static CopyNotice? notice;

    public static void Start()
    {
        App.Host.ClipboardChanged += () => _ = OnCopy();
        App.Host.WatchClipboard(App.Settings.Flag(AutoCopy));
        App.Settings.Changed += patch => { if (patch.ContainsKey(AutoCopy)) App.Host.WatchClipboard(App.Settings.Flag(AutoCopy)); };
    }

    private static async Task OnCopy()
    {
        if (!App.Settings.Flag(AutoCopy) || GlobalText.Paused || ClipboardGrab.IgnoreNotification) return;
        var sequence = Win32.GetClipboardSequenceNumber();
        try
        {
            var data = Clipboard.GetContent();
            if (!data.Contains(StandardDataFormats.Text)) return;
            var text = Uia.SelectionConfigured(await data.GetTextAsync())?.Text;
            if (text is null || sequence != Win32.GetClipboardSequenceNumber() || ClipboardGrab.IgnoreNotification || !App.Settings.Flag(AutoCopy) || GlobalText.Paused) return;
            Win32.GetCursorPos(out var point);
            GlobalText.Selected(new GlobalText.Selection(text), point, toolbarOnly: true);
        }
        catch (Exception error) { App.Log(error); }
    }

    // Translate 按快捷键或菜单项处理当前剪贴板，图片在本机识别
    public static async Task Translate()
    {
        if (busy) return;
        busy = true;
        Win32.GetCursorPos(out var point);
        try
        {
            var data = Clipboard.GetContent();
            var englishOnly = LearningLanguageDetector.EnglishOnly(LearningLanguages.Enabled);
            var text = data.Contains(StandardDataFormats.Text) ? Uia.SelectionConfigured(await data.GetTextAsync())?.Text : null;
            if (text is null && data.Contains(StandardDataFormats.Bitmap))
            {
                using var stream = await (await data.GetBitmapAsync()).OpenReadAsync();
                var decoder = await BitmapDecoder.CreateAsync(stream);
                var shrink = Math.Min(1, 2800.0 / Math.Max(decoder.PixelWidth, decoder.PixelHeight));
                var transform = new BitmapTransform { ScaledWidth = (uint)Math.Max(1, decoder.PixelWidth * shrink), ScaledHeight = (uint)Math.Max(1, decoder.PixelHeight * shrink) };
                using var image = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied, transform, ExifOrientationMode.IgnoreExifOrientation, ColorManagementMode.DoNotColorManage);
                var pixels = new byte[image.PixelWidth * image.PixelHeight * 4];
                image.CopyToBuffer(pixels.AsBuffer());
                var recognized = englishOnly ? await OcrService.Best(pixels, image.PixelWidth, image.PixelHeight)
                    : (await OcrService.RecognizeConfigured(pixels, image.PixelWidth, image.PixelHeight)).Text;
                text = Uia.SelectionConfigured(recognized)?.Text;
            }
            if (text is null) { App.Host.Balloon("剪贴板翻译", englishOnly ? "请先复制一段英文或包含英文的图片（识别后最多 1500 字）。" : "请先复制学习语言范围内的文字或图片（识别后最多 1500 字）。"); return; }
            GlobalText.OpenCard(text, point, true);
        }
        catch (InvalidOperationException error) when (error.Message.StartsWith("没有装 ", StringComparison.Ordinal)) { App.Host.Balloon("剪贴板翻译", error.Message); }
        catch (Exception error) { App.Log(error); App.Host.Balloon("剪贴板翻译", "无法读取剪贴板，请重试。"); }
        finally { busy = false; }
    }

    // Recognize 识别冻结选区并复制，结果提示允许继续翻译
    public static async Task Recognize()
    {
        if (busy) return;
        busy = true;
        try
        {
            var picked = await App.Capture.PickScreen("框选要复制的文字 · Esc 取消");
            if (picked is not { } result) return;
            await RecognizeArea(result.Shot, result.Area);
        }
        catch (InvalidOperationException error) when (error.Message.StartsWith("没有装 ", StringComparison.Ordinal)) { App.Host.Balloon("静默识别", error.Message); }
        catch (Exception error) { App.Log(error); App.Host.Balloon("静默识别", "识别或复制失败，请重试。"); }
        finally { busy = false; }
    }

    internal static bool NoticeOpen => notice?.IsOpen == true;

    internal static async Task<string?> RecognizeArea(ScreenShot shot, Win32.RECT area)
    {
        var crop = shot.Crop(area.Left - shot.Bounds.Left, area.Top - shot.Bounds.Top, area.Width, area.Height);
        var text = LearningLanguageDetector.EnglishOnly(LearningLanguages.Enabled)
            ? await OcrService.Best(crop.Pixels, crop.Width, crop.Height, keepLines: App.Settings.Flag(KeepLines))
            : (await OcrService.RecognizeConfigured(crop.Pixels, crop.Width, crop.Height)).Text;
        if (string.IsNullOrWhiteSpace(text)) { App.Host.Balloon("静默识别", "没有识别到文字，剪贴板保留原内容。"); return null; }
        ClipboardGrab.WriteText(text);
        notice ??= new CopyNotice();
        notice.Present(text, new Win32.POINT { X = area.Right, Y = area.Bottom });
        return text;
    }

    private sealed class CopyNotice : FloatWindow
    {
        private readonly TextBlock message = Ui.Caption("");
        private string text = "";
        private Win32.POINT point;
        private int version;

        public CopyNotice() : base($"{Brand.Name} 已复制", true, false)
        {
            var translate = Ui.Button("翻译", "\uE8C1", () => { Hide(); GlobalText.OpenCard(text, point, true); });
            var root = new Border { Child = Ui.Row(8, message, translate), Padding = new Thickness(8), Background = Ui.Res("SolidBackgroundFillColorBaseBrush") };
            Theme.Apply(root);
            Theme.Changed += () => DispatcherQueue?.TryEnqueue(() => { Theme.Apply(root); root.Background = Ui.Res("SolidBackgroundFillColorBaseBrush"); message.Foreground = Ui.Secondary; });
            Content = root;
        }

        public async void Present(string value, Win32.POINT at)
        {
            text = value; point = at;
            message.Text = $"已复制 {value.Length} 字";
            var (_, work, scale) = Win32.MonitorAt(at);
            var width = Math.Min((int)(216 * scale), work.Width);
            var height = Math.Min((int)(50 * scale), work.Height);
            ShowAt(new RectInt32(Math.Clamp(at.X, work.Left, work.Right - width), Math.Clamp(at.Y + 8, work.Top, work.Bottom - height), width, height));
            var current = ++version;
            await Task.Delay(5000);
            if (current == version) Hide();
        }
    }
}
