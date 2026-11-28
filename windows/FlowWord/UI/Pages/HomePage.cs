using System.Text.Json.Nodes;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Navigation;

namespace FlowWord.UI.Pages;

// HomePage 首页：一眼看懂能做什么。四个入口卡（框选翻译、查词翻译、看视频学、复习），翻译服务状态与最近学习
internal sealed class HomePage : AppPage
{
    private readonly StackPanel root = Ui.Stack(20);
    private readonly TextBlock reviewCount = Ui.Text("—", 32, FontWeights.SemiBold);
    private readonly TextBlock reviewUnit = Ui.Body2("正在读取…");
    private readonly TextBlock reviewHint = Ui.Caption("每轮最多 10 个，按记忆曲线安排");
    private readonly StackPanel status = Ui.Stack(8);
    private readonly StackPanel recent = Ui.Stack(4);
    private int recentVersion;

    public HomePage()
    {
        App.Trace("home ctor"); NavigationCacheMode = NavigationCacheMode.Enabled;
        var hour = DateTime.Now.Hour;
        root.Children.Add(Ui.Stack(4, Ui.Title(hour < 6 ? "夜深了，学一句就休息" : hour < 12 ? "早上好" : hour < 18 ? "下午好" : "晚上好"), Ui.Body2("看视频、读网页、屏幕上任何英文，框一下就能翻译和收藏。下面是最常用的四件事。")));
        root.Children.Add(status);

        var grid = new Grid { ColumnSpacing = 12, RowSpacing = 12 };
        grid.ColumnDefinitions.Add(new ColumnDefinition()); grid.ColumnDefinitions.Add(new ColumnDefinition());
        grid.RowDefinitions.Add(new RowDefinition()); grid.RowDefinitions.Add(new RowDefinition());
        var capture = Entry("\uE7A8", "屏幕取词与框选", "按快捷键或点下面的按钮，拖动框住屏幕上的英文；也能管理划词、悬浮查词与剪贴板翻译。", Ui.Row(8, Ui.Button("开始框选", "\uE7A8", () => _ = App.Capture.Start(hideMain: true), accent: true, tooltip: "开始框选屏幕翻译"), Ui.Button("屏幕取词", null, () => App.Shell?.Open("screen")), Ui.HotkeyBadge("capture")));
        var input = new TextBox { PlaceholderText = "输入单词或整句，回车", MinWidth = 200 };
        Ui.AutomationName(input, "首页查词输入");
        input.KeyDown += (_, args) => { if (args.Key == Windows.System.VirtualKey.Enter && input.Text.Trim().Length > 0) { App.Shell?.OpenLookup(input.Text.Trim()); input.Text = ""; } };
        var lookup = Entry("\uE8C1", "查词与翻译", "单词给出释义、音标和例句；整句给出译文并标出值得记住的表达。", input);
        var video = Entry("\uE714", "视频字幕与网页学习", "悬浮球会自动判断：有视频取整句字幕，没视频直接框选；快捷键始终只做固定动作。", Ui.Row(8, Ui.Button("视频字幕", "\uE714", () => App.Shell?.Open("video")), Ui.Button("学习浏览器", "\uE774", () => App.Shell?.Open("browser")), Ui.Button("打开 PDF", "\uE8A5", () => App.Shell?.Open("pdf"))));
        reviewCount.VerticalAlignment = VerticalAlignment.Bottom;
        reviewUnit.VerticalAlignment = VerticalAlignment.Bottom;
        reviewUnit.Margin = new Thickness(0, 0, 0, 5);
        var reviewRow = Ui.Row(8, reviewCount, reviewUnit, Ui.Button("开始复习", "\uE768", () => App.Shell?.Open("review")));
        var review = Entry("\uE8EE", "今日复习", "按艾宾浩斯间隔安排需要巩固的词句。", reviewRow, reviewHint);
        Place(grid, capture, 0, 0); Place(grid, lookup, 0, 1); Place(grid, video, 1, 0); Place(grid, review, 1, 1);
        root.Children.Add(grid);

        root.Children.Add(Ui.Subtitle("最近学习"));
        root.Children.Add(recent);
        var help = Ui.Link("第一次用？看看 1 分钟上手", () => App.Shell?.Open("help"));
        root.Children.Add(help);
        Content = Ui.PageScroll(root); App.Trace("home content");
        Loaded += (_, _) => Motion.Enter(root.Children.Cast<UIElement>());
        App.Engine.Event += value =>
        {
            var type = value["message"]?["type"]?.ToString();
            if (type == "FLOWWORD_DESKTOP_HISTORY_CHANGED") DispatcherQueue.TryEnqueue(() => _ = RefreshRecent());
            else if (type is "FLOWWORD_BOOK_CHANGED" or "FLOWWORD_PROVIDER_CHANGED" || value["storage"] is not null) DispatcherQueue.TryEnqueue(() => _ = Refresh());
        };
    }

    public override void Shown(object? parameter) { _ = Refresh(); }

    private static void Place(Grid grid, FrameworkElement element, int row, int column) { Grid.SetRow(element, row); Grid.SetColumn(element, column); grid.Children.Add(element); }

    private static Grid Entry(string glyph, string title, string description, FrameworkElement action, UIElement? extra = null)
    {
        var head = Ui.Row(10, Ui.Icon(glyph, 20, Ui.Accent), Ui.Strong(title, 16));
        var stack = Ui.Stack(8, head, Ui.Body2(description));
        if (extra is not null) stack.Children.Add(extra);
        stack.Children.Add(action);
        var card = Ui.LiftCard(stack, 18); card.MinHeight = 150;
        return card;
    }

    // Refresh 读取待复习数、翻译服务状态与最近学习
    private async Task Refresh()
    {
        try
        {
            var summary = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_REVIEW_SUMMARY" });
            var count = summary["count"]?.GetValue<int>() ?? 0;
            reviewCount.Text = count + (summary["capped"]?.GetValue<bool>() == true ? "+" : "");
            reviewUnit.Text = count > 0 ? "个词句今天该复习" : "今天没有待复习的";
            reviewHint.Text = count > 0 ? "每轮最多 10 个，按记忆曲线安排" : "收藏的词句会按记忆曲线自动安排复习";
            await RefreshStatus();
            await RefreshRecent();
        }
        catch (Exception error) { reviewHint.Text = "学习引擎还没准备好：" + error.Message; }
    }

    // RefreshRecent 单独刷新最近记录，字幕跟随时不重排首页其他区块
    private async Task RefreshRecent()
    {
        if (XamlRoot is null) return;
        var version = ++recentVersion;
        var history = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_HISTORY_LIST" });
        if (version != recentVersion || history["ok"]?.GetValue<bool>() != true) return;
        recent.Children.Clear();
        var items = (history["items"] as JsonArray)?.OfType<JsonObject>().Take(5).ToArray() ?? [];
        if (items.Length == 0) recent.Children.Add(Ui.Body2("暂停看字幕、翻译选区或识别框选文字后，学习记录会出现在这里。"));
        foreach (var item in items)
        {
            if (item["context"] is not JsonObject context) continue;
            var sentence = context["sentence"]?.ToString() ?? "";
            var title = context["title"]?.ToString() ?? context["url"]?.ToString() ?? "";
            if (context["source"]?["kind"]?.ToString() == "desktop") title = $"桌面 · {context["source"]?["desktop"]?["process"]}" + (title.Length > 0 ? " · " + title : "");
            var button = new Button { HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left, Padding = new Thickness(14, 10, 14, 10), Content = Ui.Stack(2, Ui.Text(sentence, 14, null, null, false), Ui.Caption(title)) };
            button.Click += async (_, _) => await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_CONTINUE_SOURCE", ["source"] = context.DeepClone() });
            ToolTipService.SetToolTip(button, "回到这句话继续学习"); recent.Children.Add(button);
        }
    }

    private async Task RefreshStatus()
    {
        status.Children.Clear();
        var online = App.Settings.Flag("flowword.onlineTranslation.v1");
        var provider = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_PROVIDER_PUBLIC" });
        var mode = provider["mode"]?.ToString() ?? "off"; var configured = provider["configured"]?.GetValue<bool>() == true;
        if (!online)
        {
            var bar = new InfoBar { IsOpen = true, IsClosable = false, Severity = InfoBarSeverity.Informational, Title = "联网翻译未开启", Message = "现在可以离线查词、本机识别屏幕文字和复习。开启后才能翻译整句、标出重点表达。" };
            bar.ActionButton = Ui.Button("开启联网翻译", null, async () => { await App.Settings.Set("flowword.onlineTranslation.v1", true); App.Engine.Broadcast(new JsonObject { ["storage"] = new JsonObject { ["flowword.onlineTranslation.v1"] = true } }, App.Settings); await RefreshStatus(); });
            status.Children.Add(bar);
        }
        else if (mode == "off" || !configured)
        {
            var bar = new InfoBar { IsOpen = true, IsClosable = false, Severity = InfoBarSeverity.Warning, Title = "还没有配置翻译模型", Message = "联网翻译已开启，但没有可用的翻译服务。可以填 DeepSeek / OpenAI 的 API Key，或先用免费的 MyMemory 参考机译。" };
            bar.ActionButton = Ui.Button("去配置", null, () => App.Shell?.Open("settings", "model"));
            status.Children.Add(bar);
        }
        else status.Children.Add(new InfoBar { IsOpen = true, IsClosable = false, Severity = InfoBarSeverity.Success, Title = "翻译服务已就绪", Message = mode switch { "cloud" => "云端模型 " + provider["model"], "codex-cli" => "本机 Codex CLI", _ => "MyMemory 参考机译（不含重点表达）" } });
    }
}
