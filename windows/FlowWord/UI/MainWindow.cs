using System.Text.Json.Nodes;
using FlowWord.Core;
using FlowWord.UI.Pages;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using Microsoft.UI.Xaml.Media.Imaging;

namespace FlowWord.UI;

// MainWindow 是唯一的主窗口：左侧导航（首页、查词翻译、单词本、复习、学习浏览器、PDF、设置），云母材质与自绘标题栏
// 关闭按钮只把窗口收到托盘，悬浮球与全局快捷键继续可用；从托盘菜单「退出」才真正结束
internal sealed class MainWindow : Window
{
    private readonly NavigationView nav = new() { PaneDisplayMode = NavigationViewPaneDisplayMode.Auto, IsBackButtonVisible = NavigationViewBackButtonVisible.Collapsed, IsSettingsVisible = false, OpenPaneLength = 220, CompactModeThresholdWidth = 640, ExpandedModeThresholdWidth = 1000 };
    private readonly Border host = new();
    private readonly Dictionary<string, AppPage> pages = new();
    private string current = "";
    private readonly InfoBar notice = new() { IsOpen = false, Margin = new Thickness(36, 8, 36, 0), IsClosable = true };
    private readonly Dictionary<string, NavigationViewItem> items = new();
    private readonly IntPtr hwnd;
    private JsonObject? replay;
    private bool quitting, hintedTray;
    private CancellationTokenSource? noticeTimer;
    public bool Visible => AppWindow.IsVisible;
    public string? BrowserUrl => BrowserPage.Current?.Url;
    public string? BrowserTitle => BrowserPage.Current?.PageTitle;

    public MainWindow()
    {
        Title = "FloWord";
        hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);
        App.Trace("main: ctor start"); SystemBackdrop = new MicaBackdrop();
        ExtendsContentIntoTitleBar = true;
        AppWindow.SetIcon(Path.Combine(AppPaths.AppDir, "Assets", "FlowWord.ico"));
        var (_, work, scale) = Win32.CursorMonitor();
        int width = (int)(1180 * scale), height = (int)(800 * scale);
        AppWindow.MoveAndResize(new Windows.Graphics.RectInt32(work.Left + Math.Max(0, (work.Width - width) / 2), work.Top + Math.Max(0, (work.Height - height) / 2), Math.Min(width, work.Width), Math.Min(height, work.Height)));
        if (AppWindow.Presenter is OverlappedPresenter presenter) { presenter.PreferredMinimumWidth = (int)(560 * scale); presenter.PreferredMinimumHeight = (int)(480 * scale); }

        // 深色主题的内容区：中性偏冷的深灰，几乎不透出壁纸颜色（默认的半透明层叠在云母上会发棕发灰）；浅色保持系统默认
        var darkLayer = new ResourceDictionary();
        darkLayer["NavigationViewContentBackground"] = new SolidColorBrush(Windows.UI.Color.FromArgb(0xF0, 0x1E, 0x20, 0x24));
        darkLayer["NavigationViewContentGridBorderBrush"] = new SolidColorBrush(Windows.UI.Color.FromArgb(0x1F, 0xFF, 0xFF, 0xFF));
        nav.Resources.ThemeDictionaries["Dark"] = darkLayer;
        nav.Resources.ThemeDictionaries["Light"] = new ResourceDictionary();

        var root = new Grid();
        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(48) });
        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        Theme.Apply(root);

        // 标题栏：图标、名称、中间的快速查词框；空白处可拖动窗口
        var titleBar = new Grid { Padding = new Thickness(16, 0, 140, 0), ColumnSpacing = 12 };
        titleBar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        titleBar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        titleBar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var logo = new Image { Width = 18, Height = 18, Source = new BitmapImage(new Uri(Path.Combine(AppPaths.WebDir, "icons", "32.png"))), VerticalAlignment = VerticalAlignment.Center };
        titleBar.Children.Add(logo);
        var name = Ui.Text("FloWord", 13, null, null, false); name.VerticalAlignment = VerticalAlignment.Center; Grid.SetColumn(name, 1); titleBar.Children.Add(name);
        var search = new AutoSuggestBox { PlaceholderText = "查单词或翻译句子，回车", QueryIcon = new SymbolIcon(Symbol.Find), MaxWidth = 460, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Stretch, Margin = new Thickness(40, 0, 0, 0) };
        Ui.AutomationName(search, "快速查词或翻译");
        search.QuerySubmitted += (_, args) => { if (!string.IsNullOrWhiteSpace(args.QueryText)) { OpenLookup(args.QueryText.Trim()); search.Text = ""; } };
        Grid.SetColumn(search, 2); titleBar.Children.Add(search);
        root.Children.Add(titleBar);
        SetTitleBar(titleBar);

        AddItem("home", "首页", "\uE80F");
        AddHeader("积累");
        AddItem("lookup", "查词与翻译", "\uE8C1");
        AddItem("wordbook", "单词本", "\uE8F1");
        AddItem("review", "复习", "\uE8EE");
        AddHeader("取词");
        AddItem("video", "视频字幕", "\uE714");
        AddItem("screen", "屏幕取词", "\uE7A8");
        AddItem("browser", "学习浏览器", "\uE774");
        AddItem("pdf", "PDF 阅读", "\uE8A5");
        AddItem("help", "使用帮助", "\uE897", footer: true);
        AddItem("settings", "设置", "\uE713", footer: true);
        nav.SelectionChanged += (_, args) => { if (args.SelectedItem is NavigationViewItem item && item.Tag is string tag) Navigate(tag, null); };
        var body = new Grid();
        body.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        body.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        body.Children.Add(notice); Grid.SetRow(host, 1); body.Children.Add(host);
        nav.Content = body;
        Grid.SetRow(nav, 1); root.Children.Add(nav);
        Content = root; App.Trace("main: content set");
        // 最小化/最大化/关闭按钮由系统绘制，默认跟 Windows 明暗走；应用主题与系统不同时会出现深底黑图标，这里按界面实际主题上色
        ApplyCaptionTheme(root);
        root.ActualThemeChanged += (_, _) => ApplyCaptionTheme(root);

        AppWindow.Closing += (_, args) => { if (quitting) return; args.Cancel = true; HideToTray(); };
        Open("home"); App.Trace("main: home opened");
    }

    // ApplyCaptionTheme 按 root 的实际主题给标题栏按钮配色，取 WinUI 的 TextFillColor / SubtleFillColor 同值，关闭按钮悬停红色由系统处理
    private void ApplyCaptionTheme(FrameworkElement root)
    {
        var dark = root.ActualTheme == ElementTheme.Dark;
        static Windows.UI.Color Argb(byte a, byte r, byte g, byte b) => Windows.UI.Color.FromArgb(a, r, g, b);
        var ink = dark ? Argb(0xFF, 0xFF, 0xFF, 0xFF) : Argb(0xE4, 0x00, 0x00, 0x00);
        var bar = AppWindow.TitleBar;
        bar.ButtonBackgroundColor = bar.ButtonInactiveBackgroundColor = Argb(0, 0, 0, 0);
        bar.ButtonForegroundColor = bar.ButtonHoverForegroundColor = ink;
        bar.ButtonHoverBackgroundColor = dark ? Argb(0x0F, 0xFF, 0xFF, 0xFF) : Argb(0x09, 0x00, 0x00, 0x00);
        bar.ButtonPressedBackgroundColor = dark ? Argb(0x0A, 0xFF, 0xFF, 0xFF) : Argb(0x06, 0x00, 0x00, 0x00);
        bar.ButtonPressedForegroundColor = dark ? Argb(0xC5, 0xFF, 0xFF, 0xFF) : Argb(0x9E, 0x00, 0x00, 0x00);
        bar.ButtonInactiveForegroundColor = dark ? Argb(0x5D, 0xFF, 0xFF, 0xFF) : Argb(0x5C, 0x00, 0x00, 0x00);
        Win32.DarkFrame(hwnd, dark);
    }

    private void AddHeader(string text)
    {
        nav.MenuItems.Add(new NavigationViewItemHeader { Content = text });
    }

    private void AddItem(string tag, string text, string glyph, bool footer = false)
    {
        var item = new NavigationViewItem { Content = text, Tag = tag, Icon = Ui.Icon(glyph) };
        Ui.AutomationName(item, text);
        items[tag] = item;
        if (footer) nav.FooterMenuItems.Add(item); else nav.MenuItems.Add(item);
    }

    // Open 切到 tag 对应页面并把窗口带到前台
    public void Open(string tag, object? parameter = null)
    {
        ShowWindow();
        if (items.TryGetValue(tag, out var item) && !ReferenceEquals(nav.SelectedItem, item)) { pendingParameter = parameter; nav.SelectedItem = item; }
        else Navigate(tag, parameter);
    }

    private object? pendingParameter;
    private void Navigate(string tag, object? parameter)
    {
        parameter ??= pendingParameter; pendingParameter = null;
        if (!pages.TryGetValue(tag, out var page))
        {
            page = tag switch
            {
                "lookup" => new LookupPage(),
                "wordbook" => new WordbookPage(),
                "review" => new ReviewPage(),
                "video" => new VideoPage(),
                "screen" => new ScreenTextPage(),
                "browser" => new BrowserPage(),
                "pdf" => new PdfPage(),
                "settings" => new SettingsPage(),
                "help" => new HelpPage(),
                _ => new HomePage(),
            };
            pages[tag] = page;
        }
        if (current != tag) { host.Child = page; current = tag; Motion.Enter([page], 28, 0, 300); }
        page.Shown(parameter);
    }

    // RebuildPages 换主题后重建原生页面，让代码里取的颜色跟着变；学习浏览器和 PDF 保留，避免网页重新加载
    public void RebuildPages()
    {
        foreach (var tag in pages.Keys.Where(tag => tag is not ("browser" or "pdf")).ToList()) pages.Remove(tag);
        if (current is { } open && !pages.ContainsKey(open)) { current = null; Navigate(open, null); }
    }

    public void OpenLookup(string text) => Open("lookup", text);

    // OpenBrowser 在学习浏览器打开 url；source 为词本「回到原文」的视频位置，页面就绪后跳回
    public void OpenBrowser(string url, JsonObject? source)
    {
        replay = source is not null && source["source"] is not null ? (JsonObject)source.DeepClone() : null;
        Open("browser", url);
    }

    public JsonObject? TakeReplay() { var value = replay; replay = null; return value; }

    // Notice 在页面顶部显示提示，error 为真用警告样式；5 秒后自动收起
    public void Notice(string text, bool error)
    {
        DispatcherQueue.TryEnqueue(async () =>
        {
            notice.Severity = error ? InfoBarSeverity.Warning : InfoBarSeverity.Success; notice.Message = text; notice.IsOpen = true;
            noticeTimer?.Cancel(); var timer = noticeTimer = new CancellationTokenSource();
            try { await Task.Delay(5000, timer.Token); notice.IsOpen = false; } catch (TaskCanceledException) { }
        });
    }

    // SendToBrowser 把全局快捷键（暂停、重听）转给学习浏览器里的视频
    public void SendToBrowser(JsonObject message)
    {
        if (BrowserPage.Current?.Core is { } core) App.Engine.SendToContent(core, message);
        else Notice("请先在学习浏览器打开有英文字幕的视频", true);
    }

    // BrowserFocused 主窗口在前台且正显示学习浏览器时为真，此时暂停 / 重听快捷键交给学习浏览器处理
    public bool BrowserFocused => AppWindow.IsVisible && Win32.GetForegroundWindow() == hwnd && current == "browser" && BrowserPage.Current?.Core is not null;

    public static bool NoActivateTest => TestHooks.Enabled && Environment.GetEnvironmentVariable("FLOWWORD_NATIVE_NO_ACTIVATE") == "1";

    public void ShowWindow()
    {
        if (NoActivateTest)
        {
            if (!AppWindow.IsVisible) AppWindow.Show(false);
            return;
        }
        if (!AppWindow.IsVisible) AppWindow.Show(true);
        if (AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Minimized } presenter) presenter.Restore();
        Activate(); Win32.SetForegroundWindow(hwnd);
    }

    // HideToTray 收起主窗口；第一次收起时用托盘气泡说明仍在后台运行
    public void HideToTray(bool silent = false)
    {
        AppWindow.Hide();
        if (!silent && !hintedTray) { hintedTray = true; App.Host.Balloon("FloWord 仍在后台运行", $"悬浮球、划词翻译和快捷键 {string.Join("+", Core.Hotkeys.Display(App.Hotkeys.Shortcut("capture")))} 随时可用；从托盘图标可以重新打开或退出。"); }
    }

    public void Quit() { quitting = true; Close(); }
}
