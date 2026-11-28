using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using FlowWord.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.Graphics;

namespace FlowWord.UI;

// LiveCaptionMode 读取 Windows 在本机生成的实时辅助字幕：
// - 支持显式「听写模式」（显示可拖动/穿透的底部字幕条）和「悬浮球自动听写」后台模式（检测到媒体播放时在后台运行并移出屏幕）
// - 为每一句定稿字幕和正在说的当前句记录媒体时间范围，供悬浮球直接整句捕获与「重读本句」
internal static class LiveCaptionMode
{
    public sealed record Entry(string Text, double? Start, double? End, DateTimeOffset CapturedAt);

    private const string ClassName = "LiveCaptionsDesktopWindow";
    private static CancellationTokenSource? running, autoWatcher;
    private static CaptionStrip? strip;
    private static IntPtr window;
    private static Win32.RECT? original;
    private static bool opened, hitThrough, showStrip;
    private static readonly List<Entry> history = new();
    private static string[] visible = [];
    private static string activePartial = "";
    private static double? partialStart;
    private static DateTimeOffset partialUpdatedAt;

    public static bool Active => running is not null;
    public static bool ManualActive => running is not null && showStrip;
    public static bool ClickThrough => hitThrough;
    public static bool AutoBackground => (App.Settings.Get("native.subtitle") as JsonObject)?["autoLiveCaptions"]?.GetValue<bool>() == true;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindow(string className, string? name);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);

    // SyncAutoBackground 按设置启动或停止「悬浮球自动听写」后台监听（默认关闭）
    public static void SyncAutoBackground()
    {
        if (!AutoBackground || !OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22621))
        {
            var old = autoWatcher; autoWatcher = null; old?.Cancel(); old?.Dispose();
            if (Active && !showStrip) Stop(keepAutoWatcher: true);
            return;
        }
        if (autoWatcher is not null) return;
        var cts = autoWatcher = new CancellationTokenSource();
        _ = Task.Run(async () =>
        {
            while (!cts.IsCancellationRequested)
            {
                try
                {
                    await Task.Delay(1500, cts.Token);
                    if (cts.IsCancellationRequested || !AutoBackground) break;
                    if (!Active && await MediaControl.AnyPlayingAsync())
                    {
                        App.Shell?.DispatcherQueue.TryEnqueue(() =>
                        {
                            if (!Active && AutoBackground) _ = StartAsync(backgroundOnly: true);
                        });
                    }
                }
                catch (OperationCanceledException) { break; }
                catch (Exception error) { App.Log(error); }
            }
        });
    }

    public static async Task Toggle()
    {
        if (ManualActive)
        {
            if (AutoBackground) { showStrip = false; strip?.Hide(); }
            else Stop(keepAutoWatcher: true);
            return;
        }
        if (Active)
        {
            showStrip = true;
            strip ??= new CaptionStrip();
            strip.SetText(history.Count > 0 ? string.Join('\n', history.TakeLast(2).Select(item => item.Text)) : "等待英文语音…");
            strip.SetClickThrough(hitThrough);
            return;
        }
        await StartAsync(backgroundOnly: false);
    }

    public static async Task StartAsync(bool backgroundOnly)
    {
        if (Active) return;
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22621))
        {
            if (!backgroundOnly) App.Host.Balloon("听写模式", "需要 Windows 11 22H2 或更新版本。");
            return;
        }
        showStrip = !backgroundOnly;
        var run = running = new CancellationTokenSource();
        history.Clear(); visible = []; activePartial = ""; partialStart = null;
        try
        {
            window = FindWindow(ClassName, null);
            if (window == IntPtr.Zero)
            {
                using var launch = Process.Start(new ProcessStartInfo(System.IO.Path.Combine(Environment.SystemDirectory, "LiveCaptions.exe")) { UseShellExecute = true });
                opened = true;
                for (var attempt = 0; attempt < 25 && window == IntPtr.Zero; attempt++)
                {
                    await Task.Delay(300, run.Token);
                    window = FindWindow(ClassName, null);
                }
            }
            if (window == IntPtr.Zero) { if (!backgroundOnly) Help(); return; }
            var activeWindow = window;
            if (showStrip)
            {
                strip ??= new CaptionStrip();
                strip.SetText("等待英文语音…"); strip.SetClickThrough(hitThrough);
            }
            var missingSince = Environment.TickCount64;
            var warned = false;
            var prior = "";
            while (!run.IsCancellationRequested && Win32.IsWindow(activeWindow))
            {
                var raw = await Uia.NamedText(activeWindow, "CaptionsTextBlock");
                if (run.IsCancellationRequested) break;
                if (!string.IsNullOrWhiteSpace(raw) && SubtitleLocator.English(raw))
                {
                    if (!original.HasValue && Win32.GetWindowRect(activeWindow, out var bounds))
                    {
                        const int virtualHeight = 79, virtualTop = 77;
                        var offscreen = GetSystemMetrics(virtualTop) + GetSystemMetrics(virtualHeight) + 64;
                        if (Win32.SetWindowPos(activeWindow, IntPtr.Zero, bounds.Left, offscreen, 0, 0, Win32.SWP_NOSIZE | Win32.SWP_NOZORDER | Win32.SWP_NOACTIVATE)) original = bounds;
                        if (showStrip) strip?.SetText("等待第一句完整字幕…");
                    }
                    var mediaPos = await MediaControl.ActivePositionAsync();
                    IngestRaw(raw, prior, mediaPos);
                    prior = Regex.Replace(raw, @"\s+", " ").Trim();
                    if (showStrip && history.Count > 0) strip?.SetText(string.Join('\n', history.TakeLast(2).Select(item => item.Text)));
                    missingSince = Environment.TickCount64;
                    warned = false;
                }
                else if (!warned && !backgroundOnly && Environment.TickCount64 - missingSince > 20_000)
                {
                    warned = true; Help();
                    if (showStrip && history.Count == 0) strip?.SetText("请在 Windows 实时辅助字幕中启用英文语音包");
                }
                await Task.Delay(300, run.Token);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception error) { App.Log(error); if (!backgroundOnly) Help(); }
        finally { if (running == run) Stop(keepAutoWatcher: true); run.Dispose(); }
    }

    // IngestRaw 解析实时字幕文本：记录已定稿句子及当前正在说句子的起止媒体时间
    internal static void IngestRaw(string raw, string priorNormalized, double? mediaPos)
    {
        var normalized = Regex.Replace(raw, @"\s+", " ").Trim();
        var lines = Finalized(raw);
        var trailing = TrailingPartial(normalized, lines);
        if (lines.Length > 0 && normalized.EndsWith(lines[^1], StringComparison.OrdinalIgnoreCase) && priorNormalized != normalized)
        {
            trailing = lines[^1];
            lines = lines[..^1];
        }

        var overlap = Math.Min(visible.Length, lines.Length);
        while (overlap > 0 && !visible.TakeLast(overlap).SequenceEqual(lines.Take(overlap), StringComparer.OrdinalIgnoreCase)) overlap--;
        var now = DateTimeOffset.UtcNow;
        foreach (var line in lines.Skip(overlap))
        {
            if (history.Count > 0 && SubtitleLocator.SameLine(history[^1].Text, line)) continue;
            var estimate = Math.Clamp(line.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length * 0.35, 1.2, 16.0);
            var end = mediaPos;
            double? start = partialStart is { } ps && (end is null || ps <= end)
                ? ps
                : end is { } e ? Math.Max(0, e - estimate) : null;
            history.Add(new Entry(line, start, end, now));
            while (history.Count > 32) history.RemoveAt(0);
            partialStart = null;
        }
        if (lines.Length > 0) visible = lines;

        if (!string.IsNullOrWhiteSpace(trailing) && SubtitleLocator.English(trailing))
        {
            if (string.IsNullOrEmpty(activePartial) || !trailing.StartsWith(activePartial[..Math.Min(activePartial.Length, 12)], StringComparison.OrdinalIgnoreCase))
                partialStart = mediaPos;
            activePartial = trailing;
            partialUpdatedAt = now;
        }
        else
        {
            activePartial = "";
            partialStart = null;
        }
    }

    private static string TrailingPartial(string normalized, string[] finalized)
    {
        if (finalized.Length == 0) return normalized;
        var last = finalized[^1];
        var idx = normalized.LastIndexOf(last, StringComparison.OrdinalIgnoreCase);
        return idx >= 0 ? normalized[(idx + last.Length)..].Trim() : "";
    }

    internal static string[] Finalized(string text)
    {
        var plain = Regex.Replace(text, @"\s+", " ").Trim();
        return Regex.Matches(plain, "[^.!?]+[.!?]+[\"'”’)]*(?=\\s|$)").Select(match => match.Value.Trim())
            .Where(line => line.Length <= 1500 && Uia.SelectionEnglish(line) is not null).ToArray();
    }

    // TrySnapshot 为悬浮球获取当前正在说或刚刚定稿的整句列表及其媒体时间范围
    public static (List<Entry> Entries, int ActiveIndex)? TrySnapshot(double? clickMediaTime, bool requireFresh)
    {
        if (!Active && history.Count == 0 && string.IsNullOrEmpty(activePartial)) return null;
        var now = DateTimeOffset.UtcNow;
        var list = history.ToList();
        if (!string.IsNullOrWhiteSpace(activePartial)
            && SubtitleLocator.English(activePartial)
            && activePartial.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length >= 2
            && (now - partialUpdatedAt).TotalSeconds <= 10
            && (list.Count == 0 || !SubtitleLocator.SameLine(list[^1].Text, activePartial)))
        {
            var estimate = Math.Clamp(activePartial.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length * 0.35, 1.2, 14.0);
            var end = clickMediaTime;
            var start = partialStart ?? (end is { } e ? Math.Max(0, e - estimate) : (double?)null);
            list.Add(new Entry(activePartial, start, end, partialUpdatedAt));
        }
        if (list.Count == 0) return null;
        if (requireFresh && (now - list[^1].CapturedAt).TotalSeconds > 20) return null;
        return (list, list.Count - 1);
    }

    // TestSeed 供自动化测试注入带时间戳的实时字幕缓存
    internal static void TestSeed(IEnumerable<Entry> entries)
    {
        history.Clear();
        history.AddRange(entries);
        activePartial = "";
        partialStart = null;
    }

    private static void Help() => App.Host.Balloon("听写模式", "按 Win+Ctrl+L 开启 Windows 实时辅助字幕，选英语并下载语言包，再播放英文声音。");

    public static void Stop(bool keepAutoWatcher = false)
    {
        if (!keepAutoWatcher)
        {
            var watcher = autoWatcher; autoWatcher = null; watcher?.Cancel(); watcher?.Dispose();
        }
        var run = running; running = null; run?.Cancel();
        showStrip = false;
        strip?.Hide();
        if (window != IntPtr.Zero && Win32.IsWindow(window))
        {
            if (opened) PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero);
            else if (original is { } bounds) Win32.SetWindowPos(window, IntPtr.Zero, bounds.Left, bounds.Top, bounds.Width, bounds.Height, Win32.SWP_NOZORDER | Win32.SWP_NOACTIVATE);
        }
        window = IntPtr.Zero; original = null; opened = false;
    }

    public static void ToggleClickThrough() { hitThrough = !hitThrough; strip?.SetClickThrough(hitThrough); }

    public static async Task<bool> OpenSentence(SubtitleController controller)
    {
        if (!ManualActive) return false;
        var snap = TrySnapshot(await MediaControl.ActivePositionAsync(), requireFresh: false);
        if (snap is { } data) await controller.PresentLive(data.Entries, data.ActiveIndex);
        else await controller.PresentLive((string?)null);
        return true;
    }

    private sealed class CaptionStrip : FloatWindow
    {
        private readonly TextBlock label = Ui.Text("", 17);
        private RectInt32? last;

        public CaptionStrip() : base($"{Brand.Name} 实时字幕", true, false)
        {
            var root = new Border { Child = label, Padding = new Thickness(18, 9, 18, 9), Background = Ui.Res("SolidBackgroundFillColorBaseBrush") };
            Theme.Apply(root);
            Theme.Changed += () => DispatcherQueue?.TryEnqueue(() => { Theme.Apply(root); root.Background = Ui.Res("SolidBackgroundFillColorBaseBrush"); });
            root.PointerPressed += (_, args) => { if (args.GetCurrentPoint(root).Properties.IsLeftButtonPressed) Win32.BeginDrag(Hwnd); };
            AppWindow.Changed += (_, args) => { if (IsOpen && args.DidPositionChange) last = new RectInt32(AppWindow.Position.X, AppWindow.Position.Y, AppWindow.Size.Width, AppWindow.Size.Height); };
            Content = root;
        }

        public void SetText(string text)
        {
            label.Text = text;
            if (IsOpen) return;
            var (_, work, scale) = Win32.CursorMonitor();
            var width = Math.Min((int)(760 * scale), work.Width);
            var height = Math.Min((int)(110 * scale), work.Height);
            ShowAt(last ?? new RectInt32(work.Left + (work.Width - width) / 2, work.Bottom - height - (int)(18 * scale), width, height));
        }

        public void SetClickThrough(bool enabled)
        {
            const int transparent = 0x20;
            var styles = Win32.GetWindowLong(Hwnd, Win32.GWL_EXSTYLE);
            Win32.SetWindowLong(Hwnd, Win32.GWL_EXSTYLE, enabled ? styles | transparent | Win32.WS_EX_LAYERED : styles & ~(transparent | Win32.WS_EX_LAYERED));
            if (enabled) SetLayeredWindowAttributes(Hwnd, 0, 255, 2);
        }

        [DllImport("user32.dll")] private static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint color, byte alpha, uint flags);
    }
}
