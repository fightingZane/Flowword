using System.Numerics;
using FlowWord.Core;
using Microsoft.UI.Input;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Hosting;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Microsoft.UI.Xaml.Shapes;
using Windows.Foundation;
using Windows.Graphics;

namespace FlowWord.UI;

// ResultCard 是框选后的竖长结果卡窗口：图片在最上方，下面是带旁注的原文、译文与重点表达。
// 每次框选后宽度跟选区宽度走、高度贴合内容（最高到屏幕可用高度）；可拖四边或右下角手柄改大小，改过后本卡不再自动调整。
// 钉住后点击外部不关闭，可同时钉住多张；未钉住时点击外部或按 Esc 关闭
internal sealed class ResultCard : Window
{
    private static readonly List<ResultCard> open = new();
    private readonly byte[] pixels; private readonly int pixelWidth, pixelHeight;
    private readonly CardLayout layout; private readonly double scale;
    private readonly IntPtr hwnd;
    private readonly Grid root = new();
    private readonly SentenceView view = new() { Tag = "屏幕框选" };
    private readonly ScrollViewer scroller = new() { HorizontalScrollMode = ScrollMode.Disabled, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    private readonly ToggleButton pin = new() { Padding = new Thickness(7), MinWidth = 0 };
    private readonly Border tools = new() { CornerRadius = new CornerRadius(6), Padding = new Thickness(2), HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 6, 6, 0), Opacity = 0 };
    private bool shown, pinned, userSized, sizing, fitQueued;
    private bool fitAfterMove;
    private uint? movePointerId;
    private int moveButton;
    private Win32.POINT moveOffset;
    private Win32.POINT movePosition;
    private bool nativeMoving, nativeCaption;
    private RectInt32 captionBounds, captionControls, figureBounds;
    private double captionScale;
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public Task Ready => ready.Task;
    public string RecognizedText => view.Text;
    public static System.Text.Json.Nodes.JsonArray OpenTexts() => new(open.Select(card => (System.Text.Json.Nodes.JsonNode)System.Text.Json.Nodes.JsonValue.Create(card.view.Text)!).ToArray());

    public ResultCard(SoftwareBitmapSource image, byte[] pixels, int pixelWidth, int pixelHeight, CardLayout layout, Win32.RECT monitor, double scale, DesktopLearningSource? origin = null)
    {
        view.Source = origin;
        view.SavePicture = () => AnkiExport.EncodePicture(pixels, pixelWidth, pixelHeight);
        this.pixels = pixels; this.pixelWidth = pixelWidth; this.pixelHeight = pixelHeight; this.layout = layout; this.scale = scale;
        Title = "FloWord 框选翻译";
        hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);
        var presenter = OverlappedPresenter.Create(); presenter.SetBorderAndTitleBar(true, false); presenter.IsResizable = true; presenter.IsMaximizable = false; presenter.IsMinimizable = false; presenter.IsAlwaysOnTop = true;
        AppWindow.SetPresenter(presenter); try { AppWindow.IsShownInSwitchers = false; } catch { Win32.ToolWindow(hwnd); }
        SystemBackdrop = new DesktopAcrylicBackdrop();
        Win32.RoundCorners(hwnd);
        sizing = true;
        Ui.Place(AppWindow, new Windows.Graphics.RectInt32(monitor.Left + (int)Math.Round(layout.Card.X * scale), monitor.Top + (int)Math.Round(layout.Card.Y * scale), (int)Math.Round(layout.Card.Width * scale), (int)Math.Round(layout.Card.Height * scale)));
        sizing = false;
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        Theme.Apply(root);
        var dark = Theme.Requested == ElementTheme.Dark || (Theme.Requested == ElementTheme.Default && Theme.IsDark());
        root.Background = new SolidColorBrush(Ui.Hex(dark ? "#202020" : "#FAFAFA"));
        // 顶部：框选图片与留白可按住拖动窗口；钉住与关闭浮在右上角，悬停时出现
        var picture = new Image { Source = image, MaxWidth = layout.Image.Width, MaxHeight = layout.Image.Height, Stretch = Stretch.Uniform, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        var figure = new Grid { Margin = new Thickness(CardLayout.Padding, CardLayout.Padding, CardLayout.Padding, 0), Height = layout.Image.Height };
        figure.Children.Add(new Border { Child = picture, CornerRadius = new CornerRadius(6), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
        pin.Content = Ui.Icon("\uE718", 14); ToolTipService.SetToolTip(pin, "钉住：点击外部不关闭，可同时钉住多张"); Ui.AutomationName(pin, "钉住结果卡");
        pin.Click += (_, _) => SetPinned(pin.IsChecked == true);
        var close = Ui.IconButton("\uE711", "关闭结果卡", () => Close(), 14);
        tools.Child = Ui.Row(2, pin, close); tools.Background = Ui.Res("AcrylicBackgroundFillColorDefaultBrush");
        figure.Children.Add(tools);
        figure.PointerEntered += (_, _) => tools.Opacity = 1; figure.PointerExited += (_, _) => tools.Opacity = pinned ? 1 : 0;
        picture.PointerPressed += (_, args) =>
        {
            if (!nativeCaption && args.Pointer.PointerDeviceType != PointerDeviceType.Mouse && args.GetCurrentPoint(picture).Properties.IsLeftButtonPressed)
                Win32.BeginDrag(hwnd);
        };
        root.Children.Add(figure);
        root.PointerPressed += (_, args) => BeginMove(args, figure);
        root.PointerMoved += (_, args) => TrackMove(args);
        root.PointerReleased += (_, args) => { if (!args.GetCurrentPoint(root).Properties.IsLeftButtonPressed) EndTrackedMove(args); };
        root.PointerCanceled += (_, args) => EndTrackedMove(args);
        root.PointerCaptureLost += (_, args) => EndTrackedMove(args);
        view.Body.Padding = new Thickness(14, 10, 14, 12);
        scroller.Content = view.Body; Grid.SetRow(scroller, 1); root.Children.Add(scroller);
        var bottom = new Grid { Padding = new Thickness(12, 8, 4, 6), BorderBrush = Ui.CardStroke, BorderThickness = new Thickness(0, 1, 0, 0) };
        bottom.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        bottom.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        bottom.Children.Add(view.Footer);
        var grip = Grip(); Grid.SetColumn(grip, 1); bottom.Children.Add(grip);
        Grid.SetRow(bottom, 2); root.Children.Add(bottom);
        root.KeyDown += (_, args) => { if (args.Key == Windows.System.VirtualKey.Escape && !view.Editing) Close(); };
        Content = root;
        ConfigureNativeCaption(figure);
        Activated += (_, args) => { if (args.WindowActivationState == WindowActivationState.Deactivated && shown && !pinned) Close(); };
        Closed += (_, _) => { shown = false; movePointerId = null; open.Remove(this); view.Cancel(); };
        AppWindow.Changed += (_, args) => { if (args.DidSizeChange && shown && !sizing) userSized = true; };
        view.Changed += QueueFit;
        view.Body.SizeChanged += (_, _) => QueueFit(); view.Footer.SizeChanged += (_, _) => QueueFit();
        view.Render();
    }

    // ConfigureNativeCaption 把顶部区域登记为系统标题栏，按钮继续接收原有的客户区输入
    private void ConfigureNativeCaption(FrameworkElement figure)
    {
        var input = InputNonClientPointerSource.GetForWindowId(AppWindow.Id);
        if (input is null) return;
        root.Loaded += (_, _) =>
        {
            root.XamlRoot.Changed += (xamlRoot, _) =>
            {
                if (xamlRoot.RasterizationScale != captionScale) UpdateNativeCaption(input, figure);
            };
            UpdateNativeCaption(input, figure);
        };
        root.SizeChanged += (_, _) => UpdateNativeCaption(input, figure);
        figure.SizeChanged += (_, _) => UpdateNativeCaption(input, figure);
        tools.SizeChanged += (_, _) => UpdateNativeCaption(input, figure);
        input.PointerEntered += (_, _) => UpdateCaptionHover();
        input.PointerMoved += (_, _) => UpdateCaptionHover();
        input.PointerExited += (_, _) => UpdateCaptionHover();
        input.EnteredMoveSize += (_, _) => nativeMoving = true;
        input.ExitedMoveSize += (_, _) =>
        {
            nativeMoving = false;
            UpdateCaptionHover();
            CompleteDeferredFit();
        };
    }

    // UpdateNativeCaption 按当前 DPI 更新拖动区域，保留顶部按钮的位置和尺寸
    private void UpdateNativeCaption(InputNonClientPointerSource input, FrameworkElement figure)
    {
        if (root.XamlRoot is not { } xamlRoot || root.ActualWidth <= 0 || figure.ActualHeight <= 0) return;
        var dpi = xamlRoot.RasterizationScale;
        captionScale = dpi;
        var figureRect = figure.TransformToVisual(root).TransformBounds(new Rect(0, 0, figure.ActualWidth, figure.ActualHeight));
        var toolsRect = tools.TransformToVisual(root).TransformBounds(new Rect(0, 0, tools.ActualWidth, tools.ActualHeight));
        figureBounds = ToPixels(figureRect, dpi);
        var caption = ToPixels(new Rect(0, 0, root.ActualWidth, figureRect.Bottom), dpi);
        var controls = ToPixels(toolsRect, dpi);
        if (nativeCaption && caption.Equals(captionBounds) && controls.Equals(captionControls)) return;
        // 划开按钮矩形，从系统拖动区中排除按钮；原有点击与悬停事件继续由 WinUI 处理
        var top = Math.Clamp(controls.Y, 0, caption.Height);
        var bottom = Math.Clamp(controls.Y + controls.Height, top, caption.Height);
        var left = Math.Clamp(controls.X, 0, caption.Width);
        var right = Math.Clamp(controls.X + controls.Width, left, caption.Width);
        RectInt32[] regions =
        [
            new(0, 0, caption.Width, top),
            new(0, top, left, bottom - top),
            new(right, top, caption.Width - right, bottom - top),
            new(0, bottom, caption.Width, caption.Height - bottom)
        ];
        input.SetRegionRects(NonClientRegionKind.Caption, regions.Where(rect => rect.Width > 0 && rect.Height > 0).ToArray());
        captionBounds = caption;
        captionControls = controls;
        nativeCaption = true;
    }

    private static RectInt32 ToPixels(Rect rect, double dpi)
    {
        var left = (int)Math.Round(rect.Left * dpi);
        var top = (int)Math.Round(rect.Top * dpi);
        return new RectInt32(left, top, (int)Math.Round(rect.Right * dpi) - left, (int)Math.Round(rect.Bottom * dpi) - top);
    }

    // UpdateCaptionHover 同步系统标题栏区域的悬停状态，保持原有工具按钮显隐
    private void UpdateCaptionHover()
    {
        if (!shown || nativeMoving || !Win32.GetCursorPos(out var cursor) || !Win32.ScreenToClient(hwnd, ref cursor)) return;
        var hover = cursor.X >= figureBounds.X && cursor.X < figureBounds.X + figureBounds.Width &&
            cursor.Y >= figureBounds.Y && cursor.Y < figureBounds.Y + figureBounds.Height;
        var opacity = hover || pinned ? 1 : 0;
        if (tools.Opacity != opacity) tools.Opacity = opacity;
    }

    // BeginMove 主键按下时捕获鼠标，并记录抓取点相对窗口的偏移
    private void BeginMove(PointerRoutedEventArgs args, FrameworkElement figure)
    {
        if (!shown || nativeCaption || movePointerId.HasValue || args.Pointer.PointerDeviceType != PointerDeviceType.Mouse) return;
        var point = args.GetCurrentPoint(figure);
        if (point.Properties.PointerUpdateKind != PointerUpdateKind.LeftButtonPressed || point.Position.Y >= figure.ActualHeight) return;
        var toolsPoint = args.GetCurrentPoint(tools).Position;
        if (toolsPoint.X >= 0 && toolsPoint.X < tools.ActualWidth && toolsPoint.Y >= 0 && toolsPoint.Y < tools.ActualHeight) return;
        var button = Win32.PrimaryMouseButton();
        if (!Win32.KeyDown(button) || !Win32.GetCursorPos(out var pressedAt) ||
            !Win32.GetWindowRect(hwnd, out var rect) || !root.CapturePointer(args.Pointer)) return;
        movePointerId = args.Pointer.PointerId;
        moveButton = button;
        moveOffset = new Win32.POINT { X = rect.Left - pressedAt.X, Y = rect.Top - pressedAt.Y };
        movePosition = new Win32.POINT { X = rect.Left, Y = rect.Top };
        args.Handled = true;
    }

    // TrackMove 只在主键仍按住时移动，跳过重复坐标和位置预变更通知
    private void TrackMove(PointerRoutedEventArgs args)
    {
        if (movePointerId != args.Pointer.PointerId) return;
        if (!args.GetCurrentPoint(root).Properties.IsLeftButtonPressed || !Win32.KeyDown(moveButton))
        {
            EndTrackedMove(args);
            return;
        }
        args.Handled = true;
        if (!Win32.GetCursorPos(out var cursor)) return;
        var x = cursor.X + moveOffset.X;
        var y = cursor.Y + moveOffset.Y;
        if (x == movePosition.X && y == movePosition.Y) return;
        if (Win32.SetWindowPos(hwnd, IntPtr.Zero, x, y, 0, 0,
            Win32.SWP_NOSIZE | Win32.SWP_NOZORDER | Win32.SWP_NOACTIVATE | Win32.SWP_NOSENDCHANGING))
            movePosition = new Win32.POINT { X = x, Y = y };
    }

    // EndTrackedMove 松手或丢失捕获时结束拖动，再处理积压的自动调整尺寸请求
    private void EndTrackedMove(PointerRoutedEventArgs args)
    {
        if (movePointerId != args.Pointer.PointerId) return;
        movePointerId = null;
        root.ReleasePointerCapture(args.Pointer);
        CompleteDeferredFit();
    }

    private void CompleteDeferredFit()
    {
        if (!fitAfterMove) return;
        fitAfterMove = false;
        QueueFit();
    }

    private void SetPinned(bool value)
    {
        pinned = value; pin.IsChecked = pinned;
        pin.Content = Ui.Icon(pinned ? "\uE840" : "\uE718", 14);
        Ui.AutomationName(pin, pinned ? "取消钉住结果卡" : "钉住结果卡");
        tools.Opacity = 1;
    }

    public static bool TestPinAndClose()
    {
        if (open.LastOrDefault() is not { } card) return false;
        card.SetPinned(true);
        var pinned = card.pinned && card.pin.IsChecked == true;
        card.Close();
        return pinned && !open.Contains(card);
    }

    // Grip 右下角拖动手柄
    private FrameworkElement Grip()
    {
        var canvas = new Canvas { Width = 14, Height = 14, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(4, 0, 0, 0), Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent) };
        foreach (var (x, y) in new[] { (10, 2), (6, 6), (10, 6), (2, 10), (6, 10), (10, 10) }) { var dot = new Ellipse { Width = 2.2, Height = 2.2, Fill = Ui.Tertiary }; Canvas.SetLeft(dot, x); Canvas.SetTop(dot, y); canvas.Children.Add(dot); }
        ToolTipService.SetToolTip(canvas, "拖动调整大小");
        canvas.PointerPressed += (_, args) => { if (args.GetCurrentPoint(canvas).Properties.IsLeftButtonPressed) { userSized = true; Win32.BeginResize(hwnd); } };
        return canvas;
    }

    // Recognize 用 Windows OCR 识别本卡图片并交给共用引擎按版面切块；没装英文识别器时并行启动随包复核，
    // 哪个结果里词典能认出的英文单词更多就用哪个；联网时等复核结束再翻译，避免同一段文字请求两次
    public async Task Recognize()
    {
        OcrLayoutResult? chosen = null;
        try
        {
            if (!LearningLanguageDetector.EnglishOnly(LearningLanguages.Enabled))
            {
                var configured = await OcrService.RecognizeConfigured(pixels, pixelWidth, pixelHeight);
                var recognized = configured.Text.Trim();
                HostCommands.LastRecognition = recognized;
                if (view.Source is { } captureSource && recognized.Length > 0) _ = captureSource.Record(recognized);
                if (!view.Editing)
                {
                    if (recognized.Length == 0) view.SetEmpty("");
                    else view.SetLayout(configured, false);
                }
                return;
            }
            var hasEnglish = OcrService.HasEnglish;
            var windows = OcrService.RecognizeStructured(pixels, pixelWidth, pixelHeight);
            var english = hasEnglish ? null : OcrService.StartEnglishReview(pixels, pixelWidth, pixelHeight);
            var result = await windows;
            var text = result?.Text.Trim() ?? "";
            var usable = !string.IsNullOrWhiteSpace(text) && System.Text.RegularExpressions.Regex.IsMatch(text, "[A-Za-z]{2}");
            if (usable && result is not null) { chosen = result; view.SetLayout(chosen, false); }
            if (!usable || !hasEnglish)
            {
                english ??= OcrService.StartEnglishReview(pixels, pixelWidth, pixelHeight);
                if (await Task.WhenAny(english, Task.Delay(6000)) == english && await english is { Text.Length: > 0 } candidate)
                {
                    var firstScore = OcrService.Score(text);
                    var candidateScore = OcrService.Score(candidate.Text);
                    App.Trace($"ocr compare windows={firstScore:0.00} tesseract={candidateScore:0.00}");
                    if ((!usable || candidateScore > firstScore + 0.04) && !view.Editing) chosen = candidate;
                }
            }
            var finalText = chosen?.Text.Trim() ?? "";
            HostCommands.LastRecognition = finalText;
            if (view.Source is { } source && finalText.Length > 0) _ = source.Record(finalText);
            if (!view.Editing)
            {
                if (chosen is null || finalText.Length == 0) view.SetEmpty("");
                else if (!ReferenceEquals(chosen, result)) view.SetLayout(chosen, false);
            }
        }
        catch (Exception failure) { if (chosen is null) view.SetEmpty("识别失败：" + failure.Message); }
        finally
        {
            ready.TrySetResult();
            if (view.IsReady && App.Settings.Flag("flowword.onlineTranslation.v1") && App.Settings.Get("flowword.image.settings.v1")?["autoTranslate"]?.GetValue<bool>() != false) await view.Translate();
        }
    }

    // Reveal 交接时显示本卡，并从图片下沿向下展开
    public void Reveal()
    {
        open.Add(this);
        foreach (var other in open.ToArray()) if (other != this && !other.pinned) other.Close();
        Fit();
        AppWindow.Show(true); Activate(); shown = true;
        root.UpdateLayout();
        var visual = ElementCompositionPreview.GetElementVisual(root);
        var compositor = visual.Compositor;
        var clip = compositor.CreateInsetClip(); visual.Clip = clip;
        var full = (float)root.ActualHeight; var visible = (float)(layout.Image.Height + 16);
        var animation = compositor.CreateScalarKeyFrameAnimation();
        animation.InsertKeyFrame(0, Math.Max(0, full - visible)); animation.InsertKeyFrame(1, 0, compositor.CreateCubicBezierEasingFunction(new Vector2(0.2f, 0.8f), new Vector2(0.2f, 1f)));
        animation.Duration = TimeSpan.FromMilliseconds(Motion.Enabled ? 380 : 120);
        clip.StartAnimation("BottomInset", animation);
        Motion.Enter(view.Body.Children.Cast<UIElement>(), 10, 35, 260);
    }

    private void QueueFit()
    {
        if (!shown) return;
        if (fitQueued) return; fitQueued = true;
        DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => { fitQueued = false; Fit(); });
    }

    // Fit 让窗口高度贴合内容，最高到屏幕可用高度；多组长文自动给足阅读宽度；向下放不下时整体上移。用户改过大小后不再自动调整
    private void Fit()
    {
        if (userSized) return;
        if (nativeMoving || movePointerId.HasValue)
        {
            fitAfterMove = true;
            return;
        }
        var current = shown ? root.XamlRoot?.RasterizationScale ?? scale : scale;
        var size = AppWindow.Size;
        var position = AppWindow.Position;
        var (_, work, _) = Win32.MonitorAt(new Win32.POINT { X = position.X + size.Width / 2, Y = position.Y + 10 });
        var gap = (int)(CardLayout.Edge * current);
        var frameX = Math.Max(0, size.Width - AppWindow.ClientSize.Width);
        var targetDipWidth = Math.Max(AppWindow.ClientSize.Width / current, view.IsMultiGroup ? Math.Min(540, Math.Max(layout.Card.Width, 440)) : layout.Card.Width);
        var maxWinWidth = Math.Max(320, work.Width - gap * 2);
        var winWidth = Math.Min(maxWinWidth, (int)Math.Round(targetDipWidth * current) + frameX);
        var width = Math.Max(240, (winWidth - frameX) / current);
        root.Measure(new Size(width, double.PositiveInfinity));
        var desired = Math.Min(layout.MaxHeight, Math.Max(layout.Image.Height + 120, root.DesiredSize.Height));
        var height = (int)Math.Round(desired * current) + Math.Max(0, size.Height - AppWindow.ClientSize.Height);   // 加上窗口外框，内容不被截断
        var x = Math.Clamp(position.X, work.Left + gap, Math.Max(work.Left + gap, work.Right - gap - winWidth));
        var y = position.Y; if (y + height > work.Bottom - gap) y = Math.Max(work.Top + gap, work.Bottom - gap - height);
        if (Math.Abs(size.Width - winWidth) <= 2 && Math.Abs(size.Height - height) <= 2 && x == position.X && y == position.Y) return;
        sizing = true; AppWindow.MoveAndResize(new Windows.Graphics.RectInt32(x, y, winWidth, height)); sizing = false;
    }
}
