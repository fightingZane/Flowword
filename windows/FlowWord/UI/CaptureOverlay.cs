using System.Diagnostics;
using System.Runtime.InteropServices.WindowsRuntime;
using FlowWord.Core;
using Microsoft.UI;
using Microsoft.UI.Input;
using Microsoft.UI.Text;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using Microsoft.UI.Xaml.Media.Imaging;
using Microsoft.UI.Xaml.Shapes;
using Windows.Foundation;
using Windows.Graphics.Imaging;
using Windows.System;

namespace FlowWord.UI;

// CaptureController 负责全局框选翻译：按键时复制光标所在屏幕，显示预建的框选层，松手后交给结果卡
internal sealed class CaptureController
{
    private CaptureOverlay? overlay;
    private bool busy;
    public string LastTiming { get; private set; } = "";

    // IsOpen 框选层正在显示；Closed 在框选层隐藏（完成、取消或交接给结果卡）时触发
    public bool IsOpen => overlay?.IsOpen == true;
    public event Action? Closed;

    // Prewarm 启动后先建好隐藏的框选层，按键时不用再创建窗口
    public void Prewarm() => Ensure();

    [System.Diagnostics.CodeAnalysis.MemberNotNull(nameof(overlay))]
    private void Ensure()
    {
        if (overlay is not null) return;
        overlay = new CaptureOverlay();
        overlay.Hidden += () => Closed?.Invoke();
    }

    // Start 开始一次框选；hideMain 为真时先收起主窗口（从主窗口按钮触发时主窗口通常挡在前面）
    public async Task Start(bool hideMain = false)
    {
        if (busy || overlay?.IsOpen == true) return;
        busy = true; var watch = Stopwatch.StartNew();
        try
        {
            if (App.Settings.Get("flowword.image.settings.v1")?["enabled"]?.GetValue<bool>() == false) { App.Shell?.Notice("框选翻译已在设置中关闭", true); return; }
            if (hideMain && App.Shell is { } shell && shell.Visible) { shell.HideToTray(silent: true); await Task.Delay(200); }
            var (bounds, _, scale) = Win32.CursorMonitor();
            var shot = ScreenCapture.CaptureMonitor(bounds, scale);
            var grabbed = watch.ElapsedMilliseconds;
            Ensure();
            await overlay.Present(shot, App.Settings.Get("desktopCapture")?["confirm"]?.ToString() == "enter", DesktopLearningSource.FromWindow(Win32.GetForegroundWindow(), "capture"));
            LastTiming = $"截屏 {grabbed} ms，显示框选层 {watch.ElapsedMilliseconds} ms";
        }
        catch (Exception error) { App.Shell?.Notice("框选失败：" + error.Message, true); }
        finally { busy = false; }
    }

    // PickRegion 让用户在 at 所在屏幕上框一块区域（例如字幕位置），返回物理像素矩形；取消时返回 null
    public async Task<Win32.RECT?> PickRegion(string hint, Win32.POINT? at = null)
        => (await PickScreen(hint, at))?.Area;

    // PickScreen 返回框选时冻结的原始画面及选区，供只取文字的入口复用
    public async Task<(ScreenShot Shot, Win32.RECT Area)?> PickScreen(string hint, Win32.POINT? at = null)
    {
        if (busy || overlay?.IsOpen == true) return null;
        busy = true;
        try
        {
            var (bounds, _, scale) = at is { } point ? Win32.MonitorAt(point) : Win32.CursorMonitor();
            var shot = ScreenCapture.CaptureMonitor(bounds, scale);
            Ensure();
            return await overlay.Pick(shot, hint) is { } area ? (shot, area) : null;
        }
        finally { busy = false; }
    }

    // TestCapture 自动化测试用：截取 x、y、width、height（物理像素）所在屏幕，直接按该矩形完成框选，等结果卡识别完成后返回耗时与识别文字
    public async Task<System.Text.Json.Nodes.JsonObject> TestCapture(int x, int y, int width, int height, ScreenShot? fixture = null)
    {
        var watch = Stopwatch.StartNew();
        var (bounds, _, scale) = Win32.MonitorAt(new Win32.POINT { X = x + width / 2, Y = y + height / 2 });
        var shot = fixture ?? ScreenCapture.CaptureMonitor(bounds, scale); var grabbed = watch.ElapsedMilliseconds;
        Ensure(); await overlay.Present(shot, false); var shown = watch.ElapsedMilliseconds;
        var geometry = overlay.TestGeometry();
        var card = await overlay.FinishPhysical(x - bounds.Left, y - bounds.Top, width, height); var handed = watch.ElapsedMilliseconds;
        if (card is null) return new System.Text.Json.Nodes.JsonObject { ["ok"] = false, ["error"] = "结果卡未创建" };
        await Task.WhenAny(card.Ready, Task.Delay(20000)); var recognized = watch.ElapsedMilliseconds;
        return new System.Text.Json.Nodes.JsonObject { ["ok"] = true, ["grabMs"] = grabbed, ["overlayMs"] = shown, ["cardMs"] = handed, ["ocrMs"] = recognized, ["text"] = card.RecognizedText, ["overlayOpen"] = overlay.IsOpen, ["overlayGeometry"] = geometry, ["cardBounds"] = $"{card.AppWindow.Position.X},{card.AppWindow.Position.Y} {card.AppWindow.Size.Width}x{card.AppWindow.Size.Height}" };
    }

    // TestLayout 在指定显示器上用合成像素验证显示几何，无需读取用户桌面
    internal async Task<System.Text.Json.Nodes.JsonObject> TestLayout(int x, int y)
    {
        var (bounds, _, scale) = Win32.MonitorAt(new Win32.POINT { X = x, Y = y });
        var width = bounds.Right - bounds.Left;
        var height = bounds.Bottom - bounds.Top;
        Ensure();
        try
        {
            await overlay.Present(new ScreenShot(new byte[checked(width * height * 4)], width, height, bounds, scale), false);
            return overlay.TestGeometry();
        }
        finally { overlay.Close(); }
    }
}

// CaptureOverlay 是冻结画面上的框选层：拖动框选、松手即识别（可改为 Enter 确认并微调），带放大镜；
// 确认后选区沿弧线飞到结果卡顶部，再与结果卡窗口交接
internal sealed class CaptureOverlay : Window
{
    private readonly Grid surface = new() { Background = new SolidColorBrush(Colors.Black) };
    private readonly Canvas canvas = new() { Background = new SolidColorBrush(Colors.Transparent) };
    private readonly Image frozen = new() { Stretch = Stretch.Fill, IsHitTestVisible = false };
    private readonly Microsoft.UI.Xaml.Shapes.Path dim = new() { Fill = new SolidColorBrush(Windows.UI.Color.FromArgb(0x73, 0, 0, 0)), IsHitTestVisible = false };
    private readonly Rectangle frame = new() { Stroke = new SolidColorBrush(Colors.White), StrokeThickness = 1.5, IsHitTestVisible = false, Visibility = Visibility.Collapsed };
    private readonly Border sizeLabel = new() { Background = new SolidColorBrush(Windows.UI.Color.FromArgb(0xF5, 0x2C, 0x2C, 0x2C)), CornerRadius = new CornerRadius(4), Padding = new Thickness(8, 3, 8, 4), IsHitTestVisible = false, Visibility = Visibility.Collapsed };
    private readonly TextBlock sizeText = new() { Foreground = new SolidColorBrush(Colors.White), FontSize = 13 };
    private readonly Border hud = new() { Background = new SolidColorBrush(Windows.UI.Color.FromArgb(0xF5, 0x2C, 0x2C, 0x2C)), CornerRadius = new CornerRadius(8), Padding = new Thickness(16, 8, 16, 9), BorderBrush = new SolidColorBrush(Windows.UI.Color.FromArgb(0x20, 255, 255, 255)), BorderThickness = new Thickness(1) };
    private readonly TextBlock hudText = new() { Foreground = new SolidColorBrush(Colors.White), FontSize = 14 };
    private readonly Canvas loupe = new() { Width = 120, Height = 100, IsHitTestVisible = false, Visibility = Visibility.Collapsed };
    private readonly Image loupeImage = new() { Stretch = Stretch.Fill };
    private readonly TextBlock loupeText = new() { Foreground = new SolidColorBrush(Colors.White), FontSize = 12 };
    private readonly List<Ellipse> handles = new();
    private SoftwareBitmapSource? source;
    private DesktopLearningSource? learningSource;
    private ScreenShot? shot;
    private Rect? selection;
    private Point anchor; private Rect startRect; private string gesture = "";
    private bool enterMode, flying;
    private TaskCompletionSource<Win32.RECT?>? picking;
    private string? pickHint;
    private IntPtr hwnd;
    public bool IsOpen { get; private set; }
    public event Action? Hidden;

    public CaptureOverlay()
    {
        Title = "FloWord 框选";
        hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);
        var presenter = OverlappedPresenter.Create(); presenter.SetBorderAndTitleBar(false, false); presenter.IsResizable = false; presenter.IsMaximizable = false; presenter.IsMinimizable = false; presenter.IsAlwaysOnTop = true;
        AppWindow.SetPresenter(presenter); try { AppWindow.IsShownInSwitchers = false; } catch { Win32.ToolWindow(hwnd); }
        Win32.StripFrame(hwnd);
        Win32.FillClient(hwnd);
        surface.Children.Add(frozen); surface.Children.Add(canvas);
        canvas.Children.Add(dim); canvas.Children.Add(frame);
        sizeLabel.Child = sizeText; canvas.Children.Add(sizeLabel);
        for (var i = 0; i < 8; i++) { var handle = new Ellipse { Width = 14, Height = 14, Fill = new SolidColorBrush(Ui.Hex("#005FB8")), Stroke = new SolidColorBrush(Colors.White), StrokeThickness = 2.5, Visibility = Visibility.Collapsed, Tag = i }; handles.Add(handle); canvas.Children.Add(handle); }
        loupe.Clip = new RectangleGeometry { Rect = new Rect(0, 0, 120, 100) };
        loupe.Children.Add(loupeImage);
        loupe.Children.Add(new Rectangle { Width = 120, Height = 1, Fill = new SolidColorBrush(Windows.UI.Color.FromArgb(0xCC, 0x60, 0xCD, 0xFF)), Margin = new Thickness(0, 50, 0, 0) });
        loupe.Children.Add(new Rectangle { Width = 1, Height = 100, Fill = new SolidColorBrush(Windows.UI.Color.FromArgb(0xCC, 0x60, 0xCD, 0xFF)), Margin = new Thickness(60, 0, 0, 0) });
        var loupeFrame = new Border { Child = loupe, BorderBrush = new SolidColorBrush(Colors.White), BorderThickness = new Thickness(2), CornerRadius = new CornerRadius(6), IsHitTestVisible = false };
        var loupeBox = new StackPanel { Spacing = 4, IsHitTestVisible = false, Visibility = Visibility.Collapsed };
        loupeBox.Children.Add(loupeFrame); loupeBox.Children.Add(new Border { Child = loupeText, Background = new SolidColorBrush(Windows.UI.Color.FromArgb(0xF5, 0x2C, 0x2C, 0x2C)), CornerRadius = new CornerRadius(4), Padding = new Thickness(6, 2, 6, 3), HorizontalAlignment = HorizontalAlignment.Center });
        canvas.Children.Add(loupeBox); loupeHost = loupeBox;
        hud.Child = hudText; canvas.Children.Add(hud);
        Content = surface;
        canvas.SizeChanged += (_, args) =>
        {
            if (shot is null || flying) return;
            if (gesture.Length > 0) { canvas.ReleasePointerCaptures(); Reset(); }
            else if (selection is { } active && args.PreviousSize.Width > 0 && args.PreviousSize.Height > 0)
            {
                var x = args.NewSize.Width / args.PreviousSize.Width;
                var y = args.NewSize.Height / args.PreviousSize.Height;
                Select(new Rect(active.X * x, active.Y * y, active.Width * x, active.Height * y));
            }
            Layout();
        };
        canvas.PointerPressed += OnPressed; canvas.PointerMoved += OnMoved; canvas.PointerReleased += OnReleased;
        canvas.KeyDown += OnKey; canvas.IsTabStop = true;
        canvas.RightTapped += (_, args) => { args.Handled = true; if (flying) return; if (selection is not null) Reset(); else Close(); };
        Closed += (_, args) => { args.Handled = true; Hide(); };
    }

    private readonly StackPanel loupeHost;
    private double ViewWidth => Math.Max(1, canvas.ActualWidth);
    private double ViewHeight => Math.Max(1, canvas.ActualHeight);
    private double PixelX => (shot?.Width ?? ViewWidth) / ViewWidth;
    private double PixelY => (shot?.Height ?? ViewHeight) / ViewHeight;

    // Present 显示冻结画面 screenshot；enter 为真时松手后先调整，按 Enter 才识别
    public async Task Present(ScreenShot screenshot, bool enter, DesktopLearningSource? origin = null)
    {
        learningSource = origin;
        picking?.TrySetResult(null); picking = null; pickHint = null;
        await Show(screenshot, enter);
    }

    // Pick 框选模式：只返回用户框住的区域（物理像素、桌面坐标），不识别
    public async Task<Win32.RECT?> Pick(ScreenShot screenshot, string hint)
    {
        picking?.TrySetResult(null);
        var pending = new TaskCompletionSource<Win32.RECT?>();
        picking = pending; pickHint = hint;
        await Show(screenshot, false);
        return await pending.Task;
    }

    private async Task Show(ScreenShot screenshot, bool enter)
    {
        shot = screenshot; enterMode = enter; flying = false; IsOpen = true;
        try
        {
            using var bitmap = SoftwareBitmap.CreateCopyFromBuffer(screenshot.Pixels.AsBuffer(), BitmapPixelFormat.Bgra8, screenshot.Width, screenshot.Height, BitmapAlphaMode.Premultiplied);
            source = new SoftwareBitmapSource(); await source.SetBitmapAsync(bitmap);
            frozen.Source = source; loupeImage.Source = source;
            var bounds = new Windows.Graphics.RectInt32(screenshot.Bounds.Left, screenshot.Bounds.Top, screenshot.Width, screenshot.Height);
            Ui.Place(AppWindow, bounds);
            var scale = surface.XamlRoot?.RasterizationScale ?? screenshot.Scale;
            var size = new Size(bounds.Width / scale, bounds.Height / scale);
            surface.HorizontalAlignment = HorizontalAlignment.Left;
            surface.VerticalAlignment = VerticalAlignment.Top;
            surface.Width = size.Width;
            surface.Height = size.Height;
            surface.Measure(size);
            surface.Arrange(new Rect(0, 0, size.Width, size.Height));
            Reset();
            AppWindow.Show(true); Activate(); Win32.SetForegroundWindow(hwnd);
            Ui.Place(AppWindow, bounds);
            if (surface.XamlRoot is { } root)
            {
                root.Changed -= OnRootChanged;
                root.Changed += OnRootChanged;
            }
            SyncSurface();
            surface.UpdateLayout();
            canvas.Focus(FocusState.Programmatic);
        }
        catch { Hide(); throw; }
    }

    // OnRootChanged 在缩放改变或窗口布局完成后同步冻结画面的逻辑尺寸
    private void OnRootChanged(XamlRoot sender, XamlRootChangedEventArgs args) => SyncSurface();

    // SyncSurface 用当前 XAML 比例定尺寸，选区另外按画布实际尺寸回算到截图像素
    private void SyncSurface()
    {
        if (shot is null || surface.XamlRoot is not { } root) return;
        var width = shot.Width / root.RasterizationScale;
        var height = shot.Height / root.RasterizationScale;
        if (surface.Width != width) surface.Width = width;
        if (surface.Height != height) surface.Height = height;
    }

    private void Layout()
    {
        loupeImage.Width = ViewWidth * 4; loupeImage.Height = ViewHeight * 4;
        UpdateDim();
        Canvas.SetLeft(hud, Math.Max(12, (ViewWidth - hud.ActualWidth) / 2));
    }

    // TestGeometry 读取框选窗口的物理尺寸和冻结画面的实际布局尺寸，供跨屏回归断言使用
    public System.Text.Json.Nodes.JsonObject TestGeometry()
    {
        var scale = surface.XamlRoot?.RasterizationScale ?? shot?.Scale ?? 1;
        Win32.GetClientRect(hwnd, out var client);
        var origin = new Win32.POINT();
        Win32.ClientToScreen(hwnd, ref origin);
        return new() {
            ["width"] = AppWindow.Size.Width, ["height"] = AppWindow.Size.Height,
            ["imageWidth"] = frozen.ActualWidth * scale, ["imageHeight"] = frozen.ActualHeight * scale,
            ["screenWidth"] = shot?.Width, ["screenHeight"] = shot?.Height,
            ["clientWidth"] = client.Width, ["clientHeight"] = client.Height,
            ["clientLeft"] = origin.X, ["clientTop"] = origin.Y, ["screenLeft"] = shot?.Bounds.Left, ["screenTop"] = shot?.Bounds.Top,
        };
    }

    private void Reset()
    {
        selection = null; gesture = ""; frame.Visibility = Visibility.Collapsed; sizeLabel.Visibility = Visibility.Collapsed; foreach (var handle in handles) handle.Visibility = Visibility.Collapsed;
        dim.Opacity = 1; loupeHost.Visibility = Visibility.Collapsed;
        hudText.Text = pickHint ?? (enterMode ? "拖动框选英文 · 松手后可调整 · Enter 识别翻译 · 右键或 Esc 取消" : "拖动框选英文，松手即识别翻译 · 右键或 Esc 取消");
        hud.Visibility = Visibility.Visible;
        hud.UpdateLayout(); Layout(); Canvas.SetTop(hud, 14);
    }

    // Close 取消框选：隐藏窗口并丢掉截图
    public new void Close() { if (flying) return; Hide(); }

    private void Hide()
    {
        IsOpen = false; AppWindow.Hide();
        if (surface.XamlRoot is { } root) root.Changed -= OnRootChanged;
        picking?.TrySetResult(null); picking = null; pickHint = null; frozen.Source = null; loupeImage.Source = null; source?.Dispose(); source = null; shot = null;
        Hidden?.Invoke();
    }

    private void OnKey(object sender, KeyRoutedEventArgs args)
    {
        if (flying) return;
        if (args.Key == VirtualKey.Escape) { Close(); return; }
        if (args.Key == VirtualKey.Enter && selection is { } current) { _ = Finish(current); return; }
        var step = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Shift).HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down) ? 10 : 1;
        if (selection is { } rect && args.Key is VirtualKey.Left or VirtualKey.Right or VirtualKey.Up or VirtualKey.Down)
        {
            var dx = args.Key == VirtualKey.Left ? -step : args.Key == VirtualKey.Right ? step : 0; var dy = args.Key == VirtualKey.Up ? -step : args.Key == VirtualKey.Down ? step : 0;
            Select(new Rect(Math.Clamp(rect.X + dx, 0, ViewWidth - rect.Width), Math.Clamp(rect.Y + dy, 0, ViewHeight - rect.Height), rect.Width, rect.Height));
            args.Handled = true;
        }
    }

    private void OnPressed(object sender, PointerRoutedEventArgs args)
    {
        if (flying) return;
        var point = args.GetCurrentPoint(canvas);
        if (!point.Properties.IsLeftButtonPressed) return;
        canvas.CapturePointer(args.Pointer); anchor = point.Position;
        var handle = (args.OriginalSource as Ellipse)?.Tag as int?;
        if (handle is not null && selection is not null) { gesture = "h" + handle; startRect = selection.Value; }
        else if (selection is { } rect && enterMode && rect.Contains(anchor)) { gesture = "move"; startRect = rect; }
        else { gesture = "draw"; Select(new Rect(anchor, anchor)); hud.Visibility = Visibility.Collapsed; }
    }

    private void OnMoved(object sender, PointerRoutedEventArgs args)
    {
        if (flying) return;
        var point = args.GetCurrentPoint(canvas).Position;
        ShowLoupe(point);
        if (gesture.Length == 0) return;
        if (gesture == "draw") Select(new Rect(new Point(Math.Clamp(anchor.X, 0, ViewWidth), Math.Clamp(anchor.Y, 0, ViewHeight)), new Point(Math.Clamp(point.X, 0, ViewWidth), Math.Clamp(point.Y, 0, ViewHeight))));
        else if (gesture == "move") Select(new Rect(Math.Clamp(startRect.X + point.X - anchor.X, 0, ViewWidth - startRect.Width), Math.Clamp(startRect.Y + point.Y - anchor.Y, 0, ViewHeight - startRect.Height), startRect.Width, startRect.Height));
        else
        {
            var index = int.Parse(gesture[1..]); double left = startRect.Left, top = startRect.Top, right = startRect.Right, bottom = startRect.Bottom; double dx = point.X - anchor.X, dy = point.Y - anchor.Y;
            if (index is 0 or 6 or 7) left = Math.Min(right - 12, left + dx); if (index is 2 or 3 or 4) right = Math.Max(left + 12, right + dx);
            if (index is 0 or 1 or 2) top = Math.Min(bottom - 12, top + dy); if (index is 4 or 5 or 6) bottom = Math.Max(top + 12, bottom + dy);
            Select(new Rect(new Point(Math.Max(0, left), Math.Max(0, top)), new Point(Math.Min(ViewWidth, right), Math.Min(ViewHeight, bottom))));
        }
    }

    private void OnReleased(object sender, PointerRoutedEventArgs args)
    {
        canvas.ReleasePointerCapture(args.Pointer);
        var was = gesture; gesture = "";
        if (flying || selection is not { } rect) return;
        if (rect.Width < 8 || rect.Height < 8) { if (was == "draw") Reset(); return; }
        if (!enterMode && was == "draw") { _ = Finish(rect); return; }
        foreach (var handle in handles) handle.Visibility = Visibility.Visible; PlaceHandles(rect);
        hudText.Text = "拖动选框移动 · 拖动圆点调整 · 方向键微调 · Enter 识别翻译 · 右键重选"; hud.Visibility = Visibility.Visible;
    }

    private void Select(Rect rect)
    {
        selection = rect;
        frame.Visibility = Visibility.Visible; Canvas.SetLeft(frame, rect.X); Canvas.SetTop(frame, rect.Y); frame.Width = rect.Width; frame.Height = rect.Height;
        sizeText.Text = $"{Math.Round(rect.Width * PixelX)} × {Math.Round(rect.Height * PixelY)}";
        sizeLabel.Visibility = rect.Width > 4 ? Visibility.Visible : Visibility.Collapsed; Canvas.SetLeft(sizeLabel, rect.X); Canvas.SetTop(sizeLabel, Math.Max(0, rect.Y - 30));
        UpdateDim(); if (handles[0].Visibility == Visibility.Visible) PlaceHandles(rect);
    }

    private void PlaceHandles(Rect rect)
    {
        var points = new[] { (rect.Left, rect.Top), (rect.Left + rect.Width / 2, rect.Top), (rect.Right, rect.Top), (rect.Right, rect.Top + rect.Height / 2), (rect.Right, rect.Bottom), (rect.Left + rect.Width / 2, rect.Bottom), (rect.Left, rect.Bottom), (rect.Left, rect.Top + rect.Height / 2) };
        for (var i = 0; i < 8; i++) { Canvas.SetLeft(handles[i], points[i].Item1 - 7); Canvas.SetTop(handles[i], points[i].Item2 - 7); }
    }

    private void UpdateDim()
    {
        var group = new GeometryGroup { FillRule = FillRule.EvenOdd };
        group.Children.Add(new RectangleGeometry { Rect = new Rect(0, 0, Math.Max(1, ViewWidth), Math.Max(1, ViewHeight)) });
        if (selection is { } rect && rect.Width > 0) group.Children.Add(new RectangleGeometry { Rect = rect });
        dim.Data = group;
    }

    private void ShowLoupe(Point point)
    {
        if (gesture is "move" || shot is null) { loupeHost.Visibility = Visibility.Collapsed; return; }
        loupeHost.Visibility = Visibility.Visible;
        Canvas.SetLeft(loupeImage, -(point.X * 4 - 60)); Canvas.SetTop(loupeImage, -(point.Y * 4 - 50));
        loupeText.Text = $"{Math.Round(point.X * PixelX)}, {Math.Round(point.Y * PixelY)}";
        Canvas.SetLeft(loupeHost, Math.Min(point.X + 22, ViewWidth - 130)); Canvas.SetTop(loupeHost, Math.Min(point.Y + 22, ViewHeight - 140));
    }

    // FinishPhysical 自动化测试用：按物理像素矩形完成框选
    public Task<ResultCard?> FinishPhysical(int x, int y, int width, int height) => Finish(new Rect(x / PixelX, y / PixelY, width / PixelX, height / PixelY));

    // Finish 确认 rect 选区：裁剪原始像素、立即开始本机识别、播放飞入动画，结束后显示结果卡并收起框选层
    private async Task<ResultCard?> Finish(Rect rect)
    {
        if (flying || shot is null) return null;
        if (picking is { } pick)
        {
            var bounds = shot.Bounds;
            var area = new Win32.RECT { Left = bounds.Left + (int)Math.Round(rect.X * PixelX), Top = bounds.Top + (int)Math.Round(rect.Y * PixelY), Right = bounds.Left + (int)Math.Round(rect.Right * PixelX), Bottom = bounds.Top + (int)Math.Round(rect.Bottom * PixelY) };
            picking = null; Hide(); pick.TrySetResult(area); return null;
        }
        flying = true; var screenshot = shot; var scale = screenshot.Scale;
        loupeHost.Visibility = Visibility.Collapsed; hud.Visibility = Visibility.Collapsed; sizeLabel.Visibility = Visibility.Collapsed; frame.Visibility = Visibility.Collapsed; foreach (var handle in handles) handle.Visibility = Visibility.Collapsed;
        var x = (int)Math.Round(rect.Left * PixelX); var y = (int)Math.Round(rect.Top * PixelY);
        var (pixels, width, height) = screenshot.Crop(x, y, (int)Math.Round(rect.Right * PixelX) - x, (int)Math.Round(rect.Bottom * PixelY) - y);
        var layout = CardLayout.Compute(rect, new Size(ViewWidth, ViewHeight));
        using var bitmap = SoftwareBitmap.CreateCopyFromBuffer(pixels.AsBuffer(), BitmapPixelFormat.Bgra8, width, height, BitmapAlphaMode.Premultiplied);
        var crop = new SoftwareBitmapSource(); await crop.SetBitmapAsync(bitmap);
        var card = new ResultCard(crop, pixels, width, height, layout, screenshot.Bounds, scale, learningSource);
        // 飞入：图片放在目标位置，先变换回选区处，再沿弧线回到目标；卡片轮廓同时浮现，暗层淡出
        var ghost = new Image { Source = crop, Stretch = Stretch.Fill, Width = layout.Image.Width, Height = layout.Image.Height };
        var silhouette = new Border { Width = layout.Card.Width, Height = layout.Image.Height + 16, CornerRadius = new CornerRadius(8), Background = Ui.Res("SolidBackgroundFillColorBaseBrush"), BorderBrush = Ui.CardStroke, BorderThickness = new Thickness(1), Opacity = 0, RequestedTheme = Theme.Requested };
        Canvas.SetLeft(silhouette, layout.Card.X); Canvas.SetTop(silhouette, layout.Card.Y);
        Canvas.SetLeft(ghost, layout.Card.X + layout.Image.X); Canvas.SetTop(ghost, layout.Card.Y + layout.Image.Y);
        canvas.Children.Add(silhouette); canvas.Children.Add(ghost);
        var transform = new CompositeTransform(); ghost.RenderTransform = transform; ghost.RenderTransformOrigin = new Point(0, 0);
        var motion = Motion.Enabled; var duration = TimeSpan.FromMilliseconds(motion ? 420 : 140);
        double fromX = rect.X - (layout.Card.X + layout.Image.X), fromY = rect.Y - (layout.Card.Y + layout.Image.Y), fromSx = rect.Width / layout.Image.Width, fromSy = rect.Height / layout.Image.Height;
        var story = new Storyboard();
        void Animate(DependencyObject target, string property, double from, double middle, double to)
        {
            var animation = new DoubleAnimationUsingKeyFrames { EnableDependentAnimation = false };
            var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
            animation.KeyFrames.Add(new DiscreteDoubleKeyFrame { KeyTime = KeyTime.FromTimeSpan(TimeSpan.Zero), Value = motion ? from : to });
            if (motion) animation.KeyFrames.Add(new EasingDoubleKeyFrame { KeyTime = KeyTime.FromTimeSpan(duration * 0.55), Value = middle, EasingFunction = ease });
            animation.KeyFrames.Add(new EasingDoubleKeyFrame { KeyTime = KeyTime.FromTimeSpan(duration), Value = to, EasingFunction = ease });
            Storyboard.SetTarget(animation, target); Storyboard.SetTargetProperty(animation, property); story.Children.Add(animation);
        }
        Animate(transform, "TranslateX", fromX, fromX * 0.42, 0); Animate(transform, "TranslateY", fromY, fromY * 0.42 - 18, 0);
        Animate(transform, "ScaleX", fromSx, (fromSx + 1) / 2, 1); Animate(transform, "ScaleY", fromSy, (fromSy + 1) / 2, 1);
        var fade = new DoubleAnimation { From = 0, To = 1, Duration = duration * 0.8, BeginTime = duration * 0.2 }; Storyboard.SetTarget(fade, silhouette); Storyboard.SetTargetProperty(fade, "Opacity"); story.Children.Add(fade);
        var clear = new DoubleAnimation { From = 1, To = 0, Duration = duration }; Storyboard.SetTarget(clear, dim); Storyboard.SetTargetProperty(clear, "Opacity"); story.Children.Add(clear);
        var done = new TaskCompletionSource(); story.Completed += (_, _) => done.TrySetResult();
        _ = card.Recognize();
        story.Begin();
        await done.Task;
        card.Reveal();
        await Task.Delay(30);
        canvas.Children.Remove(ghost); canvas.Children.Remove(silhouette); flying = false;
        Hide();
        return card;
    }
}

// CardLayout 结果卡布局（与扩展 src/core/capture-layout.ts 相同规则）：优先放选区右侧，其次左侧，再不行贴近选区放在屏幕内
internal readonly record struct CardLayout(Rect Card, Rect Image, double MaxHeight)
{
    public const double MinWidth = 380, MaxWidth = 560, Padding = 8, Gap = 16, Edge = 12, ImageMaxHeight = 220, ImageMaxScale = 1.5, BodyEstimate = 240;

    // Compute 与扩展 src/core/capture-layout.ts 同一规则：卡片宽度跟选区宽度走（380–560），高度先按估计值摆放、随后贴合内容，最高到屏幕可用高度
    public static CardLayout Compute(Rect area, Size screen)
    {
        var width = Math.Clamp(Math.Round(area.Width + Padding * 2), MinWidth, Math.Max(MinWidth, Math.Min(MaxWidth, screen.Width - Edge * 2)));
        var maxHeight = Math.Max(240, screen.Height - Edge * 2);
        var inner = width - Padding * 2;
        var scale = Math.Min(Math.Min(inner / Math.Max(1, area.Width), ImageMaxHeight / Math.Max(1, area.Height)), ImageMaxScale);
        double imageWidth = Math.Max(1, Math.Round(area.Width * scale)), imageHeight = Math.Max(1, Math.Round(area.Height * scale));
        var height = Math.Min(maxHeight, imageHeight + Padding * 2 + BodyEstimate);
        var x = area.Right + Gap;
        if (x + width > screen.Width - Edge) x = area.Left - Gap - width;
        if (x < Edge) x = Math.Max(Edge, Math.Min(area.Left, screen.Width - width - Edge));
        var y = Math.Max(Edge, Math.Min(area.Top - Padding, screen.Height - height - Edge));
        return new CardLayout(new Rect(Math.Round(x), Math.Round(y), width, height), new Rect(Padding + Math.Round((inner - imageWidth) / 2), Padding, imageWidth, imageHeight), maxHeight);
    }
}
