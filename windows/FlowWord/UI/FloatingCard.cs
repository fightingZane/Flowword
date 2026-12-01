using FlowWord.Core;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.Foundation;
using Windows.Graphics;

namespace FlowWord.UI;

// FloatWindow 浮在其他程序上方的小窗口基类：无标题栏、置顶、不进任务栏与 Alt+Tab；noActivate 为真时点击也不抢焦点
internal class FloatWindow : Window
{
    protected readonly IntPtr Hwnd;
    public bool IsOpen { get; private set; }
    protected bool Placing;

    public FloatWindow(string title, bool noActivate, bool resizable)
    {
        Title = title;
        Hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);
        var presenter = OverlappedPresenter.Create(); presenter.SetBorderAndTitleBar(true, false); presenter.IsResizable = resizable; presenter.IsMaximizable = false; presenter.IsMinimizable = false; presenter.IsAlwaysOnTop = true;
        AppWindow.SetPresenter(presenter); try { AppWindow.IsShownInSwitchers = false; } catch { }
        if (noActivate) Win32.NoActivate(Hwnd); else Win32.ToolWindow(Hwnd);
        Win32.RoundCorners(Hwnd);
        Closed += (_, args) => { args.Handled = true; RequestClose(); };
    }

    public double Scale => (Content as FrameworkElement)?.XamlRoot?.RasterizationScale ?? Win32.GetDpiForWindow(Hwnd) / 96.0;

    // Frame 窗口外框（系统缩放边框、阴影）占的高度：窗口高度 = 内容高度 + Frame
    protected int Frame => Math.Max(0, AppWindow.Size.Height - AppWindow.ClientSize.Height);

    // ShowAt 在 rect（物理像素）处显示，不激活窗口，原来的程序保持前台
    public void ShowAt(RectInt32 rect)
    {
        Placing = true; Ui.Place(AppWindow, rect); Placing = false;
        AppWindow.Show(false); IsOpen = true; Win32.SetTopmost(Hwnd);
    }

    public virtual void Hide() { AppWindow.Hide(); IsOpen = false; }
    protected virtual void RequestClose() => Hide();

    // Contains 屏幕点 point 是否落在本窗口上
    public bool Contains(Win32.POINT point) { if (!IsOpen) return false; Win32.GetWindowRect(Hwnd, out var rect); return point.X >= rect.Left && point.X < rect.Right && point.Y >= rect.Top && point.Y < rect.Bottom; }

    public new Win32.RECT Bounds { get { Win32.GetWindowRect(Hwnd, out var rect); return rect; } }
}

// ICardContent 浮动卡片里放的内容：Body 在中间可滚动，Footer 固定在底部。字幕卡、划词卡用 SentenceView，AI 讲解卡用 AskView
internal interface ICardContent
{
    StackPanel Body { get; }
    StackPanel Footer { get; }
    event Action? Changed;
    bool Editing { get; }
    void Cancel();
    void Render();
}

// FloatingCard 是字幕卡、划词卡与 AI 讲解卡：顶部可拖动的标题栏（钉住、关闭），可选的原图条，中间可滚动的内容，底部操作。
// 每次出现时按内容自动适配高度、按文字长短适配宽度；用户拖边或右下角手柄改过大小后，本次不再自动改
internal sealed class FloatingCard : FloatWindow
{
    public ICardContent View { get; }
    // MaxHeightRatio 自动贴合高度时最多占所在屏幕工作区的比例，超出后在卡内滚动（讲解卡用 0.6）
    public double MaxHeightRatio { get; set; } = 1;
    public ScrollViewer Scroller => scroller;
    public bool Pinned { get; private set; }
    public event Action? Dismissed;
    public event Action? GeometryChanged;
    private readonly Grid root = new();
    private readonly TextBlock title = Ui.Strong("", 14);
    private readonly TextBlock subtitle = Ui.Caption("");
    private readonly ToggleButton pin = new() { Padding = new Thickness(7), MinWidth = 0, Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent), BorderThickness = new Thickness(0) };
    private readonly Border strip = new() { CornerRadius = new CornerRadius(6), Margin = new Thickness(12, 0, 12, 4), Visibility = Visibility.Collapsed, HorizontalAlignment = HorizontalAlignment.Stretch };
    private readonly Image stripImage = new() { Stretch = Stretch.Uniform, MaxHeight = 90, HorizontalAlignment = HorizontalAlignment.Center };
    private readonly ScrollViewer scroller = new() { HorizontalScrollMode = ScrollMode.Disabled, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    private readonly Grid bottom = new() { Padding = new Thickness(12, 8, 4, 6), BorderThickness = new Thickness(0, 1, 0, 0) };
    private bool userSized, fitQueued;

    public FloatingCard(ICardContent view, bool pinnable, Action? menu = null, string windowTitle = "卡片") : base($"{Brand.Name} {windowTitle}", false, true)
    {
        View = view;
        root.Background = Ui.Res("SolidBackgroundFillColorBaseBrush");
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        Theme.Apply(root);
        Theme.Changed += () => DispatcherQueue?.TryEnqueue(RefreshTheme);

        // 标题栏：按住空白处拖动窗口
        var header = new Grid { Padding = new Thickness(12, 8, 6, 6), ColumnSpacing = 8, Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent) };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.Children.Add(Ui.Mark(20));
        var titles = Ui.Row(8, title, subtitle); titles.VerticalAlignment = VerticalAlignment.Center; subtitle.VerticalAlignment = VerticalAlignment.Center; title.VerticalAlignment = VerticalAlignment.Center; subtitle.MaxWidth = 220; subtitle.TextTrimming = TextTrimming.CharacterEllipsis; subtitle.TextWrapping = TextWrapping.NoWrap;
        Grid.SetColumn(titles, 1); header.Children.Add(titles);
        pin.Content = Ui.Icon("\uE718", 14); ToolTipService.SetToolTip(pin, "钉住：点击外部不关闭，新的选区会更新到这张卡"); Ui.AutomationName(pin, "钉住卡片");
        pin.Click += (_, _) => SetPinned(pin.IsChecked == true);
        var close = Ui.IconButton("\uE711", "关闭", () => Dismiss(), 14);
        var tools = Ui.Row(2); if (pinnable) tools.Children.Add(pin);
        if (menu is not null) tools.Children.Add(Ui.IconButton("\uE712", "划词菜单", menu, 14));
        tools.Children.Add(close);
        Grid.SetColumn(tools, 2); header.Children.Add(tools);
        header.PointerPressed += (_, args) => { if (args.OriginalSource is Grid or StackPanel or TextBlock && args.GetCurrentPoint(header).Properties.IsLeftButtonPressed) Win32.BeginDrag(Hwnd); };
        root.Children.Add(header);

        strip.Child = stripImage; strip.Background = Ui.Res("SubtleFillColorSecondaryBrush");
        Grid.SetRow(strip, 1); root.Children.Add(strip);

        view.Body.Padding = new Thickness(14, 4, 14, 12);
        scroller.Content = view.Body; Grid.SetRow(scroller, 2); root.Children.Add(scroller);

        bottom.BorderBrush = Ui.CardStroke;
        bottom.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        bottom.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        bottom.Children.Add(view.Footer);
        var grip = Grip(); Grid.SetColumn(grip, 1); bottom.Children.Add(grip);
        Grid.SetRow(bottom, 3); root.Children.Add(bottom);

        root.KeyDown += (_, args) => { if (args.Key == Windows.System.VirtualKey.Escape && !View.Editing) Dismiss(); };
        Content = root;
        view.Changed += QueueFit;
        // 图片解码、按钮样式加载等稍后才确定的尺寸变化，也重新贴合高度
        view.Body.SizeChanged += (_, _) => QueueFit(); view.Footer.SizeChanged += (_, _) => QueueFit(); strip.SizeChanged += (_, _) => QueueFit();
        AppWindow.Changed += (_, args) =>
        {
            if (Placing || fitting || !IsOpen) return;
            if (args.DidSizeChange) userSized = true;
            if (Pinned && (args.DidPositionChange || args.DidSizeChange)) GeometryChanged?.Invoke();
        };
    }

    // Grip 右下角拖动手柄：按住拖动即可改变卡片大小（四边同样可以拖）
    private FrameworkElement Grip()
    {
        var canvas = new Canvas { Width = 14, Height = 14, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(4, 0, 0, 0), Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent) };
        foreach (var (x, y) in new[] { (10, 2), (6, 6), (10, 6), (2, 10), (6, 10), (10, 10) }) { var dot = new Ellipse { Width = 2.2, Height = 2.2, Fill = Ui.Tertiary }; Canvas.SetLeft(dot, x); Canvas.SetTop(dot, y); canvas.Children.Add(dot); }
        ToolTipService.SetToolTip(canvas, "拖动调整大小");
        canvas.PointerPressed += (_, args) => { if (args.GetCurrentPoint(canvas).Properties.IsLeftButtonPressed) { userSized = true; Win32.BeginResize(Hwnd); } };
        return canvas;
    }

    // Present 显示卡片：anchor 为参照矩形（物理像素），beside 为真时放在参照物左右（悬浮球旁），否则放在参照点下方（选区旁）；widthDip 为期望宽度
    public void Present(string heading, string caption, Win32.RECT anchor, bool beside, double widthDip, ImageSource? image = null, RectInt32? saved = null)
    {
        title.Text = heading; subtitle.Text = caption; ToolTipService.SetToolTip(subtitle, caption.Length > 0 ? caption : null);
        stripImage.Source = image; strip.Visibility = image is null ? Visibility.Collapsed : Visibility.Visible;
        userSized = saved is { Width: > 0, Height: > 0 };
        var origin = saved is { } rect ? new Win32.POINT { X = rect.X, Y = rect.Y } : new Win32.POINT { X = anchor.Left + anchor.Width / 2, Y = anchor.Top + anchor.Height / 2 };
        var (_, work, scale) = Win32.MonitorAt(origin);
        var width = (int)Math.Round(Math.Min(widthDip * scale, work.Width - 24 * scale)); var height = (int)Math.Round(Math.Min(260 * scale, work.Height - 24 * scale));
        if (userSized && saved is { } size) { width = Math.Min(size.Width, work.Width - 24); height = Math.Min(size.Height, work.Height - 24); }
        int gap = (int)(12 * scale), x, y;
        if (beside)
        {
            x = anchor.Left + anchor.Width / 2 > work.Left + work.Width / 2 ? anchor.Left - gap - width : anchor.Right + gap;
            y = anchor.Top - (int)(40 * scale);
        }
        else { x = anchor.Left - (int)(24 * scale); y = anchor.Bottom + gap; if (y + height > work.Bottom - gap) y = anchor.Top - gap - height; }
        if (saved is { } position) { x = position.X; y = position.Y; }
        x = Math.Clamp(x, work.Left + gap, Math.Max(work.Left + gap, work.Right - width - gap)); y = Math.Clamp(y, work.Top + gap, Math.Max(work.Top + gap, work.Bottom - height - gap));
        ShowAt(new RectInt32(x, y, width, height));
        scroller.ChangeView(null, 0, null, true);
        QueueFit();
        Motion.Enter([root], 8, 0, 200);
    }

    // SetImage 更新原图条（字幕卡显示认出字幕的那一小块画面，方便核对）
    public void SetImage(ImageSource? image) { stripImage.Source = image; strip.Visibility = image is null ? Visibility.Collapsed : Visibility.Visible; QueueFit(); }

    private bool fitting;
    private void QueueFit()
    {
        if (fitQueued) return; fitQueued = true;
        DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => { fitQueued = false; Fit(); });
    }

    // Fit 让高度贴合内容，最高到所在屏幕工作区；超出屏幕底部时整体上移
    public void Fit()
    {
        if (!IsOpen || userSized) return;
        var scale = Scale; var size = AppWindow.Size; var width = AppWindow.ClientSize.Width / scale;   // 按内容区宽度排版（不含窗口两侧不可见的边框）
        root.Measure(new Size(width, double.PositiveInfinity));
        var position = AppWindow.Position;
        var (_, work, _) = Win32.MonitorAt(new Win32.POINT { X = position.X + size.Width / 2, Y = position.Y + 10 });
        var gap = (int)(12 * scale);
        var height = (int)Math.Round(Math.Clamp(root.DesiredSize.Height, 120, Math.Max(120, work.Height / scale * MaxHeightRatio - 24)) * scale) + Frame;
        var y = position.Y; if (y + height > work.Bottom - gap) y = Math.Max(work.Top + gap, work.Bottom - gap - height);
        if (Math.Abs(size.Height - height) <= 2 && y == position.Y) return;
        fitting = true; AppWindow.MoveAndResize(new RectInt32(position.X, y, size.Width, height)); fitting = false;
    }

    public void RefreshTheme()
    {
        Theme.Apply(root);
        root.Background = Ui.Res("SolidBackgroundFillColorBaseBrush");
        strip.Background = Ui.Res("SubtleFillColorSecondaryBrush");
        bottom.BorderBrush = Ui.CardStroke;
        subtitle.Foreground = Ui.Secondary;
        View.Render();
    }

    public void Dismiss() { Hide(); Dismissed?.Invoke(); }
    protected override void RequestClose() => Dismiss();

    // SetPinned 更新固定状态，调用方用 Geometry 读取物理位置及用户手动调整的大小
    public void SetPinned(bool value)
    {
        Pinned = value; pin.IsChecked = value; pin.Content = Ui.Icon(value ? "\uE840" : "\uE718", 14);
        GeometryChanged?.Invoke();
    }

    public RectInt32 Geometry => new(AppWindow.Position.X, AppWindow.Position.Y, userSized ? AppWindow.Size.Width : 0, userSized ? AppWindow.Size.Height : 0);

    public override void Hide() { View.Cancel(); Pinned = false; pin.IsChecked = false; pin.Content = Ui.Icon("\uE718", 14); base.Hide(); }
}
