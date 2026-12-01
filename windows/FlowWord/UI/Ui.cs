using System.Numerics;
using Microsoft.UI;
using Microsoft.UI.Composition;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Hosting;
using Microsoft.UI.Xaml.Media;
using Windows.UI;
using Windows.UI.Text;
using XamlPath = Microsoft.UI.Xaml.Shapes.Path;

namespace FlowWord.UI;

// Ui 用代码搭界面时的小工具：统一字号、间距、卡片与图标按钮，保证各页面外观一致
internal static class Ui
{
    // Res 按当前实际主题取系统画刷。Application.Current.Resources 只按启动时的应用主题给颜色，
    // 运行中切换深浅色后改用下面的配色表，否则深色界面会拿到浅色卡片底（白字配浅灰底）
    public static Brush Res(string key) => (Brush)Resource(key);

    public static object Resource(string key)
    {
        var app = Application.Current;
        var dark = Theme.EffectiveDark;
        if (dark != (app.RequestedTheme == ApplicationTheme.Dark) && Palette.TryGetValue(key, out var pair))
        {
            var argb = dark ? pair.Dark : pair.Light;
            return new SolidColorBrush(Color.FromArgb((byte)(argb >> 24), (byte)(argb >> 16), (byte)(argb >> 8), (byte)argb));
        }
        return app.Resources[key];
    }

    // Palette 运行中切换主题时用的 Fluent 颜色（与 WinUI 主题资源同值；强调色为 App.xaml 里的品牌蓝），下次启动起直接用系统资源
    private static readonly Dictionary<string, (uint Light, uint Dark)> Palette = new()
    {
        ["TextFillColorSecondaryBrush"] = (0x9E000000, 0xC5FFFFFF),
        ["TextFillColorTertiaryBrush"] = (0x72000000, 0x87FFFFFF),
        ["CardBackgroundFillColorDefaultBrush"] = (0xB3FFFFFF, 0x0DFFFFFF),
        ["CardStrokeColorDefaultBrush"] = (0x0F000000, 0x19000000),
        ["DividerStrokeColorDefaultBrush"] = (0x0F000000, 0x15FFFFFF),
        ["SubtleFillColorSecondaryBrush"] = (0x09000000, 0x0FFFFFFF),
        ["ControlFillColorSecondaryBrush"] = (0x80F9F9F9, 0x15FFFFFF),
        ["SolidBackgroundFillColorBaseBrush"] = (0xFFF3F3F3, 0xFF202020),
        ["AcrylicBackgroundFillColorDefaultBrush"] = (0xF2FCFCFC, 0xF22C2C2C),
        ["SystemFillColorCriticalBrush"] = (0xFFC42B1C, 0xFFFF99A4),
        ["AccentTextFillColorPrimaryBrush"] = (0xFF1F4FA3, 0xFFA9C7F7),
        ["AccentFillColorDefaultBrush"] = (0xFF2A63C6, 0xFF7AA7F2),
        ["TextOnAccentFillColorPrimaryBrush"] = (0xFFFFFFFF, 0xFF000000),
    };
    public static Brush Secondary => Res("TextFillColorSecondaryBrush");
    public static Brush Tertiary => Res("TextFillColorTertiaryBrush");
    public static Brush Accent => Res("AccentTextFillColorPrimaryBrush");
    public static Brush CardFill => Res("CardBackgroundFillColorDefaultBrush");
    public static Brush CardStroke => Res("CardStrokeColorDefaultBrush");
    public static Brush Subtle => Res("SubtleFillColorSecondaryBrush");
    public static Brush Critical => Res("SystemFillColorCriticalBrush");

    public static TextBlock Text(string text, double size = 14, FontWeight? weight = null, Brush? brush = null, bool wrap = true)
    {
        var block = new TextBlock { Text = text, FontSize = size, TextWrapping = wrap ? TextWrapping.Wrap : TextWrapping.NoWrap, IsTextSelectionEnabled = false };
        if (weight is { } w) block.FontWeight = w;
        if (brush is not null) block.Foreground = brush;
        if (!wrap) block.TextTrimming = TextTrimming.CharacterEllipsis;
        return block;
    }

    public static TextBlock Title(string text) => Text(text, 28, FontWeights.SemiBold);
    public static TextBlock Subtitle(string text) => Text(text, 20, FontWeights.SemiBold);
    public static TextBlock Strong(string text, double size = 14) => Text(text, size, FontWeights.SemiBold);
    public static TextBlock Caption(string text) => Text(text, 12, null, Secondary);
    public static TextBlock Body2(string text) => Text(text, 14, null, Secondary);

    public static FontIcon Icon(string glyph, double size = 16, Brush? brush = null)
    {
        var icon = new FontIcon { Glyph = glyph, FontSize = size, FontFamily = (FontFamily)Application.Current.Resources["SymbolThemeFontFamily"] };
        if (brush is not null) icon.Foreground = brush;
        return icon;
    }

    // Button 生成带图标的按钮，accent 为主操作（全页最多一个）
    public static Button Button(string text, string? glyph = null, Action? click = null, bool accent = false, string? tooltip = null)
    {
        var content = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        if (glyph is not null) content.Children.Add(Icon(glyph, 16));
        if (text.Length > 0) content.Children.Add(new TextBlock { Text = text, VerticalAlignment = VerticalAlignment.Center });
        var button = new Button { Content = content };
        if (accent) button.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
        if (click is not null) button.Click += (_, _) => click();
        if (tooltip is not null) ToolTipService.SetToolTip(button, tooltip);
        AutomationName(button, tooltip ?? text);
        return button;
    }

    // IconButton 只有图标的小按钮，tooltip 同时作为读屏名称
    public static Button IconButton(string glyph, string tooltip, Action click, double size = 16)
    {
        var button = new Button { Content = Icon(glyph, size), Padding = new Thickness(8), Background = new SolidColorBrush(Colors.Transparent), BorderThickness = new Thickness(0) };
        button.Click += (_, _) => click();
        ToolTipService.SetToolTip(button, tooltip); AutomationName(button, tooltip);
        return button;
    }

    public static HyperlinkButton Link(string text, Action click) { var link = new HyperlinkButton { Content = text, Padding = new Thickness(4, 2, 4, 2) }; link.Click += (_, _) => click(); return link; }

    public static void AutomationName(DependencyObject element, string name) => Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(element, name);

    // Card 卡片容器：圆角 8、浅描边，padding 默认 16
    public static Border Card(UIElement child, double padding = 16) => new() { Child = child, Padding = new Thickness(padding), CornerRadius = new CornerRadius(8), Background = CardFill, BorderBrush = CardStroke, BorderThickness = new Thickness(1) };

    public static StackPanel Stack(double spacing = 8, params UIElement[] children) { var panel = new StackPanel { Spacing = spacing }; foreach (var child in children) panel.Children.Add(child); return panel; }
    public static StackPanel Row(double spacing = 8, params UIElement[] children) { var panel = new StackPanel { Orientation = Orientation.Horizontal, Spacing = spacing }; foreach (var child in children) panel.Children.Add(child); return panel; }

    // LiftCard 可悬停的卡片：底板与内容分两层，悬停时只把底板微微放大并提亮，文字不参与缩放，始终清晰
    public static Grid LiftCard(UIElement child, double padding = 16) => LiftCard(child, new Thickness(padding));
    public static Grid LiftCard(UIElement child, Thickness padding)
    {
        var plate = new Border { CornerRadius = new CornerRadius(8), Background = CardFill, BorderBrush = CardStroke, BorderThickness = new Thickness(1) };
        var grid = new Grid();
        grid.Children.Add(plate); grid.Children.Add(new Border { Child = child, Padding = padding });
        Motion.HoverLift(grid, plate);
        return grid;
    }

    // HotkeyBadge 显示 action 当前实际生效的快捷键，用户在设置里改了之后自动更新
    public static Border HotkeyBadge(string action)
    {
        var host = new Border { VerticalAlignment = VerticalAlignment.Center };
        void Refresh() => host.Child = KeyBadge(App.Hotkeys.Shortcut(action));
        Refresh();
        App.Hotkeys.Changed += () => host.DispatcherQueue?.TryEnqueue(Refresh);
        return host;
    }

    // Place 把窗口放到 rect（物理像素）。跨不同缩放比例的显示器时系统会先按比例改窗口大小，所以位置到了之后再设一次大小
    public static void Place(Microsoft.UI.Windowing.AppWindow window, Windows.Graphics.RectInt32 rect)
    {
        window.MoveAndResize(rect);
        if (window.Size.Width != rect.Width || window.Size.Height != rect.Height || window.Position.X != rect.X || window.Position.Y != rect.Y) window.MoveAndResize(rect);
    }

    // BrandGlyph 绘制 FloWord（A4 词本丝带 v2）满圆矢量字标：光学居中的丰满 fw 连笔 + 贴合顶弧的暖金渐变书签带
    public static Viewbox BrandGlyph(double size)
    {
        static Windows.Foundation.Point Pt(double x, double y) => new(x, y);

        var ribbonFig = new PathFigure { StartPoint = Pt(20.1, 0.53), IsClosed = true, IsFilled = true };
        ribbonFig.Segments.Add(new ArcSegment { Point = Pt(25.0, 2.77), Size = new Windows.Foundation.Size(16, 16), SweepDirection = SweepDirection.Clockwise });
        ribbonFig.Segments.Add(new LineSegment { Point = Pt(25.0, 9.8) });
        ribbonFig.Segments.Add(new BezierSegment { Point1 = Pt(25.0, 10.35), Point2 = Pt(24.35, 10.65), Point3 = Pt(23.95, 10.25) });
        ribbonFig.Segments.Add(new LineSegment { Point = Pt(22.55, 8.75) });
        ribbonFig.Segments.Add(new LineSegment { Point = Pt(21.15, 10.25) });
        ribbonFig.Segments.Add(new BezierSegment { Point1 = Pt(20.75, 10.65), Point2 = Pt(20.1, 10.35), Point3 = Pt(20.1, 9.8) });
        var ribbonGeo = new PathGeometry();
        ribbonGeo.Figures.Add(ribbonFig);
        var ribbonBrush = new LinearGradientBrush
        {
            StartPoint = Pt(0, 0),
            EndPoint = Pt(0, 1),
            GradientStops = { new GradientStop { Color = Hex("#FFE169"), Offset = 0 }, new GradientStop { Color = Hex("#F3B229"), Offset = 1 } },
        };
        var ribbon = new XamlPath { Data = ribbonGeo, Fill = ribbonBrush };

        var fwFig = new PathFigure { StartPoint = Pt(17.5, 6.8), IsClosed = false, IsFilled = false };
        fwFig.Segments.Add(new BezierSegment { Point1 = Pt(14.8, 4.9), Point2 = Pt(10.5, 5.6), Point3 = Pt(9.7, 9.9) });
        fwFig.Segments.Add(new LineSegment { Point = Pt(7.4, 21.5) });
        fwFig.Segments.Add(new BezierSegment { Point1 = Pt(6.8, 24.8), Point2 = Pt(10.5, 25.7), Point3 = Pt(12.4, 22.8) });
        fwFig.Segments.Add(new LineSegment { Point = Pt(15.6, 16.8) });
        fwFig.Segments.Add(new QuadraticBezierSegment { Point1 = Pt(16.4, 15.2), Point2 = Pt(17.2, 16.8) });
        fwFig.Segments.Add(new LineSegment { Point = Pt(19.3, 22.8) });
        fwFig.Segments.Add(new BezierSegment { Point1 = Pt(20.3, 25.6), Point2 = Pt(23.6, 25.6), Point3 = Pt(24.7, 22.5) });
        fwFig.Segments.Add(new LineSegment { Point = Pt(27.0, 13.8) });
        var fwGeo = new PathGeometry();
        fwGeo.Figures.Add(fwFig);
        var fw = new XamlPath
        {
            Data = fwGeo,
            Stroke = new SolidColorBrush(Colors.White),
            StrokeThickness = 3.9,
            StrokeStartLineCap = PenLineCap.Round,
            StrokeEndLineCap = PenLineCap.Round,
            StrokeLineJoin = PenLineJoin.Round,
        };

        var barFig = new PathFigure { StartPoint = Pt(4.4, 13.5), IsClosed = false, IsFilled = false };
        barFig.Segments.Add(new LineSegment { Point = Pt(11.5, 13.5) });
        var barGeo = new PathGeometry();
        barGeo.Figures.Add(barFig);
        var bar = new XamlPath
        {
            Data = barGeo,
            Stroke = new SolidColorBrush(Colors.White),
            StrokeThickness = 3.9,
            StrokeStartLineCap = PenLineCap.Round,
            StrokeEndLineCap = PenLineCap.Round,
        };

        var canvas = new Canvas { Width = 32, Height = 32 };
        canvas.Children.Add(ribbon);
        canvas.Children.Add(fw);
        canvas.Children.Add(bar);
        return new Viewbox
        {
            Width = size,
            Height = size,
            Stretch = Stretch.Uniform,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Child = canvas,
        };
    }

    // Mark FloWord 圆形矢量标志，用于划词工具条和浮动卡片
    public static Border Mark(double size = 20)
    {
        var mark = new Border { Width = size, Height = size, CornerRadius = new CornerRadius(size / 2), VerticalAlignment = VerticalAlignment.Center };
        mark.Background = new LinearGradientBrush { StartPoint = new Windows.Foundation.Point(0, 0), EndPoint = new Windows.Foundation.Point(1, 1), GradientStops = { new GradientStop { Color = Hex("#2B88D8"), Offset = 0 }, new GradientStop { Color = Hex("#0B4FA3"), Offset = 1 } } };
        mark.Child = BrandGlyph(size);
        return mark;
    }

    // KeyBadge 把快捷键画成键帽，例如 Ctrl + Alt + F9
    public static StackPanel KeyBadge(string accelerator)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, VerticalAlignment = VerticalAlignment.Center };
        foreach (var key in Core.Hotkeys.Display(accelerator)) row.Children.Add(new Border { Child = Text(key, 12, FontWeights.SemiBold, wrap: false), Padding = new Thickness(7, 2, 7, 3), CornerRadius = new CornerRadius(4), Background = Subtle, BorderBrush = CardStroke, BorderThickness = new Thickness(1) });
        return row;
    }

    // SettingRow 设置项：左侧标题与说明，右侧控件，与 Windows 设置的行一致
    public static Border SettingRow(string glyph, string title, string description, FrameworkElement control)
    {
        var grid = new Grid { ColumnSpacing = 16, MinHeight = 44 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var icon = Icon(glyph, 18); icon.VerticalAlignment = VerticalAlignment.Center; grid.Children.Add(icon);
        var text = Stack(2, Text(title, 14), Caption(description)); text.VerticalAlignment = VerticalAlignment.Center; Grid.SetColumn(text, 1); grid.Children.Add(text);
        control.VerticalAlignment = VerticalAlignment.Center; Grid.SetColumn(control, 2); grid.Children.Add(control);
        return new Border { Child = grid, Padding = new Thickness(16, 12, 16, 12), CornerRadius = new CornerRadius(6), Background = CardFill, BorderBrush = CardStroke, BorderThickness = new Thickness(1) };
    }

    public static Color Hex(string hex) { hex = hex.TrimStart('#'); return Color.FromArgb(255, Convert.ToByte(hex[..2], 16), Convert.ToByte(hex[2..4], 16), Convert.ToByte(hex[4..6], 16)); }

    // PageScroll 页面统一外框：内容最宽 maxWidth，居中，左右留白，整页滚动。
    // 内容宽度按可见宽度直接算好：WinUI 的滚动区会把比可见区窄的内容先按它自己的宽度居中，再按最大宽度排版，
    // 内容少的页面（如复习只有一张卡）就会整体右移并超出窗口
    public static ScrollViewer PageScroll(UIElement content, double maxWidth = 960)
    {
        var scroll = new ScrollViewer { Content = content, HorizontalScrollMode = ScrollMode.Disabled, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        if (content is FrameworkElement element)
        {
            element.MaxWidth = maxWidth; element.HorizontalAlignment = HorizontalAlignment.Center; element.Margin = new Thickness(36, 24, 36, 40);
            scroll.SizeChanged += (_, args) => element.Width = Math.Max(0, Math.Min(maxWidth, args.NewSize.Width - element.Margin.Left - element.Margin.Right));
        }
        return scroll;
    }
}

// Motion 用 Composition 做的动效：进入时上浮淡入并依次错开，悬停时卡片底板微放大（文字不缩放），系统关闭动画时只淡入
internal static class Motion
{
    public static bool Enabled => Core.Win32.AnimationsEnabled();

    // Enter 让 elements 依次从下方 offset 像素处淡入，间隔 stagger 毫秒
    public static void Enter(IEnumerable<UIElement> elements, float offset = 16, int stagger = 40, int duration = 320)
    {
        var index = 0;
        foreach (var element in elements)
        {
            var visual = ElementCompositionPreview.GetElementVisual(element);
            var compositor = visual.Compositor;
            var easing = compositor.CreateCubicBezierEasingFunction(new Vector2(0.1f, 0.9f), new Vector2(0.2f, 1f));
            var fade = compositor.CreateScalarKeyFrameAnimation();
            fade.InsertKeyFrame(0, 0); fade.InsertKeyFrame(1, 1, easing); fade.Duration = TimeSpan.FromMilliseconds(Enabled ? duration : 150); fade.DelayTime = TimeSpan.FromMilliseconds(Enabled ? index * stagger : 0); fade.DelayBehavior = AnimationDelayBehavior.SetInitialValueBeforeDelay;
            visual.StartAnimation("Opacity", fade);
            if (Enabled)
            {
                ElementCompositionPreview.SetIsTranslationEnabled(element, true);
                var move = compositor.CreateVector3KeyFrameAnimation();
                move.InsertKeyFrame(0, new Vector3(0, offset, 0)); move.InsertKeyFrame(1, Vector3.Zero, easing); move.Duration = TimeSpan.FromMilliseconds(duration); move.DelayTime = TimeSpan.FromMilliseconds(index * stagger); move.DelayBehavior = AnimationDelayBehavior.SetInitialValueBeforeDelay;
                visual.StartAnimation("Translation", move);
            }
            index++;
        }
    }

    // HoverLift 鼠标悬停时把 plate（卡片底板）放大 scale 倍并换成悬停底色，移开回落。
    // 只缩放不含文字的底板：WinUI 在合成层缩放文字会变成拉伸的位图而发虚，所以文字层保持原尺寸
    public static void HoverLift(FrameworkElement host, Border plate, float scale = 1.025f)
    {
        var rest = plate.Background; var hover = Ui.Res("ControlFillColorSecondaryBrush");
        host.PointerEntered += (_, _) => { plate.Background = hover; Scale(plate, scale); };
        host.PointerExited += (_, _) => { plate.Background = rest; Scale(plate, 1f); };
        host.PointerCanceled += (_, _) => { plate.Background = rest; Scale(plate, 1f); };
    }

    private static void Scale(FrameworkElement element, float value)
    {
        if (!Enabled) return;
        var visual = ElementCompositionPreview.GetElementVisual(element);
        visual.CenterPoint = new Vector3((float)element.ActualWidth / 2, (float)element.ActualHeight / 2, 0);
        var animation = visual.Compositor.CreateVector3KeyFrameAnimation();
        animation.InsertKeyFrame(1, new Vector3(value, value, 1), visual.Compositor.CreateCubicBezierEasingFunction(new Vector2(0.1f, 0.9f), new Vector2(0.2f, 1f)));
        animation.Duration = TimeSpan.FromMilliseconds(180);
        visual.StartAnimation("Scale", animation);
    }

    // Pop 收藏成功等状态反馈：轻微弹跳
    public static void Pop(UIElement element)
    {
        if (!Enabled || element is not FrameworkElement frame) return;
        var visual = ElementCompositionPreview.GetElementVisual(element);
        visual.CenterPoint = new Vector3((float)frame.ActualWidth / 2, (float)frame.ActualHeight / 2, 0);
        var animation = visual.Compositor.CreateVector3KeyFrameAnimation();
        animation.InsertKeyFrame(0.4f, new Vector3(1.18f, 1.18f, 1)); animation.InsertKeyFrame(1, Vector3.One); animation.Duration = TimeSpan.FromMilliseconds(320);
        visual.StartAnimation("Scale", animation);
    }
}
