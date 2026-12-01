using System.Text.Json.Nodes;
using FlowWord.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Navigation;

namespace FlowWord.UI.Pages;

// SettingsPage 设置：7 个分类（翻译服务、语言、快捷键、功能选项、外观、数据、更新），支持跨分类搜索。
// 「功能选项」按功能页分小节（视频字幕、屏幕取词、学习浏览器、单词本），每节标题旁可一键打开功能页，
// 同一开关通过 FeatureOptions 与功能页双向同步
internal sealed class SettingsPage : AppPage
{
    private readonly StackPanel content = Ui.Stack(10);
    private readonly List<(string Key, string Label, StackPanel Panel, TextBlock Heading, SelectorBarItem Item)> categories = new();
    private readonly Dictionary<UIElement, string> keywords = new();
    private readonly SelectorBar bar = new();
    private readonly AutoSuggestBox search = new() { PlaceholderText = "搜索设置", QueryIcon = new SymbolIcon(Symbol.Find), Width = 240, VerticalAlignment = VerticalAlignment.Bottom };
    private readonly TextBlock noMatch = Ui.Body2("没有找到相关设置，换个词试试，例如「快捷键」「主题」「API」。");
    private ScrollViewer? body;
    private StackPanel current = Ui.Stack(10);
    private static string selected = "translation";
    private readonly ComboBox providerMode = new() { MinWidth = 200 };
    private readonly TextBox endpoint = new() { Header = "接口完整地址", PlaceholderText = "https://api.deepseek.com/chat/completions" };
    private readonly TextBox model = new() { Header = "模型名称" };
    private readonly ComboBox protocol = new() { Header = "接口协议", MinWidth = 220 };
    private readonly PasswordBox apiKey = new() { Header = "API Key" };
    private readonly ToggleSwitch prefetch = new() { Header = "播放时提前翻译后面几句（更快，但会多用额度）" };
    private readonly TextBox cliConnection = new() { Header = "Codex 连接文件内容（可选，启动本机桥接后自动填好）", AcceptsReturn = true, Height = 70 };
    private readonly TextBlock providerStatus = Ui.Caption("");
    private readonly StackPanel cloudFields, cliFields;
    private readonly Border modelSection;
    private readonly UIElement videoSection, screenSection, explainSection, browserSection, wordbookSection;
    private readonly UIElement updateCard;
    private readonly FontIcon updateIcon = Ui.Icon("", 28);
    private readonly TextBlock updateTitle = Ui.Strong("");
    private readonly TextBlock updateDetail = Ui.Caption("");
    private readonly TextBlock updateOutcome = Ui.Caption("");
    private readonly TextBlock updateNotesText = Ui.Body2("");
    private readonly ProgressBar updateProgress = new() { IsIndeterminate = true, Maximum = 100 };
    private Expander updateNotes = null!;
    private Button checkButton = null!, downloadButton = null!, restartButton = null!, cancelButton = null!;

    public SettingsPage()
    {
        NavigationCacheMode = NavigationCacheMode.Enabled;

        // 1. 翻译服务
        Category("translation", "翻译服务");
        Section("翻译服务", "联网翻译默认关闭。关闭时查词、截图识别、单词本和复习都能用。");
        Add(Ui.SettingRow("\uE774", "联网翻译", "开启后才会把要翻译的文字发给你选择的服务；截图与 PDF 文件本身不上传", FeatureOptions.BoundToggle("flowword.onlineTranslation.v1", () => App.Settings.Flag("flowword.onlineTranslation.v1"), async on => { await App.Settings.Set("flowword.onlineTranslation.v1", on); App.Engine.Broadcast(new JsonObject { ["storage"] = new JsonObject { ["flowword.onlineTranslation.v1"] = on } }, App.Settings); }, "联网翻译")));
        foreach (var (value, label) in new[] { ("off", "不使用模型"), ("cloud", "云端模型（DeepSeek、OpenAI 等）"), ("mymemory", "MyMemory 参考机译（免费，不含重点表达）"), ("codex-cli", "本机 Codex CLI（使用已登录的 ChatGPT）") }) providerMode.Items.Add(new ComboBoxItem { Content = label, Tag = value });
        Ui.AutomationName(providerMode, "翻译服务");
        providerMode.SelectionChanged += (_, _) => UpdateProviderFields();
        foreach (var (value, label) in new[] { ("chat-completions", "Chat Completions"), ("responses", "Responses") }) protocol.Items.Add(new ComboBoxItem { Content = label, Tag = value });
        Ui.AutomationName(endpoint, "接口完整地址"); Ui.AutomationName(model, "模型名称"); Ui.AutomationName(apiKey, "API Key");
        cloudFields = Ui.Stack(10, Ui.Row(8, Ui.Button("填入 DeepSeek 预设", null, () => _ = Preset("deepseek")), Ui.Button("填入 OpenAI 预设", null, () => _ = Preset("openai"))), endpoint, Ui.Row(12, model, protocol), apiKey, prefetch);
        model.MinWidth = 220;
        cliFields = Ui.Stack(10, Ui.Body2("需要本机已安装 Node.js 与官方 Codex CLI，并用 ChatGPT 账户登录。点下面的按钮会在后台启动桥接，令牌只保存在本机。"), Ui.Button("启动本机桥接", "\uE768", () => _ = StartBridge()), cliConnection);
        var actions = Ui.Row(8, Ui.Button("保存", "\uE74E", () => _ = SaveProvider(), accent: true), Ui.Button("测试连接", "\uE703", () => _ = TestProvider()), Ui.Button("清除密钥并关闭", "\uE74D", () => _ = ClearProvider()));
        modelSection = Ui.Card(Ui.Stack(12, Ui.Row(12, Ui.Strong("翻译服务"), providerMode), cloudFields, cliFields, actions, providerStatus), 16);
        Add(modelSection);

        // 2. 语言：学习语言范围、主学语言、识别方式与译文语言
        Category("language", "语言");
        Section("学习语言", "选你在学的语言和译文用的语言。只学英语时保持默认即可。");
        var languages = new LanguageSettings();
        foreach (var row in languages.Rows) keywords[Add(row)] = "语言 学习语言 主学语言 译文语言 识别语言 英语 法语 德语 西班牙语 俄语 日语 韩语 语言包 繁體中文 简体中文";

        // 3. 快捷键
        Category("hotkeys", "快捷键");
        Section("全局快捷键", "关闭主窗口后在任何地方都能用。点输入框后直接按下新的组合键（需含 Ctrl 或 Alt）。");
        foreach (var (action, label, description) in new[]
        {
            ("capture", "框选屏幕翻译", "冻结当前屏幕，框选后识别并翻译"),
            ("toggle-playback", "暂停 / 继续视频", "控制系统里正在播放的视频（任何播放器、网页）"),
            ("repeat-sentence", "重听这一句", "从句首重播这一句；画面识别兜底时的回退秒数在「功能选项 → 视频字幕」里改"),
            ("translate-clipboard", "翻译剪贴板", "翻译剪贴板里的英文；图片先在本机识别"),
            ("silent-ocr", "静默识别", "框选后只复制识别文字"),
        })
            Add(Ui.SettingRow("\uE765", label, description, HotkeyEditor(action)));

        // 4. 功能选项（按功能页分小节，与功能页双向同步）
        Category("features", "功能选项");
        Section("功能选项", "各功能的完整选项清单。同一个开关在这里和功能页里实时同步。");

        videoSection = Subsection("视频字幕", "悬浮球、四档字幕来源、重读回退、字幕位置与听写模式。", "video");
        foreach (var row in FeatureOptions.VideoRows(full: true)) Add(row);

        screenSection = Subsection("屏幕取词", "框选翻译、长文对照方式、剪贴板翻译、静默识别、全局划词与悬浮查词。", "screen");
        foreach (var row in FeatureOptions.ScreenTextRows(full: true)) Add(row);

        explainSection = Subsection("AI 讲解", "划词「✦ 讲解」、悬停术语「问 AI」和卡片里点词时用到的常用问题与回答长度。", "screen");
        foreach (var row in AskSettings.Rows()) Add(row);

        browserSection = Subsection("学习浏览器", "只影响主窗口里的「学习浏览器」页面。", "browser");
        foreach (var row in FeatureOptions.BrowserRows()) Add(row);

        wordbookSection = Subsection("单词本", "Anki 连接与词本备份恢复。", "wordbook");
        foreach (var row in FeatureOptions.WordbookRows()) Add(row);

        // 5. 外观
        Category("appearance", "外观");
        Section("外观", "");
        var theme = FeatureOptions.BoundCombo(
            "native.theme",
            () => App.Settings.Text("native.theme") switch { "light" => "light", "dark" => "dark", _ => "system" },
            async value => { await App.Settings.Set("native.theme", value); App.ApplyTheme(); },
            "主题", 160,
            ("system", "跟随系统"), ("light", "浅色"), ("dark", "深色"));
        Add(Ui.SettingRow("\uE790", "主题", "主窗口、结果卡和悬浮球菜单", theme));

        // 6. 数据
        Category("data", "数据");
        Section("数据", "所有收藏、复习记录和设置都只保存在本机。");
        Add(Ui.SettingRow("\uE8B7", "数据文件夹", AppPaths.DataDir, Ui.Button("打开", null, () => _ = Windows.System.Launcher.LaunchFolderPathAsync(AppPaths.DataDir))));
        Add(Ui.SettingRow("\uEDE1", "备份与恢复", "在单词本页导出或导入 JSON 备份（不含模型密钥）", Ui.Button("打开单词本", null, () => App.Shell?.Open("wordbook"))));

        // 7. 更新
        Category("update", "更新");
        Section("更新", "检查并安装 FloWord 原生版的新版本。单词本、复习记录和设置都在数据文件夹里，更新不会改动。");
        updateCard = Add(BuildUpdateCard());
        keywords[updateCard] = "检查更新 升级 新版本 版本号 自动更新 手动更新";
        var updateMode = FeatureOptions.BoundCombo(
            UpdateService.ModeKey,
            () => UpdateService.Manual ? "manual" : "auto",
            async value => { await App.Settings.Set(UpdateService.ModeKey, value); UpdateService.Schedule(value == "auto" ? TimeSpan.FromSeconds(5) : null); },
            "更新方式", 160,
            ("auto", "自动更新"), ("manual", "手动更新"));
        Add(Ui.SettingRow("", "更新方式", "自动：后台定期检查并下载，退出或下次启动时安装。手动：只在点「检查更新」时联网，装不装由你决定", updateMode));
        Add(Ui.SettingRow("", "关于", $"FloWord 原生版 {UpdateService.Current} · WinUI 3", Ui.Button("重看新手引导", null, () => _ = Onboarding.Show(XamlRoot))));
        Add(Ui.Caption("检查更新只访问 GitHub 上的 FloWord 发布页，不发送任何学习数据。安装包下载后核对 SHA-256 校验值，安装前备份当前版本，替换失败会自动还原。"));
        Loaded += (_, _) => { UpdateService.Changed += RefreshUpdate; RefreshUpdate(); };
        Unloaded += (_, _) => UpdateService.Changed -= RefreshUpdate;

        BuildLayout();
    }

    // BuildUpdateCard 更新状态卡：与 Windows 更新页一致，左侧状态图标，中间标题和说明，右侧当前能做的操作；下方是进度条与更新内容
    private Border BuildUpdateCard()
    {
        checkButton = Ui.Button("检查更新", "", () => _ = UpdateService.Check(user: true));
        downloadButton = Ui.Button("下载并安装", "", () => _ = UpdateService.Download(), accent: true);
        restartButton = Ui.Button("立即重启并更新", "", UpdateService.InstallNow, accent: true);
        cancelButton = Ui.Button("取消下载", "", UpdateService.CancelDownload);
        var head = new Grid { ColumnSpacing = 16 };
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        updateIcon.VerticalAlignment = VerticalAlignment.Center;
        head.Children.Add(updateIcon);
        updateTitle.FontSize = 16;
        var text = Ui.Stack(2, updateTitle, updateDetail); text.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(text, 1); head.Children.Add(text);
        var actions = Ui.Row(8, cancelButton, checkButton, downloadButton, restartButton); actions.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(actions, 2); head.Children.Add(actions);
        updateProgress.Visibility = Visibility.Collapsed;
        Ui.AutomationName(updateProgress, "更新进度");
        var page = Ui.Link("在 GitHub 查看发布说明 →", () => _ = Windows.System.Launcher.LaunchUriAsync(new Uri(UpdateService.Latest?.Page ?? UpdateService.ReleasesPage)));
        updateNotesText.IsTextSelectionEnabled = true;
        updateNotes = new Expander { Header = "更新内容", Content = Ui.Stack(6, updateNotesText, page), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Visibility = Visibility.Collapsed };
        Ui.AutomationName(updateNotes, "更新内容");
        updateOutcome.Visibility = Visibility.Collapsed;
        return Ui.Card(Ui.Stack(12, head, updateProgress, updateOutcome, updateNotes), 20);
    }

    // RefreshUpdate 按 UpdateService 的状态刷新更新卡
    private void RefreshUpdate()
    {
        var phase = UpdateService.State;
        var latest = UpdateService.Latest;
        var current = UpdateService.Current;
        string glyph = "", title, detail;
        Brush brush = Ui.Accent;
        switch (phase)
        {
            case UpdateService.Phase.Checking:
                title = "正在检查更新…"; detail = $"当前版本 {current}"; break;
            case UpdateService.Phase.UpToDate:
                glyph = ""; brush = Ui.Res("SystemFillColorSuccessBrush");
                title = "已是最新版本"; detail = $"当前版本 {current} · 上次检查 {When(UpdateService.LastCheck)}"; break;
            case UpdateService.Phase.Available when latest is not null:
                glyph = ""; title = $"发现新版本 {latest.Version}";
                detail = $"当前版本 {current}" + (latest.Published is { } at ? $" · 发布于 {at.LocalDateTime:yyyy-MM-dd}" : "") + $" · 安装包 {UpdateService.Megabytes(latest.Size)}";
                if (!UpdateService.InstallAllowed) detail += " · 开发版不自动安装";
                break;
            case UpdateService.Phase.Downloading when latest is not null:
                glyph = ""; title = $"正在下载 {latest.Version}";
                detail = $"已下载 {UpdateService.Megabytes(UpdateService.Received)} / {UpdateService.Megabytes(latest.Size)}，完成后核对校验值"; break;
            case UpdateService.Phase.Ready when latest is not null:
                glyph = ""; title = $"新版本 {latest.Version} 已准备好";
                detail = "退出或下次启动 FloWord 时自动安装，也可以现在重启更新"; break;
            case UpdateService.Phase.Failed:
                glyph = ""; brush = Ui.Res("SystemFillColorCautionBrush");
                title = latest is not null && latest.Version > current ? "更新没有完成" : "检查更新失败"; detail = UpdateService.Error; break;
            default:
                title = $"FloWord {current}"; detail = UpdateService.LastCheck is null ? "还没有检查过更新" : $"上次检查 {When(UpdateService.LastCheck)}"; break;
        }
        updateIcon.Glyph = glyph; updateIcon.Foreground = brush;
        updateTitle.Text = title; updateDetail.Text = detail;
        Ui.AutomationName(updateTitle, title);
        var busy = phase is UpdateService.Phase.Checking or UpdateService.Phase.Downloading;
        var offer = phase is UpdateService.Phase.Available or UpdateService.Phase.Ready;
        checkButton.Visibility = busy ? Visibility.Collapsed : Visibility.Visible;
        if (offer && UpdateService.InstallAllowed) checkButton.ClearValue(StyleProperty); else checkButton.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
        downloadButton.Visibility = phase == UpdateService.Phase.Available && UpdateService.InstallAllowed ? Visibility.Visible : Visibility.Collapsed;
        restartButton.Visibility = phase == UpdateService.Phase.Ready ? Visibility.Visible : Visibility.Collapsed;
        cancelButton.Visibility = phase == UpdateService.Phase.Downloading ? Visibility.Visible : Visibility.Collapsed;
        updateProgress.Visibility = busy ? Visibility.Visible : Visibility.Collapsed;
        updateProgress.IsIndeterminate = phase == UpdateService.Phase.Checking || latest is not { Size: > 0 };
        if (phase == UpdateService.Phase.Downloading && latest is { Size: > 0 }) updateProgress.Value = Math.Min(100, UpdateService.Received * 100.0 / latest.Size);
        updateOutcome.Text = UpdateService.LastOutcome ?? "";
        updateOutcome.Visibility = UpdateService.LastOutcome is null ? Visibility.Collapsed : Visibility.Visible;
        var notes = latest is not null && latest.Version > current && phase is UpdateService.Phase.Available or UpdateService.Phase.Downloading or UpdateService.Phase.Ready;
        updateNotesText.Text = latest?.Notes is { Length: > 0 } body ? body : "这个版本没有附带说明。";
        updateNotes.Visibility = notes ? Visibility.Visible : Visibility.Collapsed;
    }

    private static string When(DateTimeOffset? at)
    {
        if (at is not { } value) return "从未";
        var local = value.LocalDateTime;
        if (local.Date == DateTime.Today) return "今天 " + local.ToString("HH:mm");
        if (local.Date == DateTime.Today.AddDays(-1)) return "昨天 " + local.ToString("HH:mm");
        return local.ToString("M月d日 HH:mm");
    }

    // BuildLayout 顶部固定：标题、搜索框和分类栏；下方只滚动当前分类的内容
    private void BuildLayout()
    {
        var titleRow = new Grid { ColumnSpacing = 16 };
        titleRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        titleRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        titleRow.Children.Add(Ui.Title("设置"));
        Grid.SetColumn(search, 1); titleRow.Children.Add(search);
        Ui.AutomationName(search, "搜索设置");
        search.TextChanged += (_, _) => Filter(search.Text);
        search.QuerySubmitted += (_, args) => Filter(args.QueryText);
        Ui.AutomationName(bar, "设置分类");
        bar.SelectionChanged += (_, _) =>
        {
            if (bar.SelectedItem?.Tag is not string key) return;
            selected = key;
            if (search.Text.Length > 0) search.Text = "";
            Filter("");
            body?.ChangeView(null, 0, null, true);
            if (categories.FirstOrDefault(item => item.Key == key).Panel is { } panel) Motion.Enter([panel], 8, 0, 200);
        };
        var barScroll = new ScrollViewer { Content = bar, HorizontalScrollMode = ScrollMode.Enabled, HorizontalScrollBarVisibility = ScrollBarVisibility.Hidden, VerticalScrollMode = ScrollMode.Disabled, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled, Margin = new Thickness(-12, 0, 0, 0) };
        var header = Ui.Stack(10, titleRow, barScroll);
        header.MaxWidth = 900; header.HorizontalAlignment = HorizontalAlignment.Stretch; header.Margin = new Thickness(36, 24, 36, 4);
        noMatch.Visibility = Visibility.Collapsed;
        body = Ui.PageScroll(Ui.Stack(10, noMatch, content), 900);
        if (body.Content is FrameworkElement inner) inner.Margin = new Thickness(36, 12, 36, 40);
        var layout = new Grid();
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        layout.Children.Add(header);
        Grid.SetRow(body, 1); layout.Children.Add(body);
        Content = layout;
        Select(selected);
    }

    private void Category(string key, string label)
    {
        var heading = Ui.Subtitle(label); heading.Visibility = Visibility.Collapsed; heading.Margin = new Thickness(0, 14, 0, 2);
        var panel = Ui.Stack(10, heading); panel.Visibility = Visibility.Collapsed;
        var item = new SelectorBarItem { Text = label, Tag = key };
        Ui.AutomationName(item, label);
        bar.Items.Add(item);
        categories.Add((key, label, panel, heading, item));
        content.Children.Add(panel);
        current = panel;
    }

    private T Add<T>(T element) where T : UIElement { current.Children.Add(element); return element; }

    private void Select(string key)
    {
        var target = categories.FirstOrDefault(item => item.Key == key);
        if (target.Item is null) target = categories[0];
        selected = target.Key;
        if (!ReferenceEquals(bar.SelectedItem, target.Item)) bar.SelectedItem = target.Item;
        Filter(search.Text);
    }

    // Filter 没有搜索词时只显示当前分类；有搜索词时跨分类显示命中的设置
    private void Filter(string query)
    {
        query = query.Trim();
        var searching = query.Length > 0;
        var any = false;
        foreach (var (key, label, panel, heading, _) in categories)
        {
            if (!searching)
            {
                heading.Visibility = Visibility.Collapsed;
                foreach (var child in panel.Children) if (!ReferenceEquals(child, heading)) child.Visibility = Visibility.Visible;
                panel.Visibility = key == selected ? Visibility.Visible : Visibility.Collapsed;
                continue;
            }
            var whole = label.Contains(query, StringComparison.OrdinalIgnoreCase);
            var hits = 0;
            UIElement? section = null; var sectionHit = false; var sectionShown = false;
            foreach (var child in panel.Children)
            {
                if (ReferenceEquals(child, heading)) continue;
                var match = whole || Texts(child).Any(text => text.Contains(query, StringComparison.OrdinalIgnoreCase));
                if (child is FrameworkElement { Tag: "section" })
                {
                    section = child; sectionHit = match; sectionShown = match;
                    child.Visibility = match ? Visibility.Visible : Visibility.Collapsed;
                    if (match) hits++;
                    continue;
                }
                var show = match || sectionHit;
                child.Visibility = show ? Visibility.Visible : Visibility.Collapsed;
                if (show) { hits++; if (section is not null && !sectionShown) { section.Visibility = Visibility.Visible; sectionShown = true; } }
            }
            heading.Visibility = hits > 0 ? Visibility.Visible : Visibility.Collapsed;
            panel.Visibility = hits > 0 ? Visibility.Visible : Visibility.Collapsed;
            any |= hits > 0;
        }
        noMatch.Visibility = searching && !any ? Visibility.Visible : Visibility.Collapsed;
        bar.Opacity = searching ? 0.55 : 1;
    }

    private IEnumerable<string> Texts(object? node)
    {
        if (node is UIElement element && keywords.TryGetValue(element, out var extra)) yield return extra;
        switch (node)
        {
            case string text: yield return text; break;
            case TextBlock block: yield return block.Text; break;
            case Panel panel: foreach (var child in panel.Children) foreach (var text in Texts(child)) yield return text; break;
            case Border border: foreach (var text in Texts(border.Child)) yield return text; break;
            case Expander expander: foreach (var text in Texts(expander.Header)) yield return text; foreach (var text in Texts(expander.Content)) yield return text; break;
            case ToggleSwitch toggle: foreach (var text in Texts(toggle.Header)) yield return text; break;
            case TextBox box: foreach (var text in Texts(box.Header)) yield return text; break;
            case PasswordBox password: foreach (var text in Texts(password.Header)) yield return text; break;
            case ComboBox combo: foreach (var text in Texts(combo.Header)) yield return text; foreach (var item in combo.Items) foreach (var text in Texts(item)) yield return text; break;
            case ContentControl control: foreach (var text in Texts(control.Content)) yield return text; break;
        }
    }

    public override async void Shown(object? parameter)
    {
        await LoadProvider();
        var target = parameter as string ?? "";
        UIElement? scrollTo = null;
        switch (target)
        {
            case "model":
                Select("translation");
                scrollTo = modelSection;
                break;
            case "hotkeys":
                Select("hotkeys");
                break;
            case "language":
                Select("language");
                break;
            case "features:video":
                Select("features");
                scrollTo = videoSection;
                break;
            case "selection" or "features:screen":
                Select("features");
                scrollTo = screenSection;
                break;
            case "explain" or "features:explain":
                Select("features");
                scrollTo = explainSection;
                break;
            case "features:browser":
                Select("features");
                scrollTo = browserSection;
                break;
            case "features:wordbook" or "anki":
                Select("features");
                scrollTo = wordbookSection;
                break;
            case "appearance":
                Select("appearance");
                break;
            case "data":
                Select("data");
                break;
            case "update":
                Select("update");
                break;
        }
        if (scrollTo is not null) DispatcherQueue.TryEnqueue(() => scrollTo.StartBringIntoView(new BringIntoViewOptions { VerticalAlignmentRatio = 0.08 }));
    }

    private StackPanel Section(string title, string description)
    {
        var head = Ui.Stack(2); if (description.Length > 0) head.Children.Add(Ui.Body2(description));
        head.Tag = "section"; head.Margin = new Thickness(0, 0, 0, description.Length > 0 ? 4 : 0);
        keywords[head] = title;
        Add(head);
        return head;
    }

    // Subsection 「功能选项」里按功能页划分的小节，标题旁带「打开功能页 →」链接
    private StackPanel Subsection(string title, string description, string pageTag)
    {
        var row = new Grid { ColumnSpacing = 12 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.Children.Add(Ui.Subtitle(title));
        var open = Ui.Link("打开功能页 →", () => App.Shell?.Open(pageTag));
        open.VerticalAlignment = VerticalAlignment.Center;
        Ui.AutomationName(open, "打开功能页：" + title);
        Grid.SetColumn(open, 1); row.Children.Add(open);
        var head = Ui.Stack(2, row);
        if (description.Length > 0) head.Children.Add(Ui.Caption(description));
        head.Tag = "section";
        head.Margin = new Thickness(0, 12, 0, 2);
        keywords[head] = title + " " + description;
        Add(head);
        return head;
    }

    private static FrameworkElement HotkeyEditor(string action)
    {
        var box = new TextBox { Text = string.Join(" + ", Hotkeys.Display(App.Hotkeys.Shortcut(action))), IsReadOnly = true, MinWidth = 200 };
        Ui.AutomationName(box, "快捷键 " + action);
        box.PreviewKeyDown += async (_, args) =>
        {
            if (args.Key is Windows.System.VirtualKey.Tab or Windows.System.VirtualKey.Escape) return;
            args.Handled = true;
            var parts = new List<string>();
            bool Down(Windows.System.VirtualKey key) => Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(key).HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down);
            if (Down(Windows.System.VirtualKey.Control)) parts.Add("Control"); if (Down(Windows.System.VirtualKey.Menu)) parts.Add("Alt"); if (Down(Windows.System.VirtualKey.Shift)) parts.Add("Shift");
            var key = args.Key.ToString();
            if (args.Key is Windows.System.VirtualKey.Control or Windows.System.VirtualKey.Menu or Windows.System.VirtualKey.Shift or Windows.System.VirtualKey.LeftWindows) return;
            if (key.StartsWith("Number") && key.Length == 7) key = key[6..];
            parts.Add(key);
            var combo = string.Join("+", parts);
            try { var saved = await App.Hotkeys.Change(action, combo); box.Text = string.Join(" + ", Hotkeys.Display(saved)); App.Shell?.Notice("快捷键已更新为 " + box.Text, false); }
            catch (Exception error) { box.Text = string.Join(" + ", Hotkeys.Display(App.Hotkeys.Shortcut(action))); App.Shell?.Notice(error.Message, true); }
        };
        return box;
    }

    private async Task LoadProvider()
    {
        var result = await App.Engine.Send(new JsonObject { ["type"] = "DESKTOP_PROVIDER_GET" });
        if (result["config"] is not JsonObject config) return;
        var mode = config["mode"]?.ToString() ?? "off";
        providerMode.SelectedItem = providerMode.Items.OfType<ComboBoxItem>().FirstOrDefault(item => item.Tag?.ToString() == mode) ?? providerMode.Items[0];
        endpoint.Text = mode == "codex-cli" ? "" : config["endpoint"]?.ToString() ?? ""; model.Text = config["model"]?.ToString() ?? "";
        protocol.SelectedItem = protocol.Items.OfType<ComboBoxItem>().FirstOrDefault(item => item.Tag?.ToString() == (config["protocol"]?.ToString() ?? "chat-completions")) ?? protocol.Items[0];
        prefetch.IsOn = config["prefetch"]?.GetValue<bool>() == true;
        apiKey.Password = ""; apiKey.PlaceholderText = result["hasKey"]?.GetValue<bool>() == true ? "已保存，留空表示不修改" : "粘贴 API Key";
        UpdateProviderFields();
    }

    private void UpdateProviderFields()
    {
        var mode = (providerMode.SelectedItem as ComboBoxItem)?.Tag?.ToString();
        cloudFields.Visibility = mode == "cloud" ? Visibility.Visible : Visibility.Collapsed;
        cliFields.Visibility = mode == "codex-cli" ? Visibility.Visible : Visibility.Collapsed;
    }

    private JsonObject FormConfig()
    {
        var mode = (providerMode.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "off";
        return new JsonObject { ["mode"] = mode, ["endpoint"] = mode == "codex-cli" ? NetworkProxy.BridgeOrigin : endpoint.Text.Trim(), ["model"] = model.Text.Trim(), ["apiKey"] = apiKey.Password.Trim(), ["protocol"] = (protocol.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "chat-completions", ["prefetch"] = prefetch.IsOn, ["prefetchExpressions"] = false };
    }

    private async Task Preset(string name)
    {
        var result = await App.Engine.Send(new JsonObject { ["type"] = "DESKTOP_PROVIDER_PRESET", ["name"] = name, ["protocol"] = (protocol.SelectedItem as ComboBoxItem)?.Tag?.ToString() });
        if (result["preset"] is JsonObject preset) { endpoint.Text = preset["endpoint"]?.ToString() ?? ""; model.Text = preset["model"]?.ToString() ?? ""; apiKey.Password = ""; providerStatus.Text = "已填入预设，粘贴 API Key 后保存才生效"; }
    }

    private async Task SaveProvider()
    {
        providerStatus.Text = "正在保存…";
        var request = new JsonObject { ["type"] = "DESKTOP_PROVIDER_SAVE", ["config"] = FormConfig() };
        if (cliConnection.Text.Trim().Length > 0) request["cliConnection"] = cliConnection.Text.Trim();
        var result = await App.Engine.Send(request);
        if (result["ok"]?.GetValue<bool>() != true) { providerStatus.Text = result["error"]?.ToString() ?? "保存失败"; return; }
        var mode = (providerMode.SelectedItem as ComboBoxItem)?.Tag?.ToString();
        if (mode != "off" && !App.Settings.Flag("flowword.onlineTranslation.v1")) { await App.Settings.Set("flowword.onlineTranslation.v1", true); App.Engine.Broadcast(new JsonObject { ["storage"] = new JsonObject { ["flowword.onlineTranslation.v1"] = true } }, App.Settings); }
        providerStatus.Text = mode == "off" ? "已保存：不使用翻译模型" : "已保存并开启联网翻译";
        await LoadProvider();
    }

    private async Task TestProvider()
    {
        providerStatus.Text = "正在测试连接…";
        var request = new JsonObject { ["type"] = "DESKTOP_PROVIDER_TEST", ["config"] = FormConfig() };
        if (cliConnection.Text.Trim().Length > 0) request["cliConnection"] = cliConnection.Text.Trim();
        var result = await App.Engine.Send(request);
        providerStatus.Text = result["ok"]?.GetValue<bool>() == true ? result["message"]?.ToString() + "；还没保存，点「保存」才生效" : result["error"]?.ToString() ?? "连接失败";
    }

    private async Task ClearProvider()
    {
        await App.Engine.Send(new JsonObject { ["type"] = "DESKTOP_PROVIDER_CLEAR" });
        providerStatus.Text = "已清除密钥，翻译服务已关闭"; await LoadProvider();
    }

    private async Task StartBridge()
    {
        providerStatus.Text = "正在启动本机桥接…";
        try { var connection = await CodexBridge.Start(); cliConnection.Text = new JsonObject { ["endpoint"] = connection["endpoint"]?.DeepClone(), ["token"] = connection["token"]?.DeepClone() }.ToJsonString(); providerStatus.Text = "桥接已启动，点「保存」完成配置"; }
        catch (Exception error) { providerStatus.Text = error.Message; }
    }
}
