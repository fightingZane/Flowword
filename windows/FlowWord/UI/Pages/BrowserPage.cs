using FlowWord.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Navigation;
using Microsoft.Web.WebView2.Core;

namespace FlowWord.UI.Pages;

// BrowserPage 学习浏览器：在原生窗口里打开网页，自动注入原有的视频字幕学习、划词翻译与悬浮查词
// 网页拿不到主程序的任何接口，只能发经令牌校验、白名单内的学习请求
internal sealed class BrowserPage : AppPage
{
    public static BrowserPage? Current { get; private set; }
    private readonly WebView2 web = new() { Visibility = Visibility.Collapsed };
    private readonly TextBox address = new() { PlaceholderText = "输入网址，例如 youtube.com", MinWidth = 300 };
    private readonly Button back, forward, reload;
    private readonly ProgressBar loading = new() { IsIndeterminate = true, Visibility = Visibility.Collapsed };
    private readonly StackPanel empty;
    private Task? ready;
    public CoreWebView2? Core => web.CoreWebView2;
    public string? Url => web.CoreWebView2?.Source;
    public string? PageTitle => web.CoreWebView2?.DocumentTitle;

    public BrowserPage()
    {
        NavigationCacheMode = NavigationCacheMode.Required;
        Current = this;
        Ui.AutomationName(address, "学习网页地址");
        address.KeyDown += (_, args) => { if (args.Key == Windows.System.VirtualKey.Enter) { args.Handled = true; Go(address.Text); } };
        back = Ui.IconButton("", "后退", () => { if (web.CanGoBack) web.GoBack(); });
        forward = Ui.IconButton("", "前进", () => { if (web.CanGoForward) web.GoForward(); });
        reload = Ui.IconButton("", "刷新", () => web.Reload());
        var external = Ui.IconButton("", "用系统浏览器打开", () => { if (Url is { Length: > 0 } url) _ = Windows.System.Launcher.LaunchUriAsync(new Uri(url)); });
        var toolbar = new Grid { ColumnSpacing = 6, Padding = new Thickness(16, 8, 16, 8) };
        toolbar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); toolbar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); toolbar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        toolbar.ColumnDefinitions.Add(new ColumnDefinition()); toolbar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        toolbar.Children.Add(back); Grid.SetColumn(forward, 1); toolbar.Children.Add(forward); Grid.SetColumn(reload, 2); toolbar.Children.Add(reload);
        Grid.SetColumn(address, 3); toolbar.Children.Add(address); Grid.SetColumn(external, 4); toolbar.Children.Add(external);

        empty = Ui.Stack(14,
            Ui.Title("学习浏览器"),
            Ui.Body2("在这里打开有英文字幕的视频或英文网页，FloWord 会自动接入："),
            Tip("", "看视频", "播放时点页面右侧的 FloWord 悬浮球（或按 Ctrl+Alt+F8）暂停，看当前这句的整句译文和重点表达；Ctrl+Alt+F7 重听这一句。"),
            Tip("", "读网页", "选中一段英文，点出现的「翻译」；开启悬浮查词后，鼠标停在单词上就能看释义。"),
            Tip("", "收藏", "在任何结果里点「加入」，词句连同原文位置一起进单词本，之后可以一键回到视频原处。"),
            Ui.Row(8, Ui.Button("打开 YouTube", "", () => Go("https://www.youtube.com"), accent: true), Ui.Button("打开 BBC Learning English", "", () => Go("https://www.bbc.co.uk/learningenglish"))));
        var emptyHost = Ui.PageScroll(empty, 760);

        var grid = new Grid();
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); grid.RowDefinitions.Add(new RowDefinition());
        grid.Children.Add(toolbar); Grid.SetRow(loading, 1); grid.Children.Add(loading);
        Grid.SetRow(emptyHost, 2); grid.Children.Add(emptyHost); Grid.SetRow(web, 2); grid.Children.Add(web);
        Content = grid;
        UpdateButtons();
    }

    private static Border Tip(string glyph, string title, string text) => Ui.Card(Ui.Row(12, Ui.Icon(glyph, 20, Ui.Accent), Ui.Stack(2, Ui.Strong(title), Ui.Body2(text))), 14);

    public override void Shown(object? parameter) { if (parameter is string url && url.Length > 0) Go(url); }

    private Task Ensure() => ready ??= Init();

    private async Task Init()
    {
        var env = await App.Engine.EnsureEnvironment();
        await web.EnsureCoreWebView2Async(env);
        await App.Engine.ConfigureContent(web.CoreWebView2, HostCommands.Content);
        var core = web.CoreWebView2;
        core.NewWindowRequested += (_, args) => { args.Handled = true; if (args.Uri.StartsWith("http")) core.Navigate(args.Uri); };
        core.NavigationStarting += (_, args) => { if (!args.Uri.StartsWith("http://") && !args.Uri.StartsWith("https://")) { args.Cancel = true; return; } loading.Visibility = Visibility.Visible; };
        core.NavigationCompleted += (_, _) => { loading.Visibility = Visibility.Collapsed; address.Text = core.Source; UpdateButtons(); };
        core.SourceChanged += (_, _) => { address.Text = core.Source; UpdateButtons(); };
    }

    private void UpdateButtons() { back.IsEnabled = web.CanGoBack; forward.IsEnabled = web.CanGoForward; reload.IsEnabled = web.CoreWebView2 is not null; }

    // Go 规范网址后打开：补全协议，只允许 HTTP / HTTPS，拒绝带账号密码的地址
    public async void Go(string raw)
    {
        var text = (raw ?? "").Trim(); if (text.Length == 0 || text.Contains(' ')) { App.Shell?.Notice("请输入有效网页地址", true); return; }
        if (!System.Text.RegularExpressions.Regex.IsMatch(text, "^[a-zA-Z][a-zA-Z0-9+.-]*:")) text = (System.Text.RegularExpressions.Regex.IsMatch(text, "^(localhost|127\\.0\\.0\\.1)(:\\d+)?(/|$)") ? "http://" : "https://") + text;
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || (uri.Scheme != "https" && uri.Scheme != "http") || uri.UserInfo.Length > 0) { App.Shell?.Notice("请输入有效网页地址", true); return; }
        await Ensure();
        web.Visibility = Visibility.Visible;
        web.CoreWebView2.Navigate(uri.AbsoluteUri);
    }
}

// PdfPage 本地 PDF 阅读：复用原有阅读器，选择文件后读取文字、选文翻译、按页码跳转；文件不上传
internal sealed class PdfPage : AppPage
{
    private readonly WebView2 web = new();
    private Task? ready;

    public PdfPage()
    {
        NavigationCacheMode = NavigationCacheMode.Required;
        Content = web;
        Loaded += (_, _) => ready ??= Init();
    }

    private async Task Init()
    {
        var env = await App.Engine.EnsureEnvironment();
        await web.EnsureCoreWebView2Async(env);
        await App.Engine.ConfigureTrusted(web.CoreWebView2);
        web.CoreWebView2.Navigate(Engine.TrustedOrigin + "/index.html?mode=pdf");
    }
}
