using System.Text.Json.Nodes;
using FlowWord.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Navigation;

namespace FlowWord.UI.Pages;

// VideoPage 「视频字幕」功能页：悬浮球、四档字幕来源运行状态与修复动作、听写模式、最近捕获的字幕句
// 常用开关通过 FeatureOptions 与「设置 → 功能选项」双向同步
internal sealed class VideoPage : AppPage
{
    private readonly StackPanel root = Ui.Stack(18);
    private readonly StackPanel statusCard = Ui.Stack(8);
    private readonly StackPanel recent = Ui.Stack(6);
    private readonly Button liveToggle;
    private int recentVersion;
    private Action? bridgeHandler;
    private Action<JsonObject>? settingsHandler;
    private Action<JsonObject>? engineHandler;

    public VideoPage()
    {
        NavigationCacheMode = NavigationCacheMode.Enabled;

        root.Children.Add(Ui.Stack(4,
            Ui.Title("视频字幕"),
            Ui.Body2("点悬浮球或按快捷键：视频在播时暂停并看懂这一句，视频已暂停时直接继续播放。优先顺序：浏览器扩展 → 本地字幕文件 → 实时辅助字幕 → 画面识别兜底。")));

        liveToggle = Ui.Button("开启听写模式", "\uE90A", async () => { await LiveCaptionMode.Toggle(); RefreshStatus(); }, accent: true);
        var actions = new WrapPanel { LineSpacing = 8 };
        foreach (var el in new FrameworkElement[]
        {
            liveToggle,
            Ui.Button("框选字幕位置", "\uE8B3", () => _ = App.Subtitles.PickRegionFromMenu()),
            FeatureOptions.ShortcutLink("toggle-playback", "暂停 / 继续"),
            FeatureOptions.ShortcutLink("repeat-sentence", "重听本句"),
        })
        {
            el.Margin = new Thickness(0, 0, 8, 0);
            actions.Children.Add(el);
        }
        root.Children.Add(actions);

        root.Children.Add(Ui.Card(Ui.Stack(10, Ui.Strong("四档字幕来源状态", 15), statusCard), 16));

        var switches = Ui.Stack(8);
        foreach (var row in FeatureOptions.VideoRows(full: false)) switches.Children.Add(row);
        root.Children.Add(Ui.Stack(8, Ui.Subtitle("常用选项"), switches));

        root.Children.Add(Ui.Stack(8, Ui.Subtitle("最近捕获的字幕句"), recent));

        var more = Ui.Link("全部选项 →", () => App.Shell?.Open("settings", "features:video"));
        Ui.AutomationName(more, "视频字幕全部选项");
        root.Children.Add(more);

        Content = Ui.PageScroll(root);

        bridgeHandler = () => DispatcherQueue?.TryEnqueue(RefreshStatus);
        settingsHandler = patch => { if (patch.ContainsKey("native.subtitle") || patch.ContainsKey("native.subtitleRegions")) DispatcherQueue?.TryEnqueue(RefreshStatus); };
        engineHandler = value => { if (value["message"]?["type"]?.ToString() == "FLOWWORD_DESKTOP_HISTORY_CHANGED") DispatcherQueue?.TryEnqueue(() => _ = RefreshRecent()); };

        Loaded += (_, _) =>
        {
            BrowserBridge.StatusChanged += bridgeHandler;
            App.Settings.Changed += settingsHandler;
            App.Engine.Event += engineHandler;
            RefreshStatus();
            _ = RefreshRecent();
        };
        Unloaded += (_, _) =>
        {
            BrowserBridge.StatusChanged -= bridgeHandler;
            App.Settings.Changed -= settingsHandler;
            App.Engine.Event -= engineHandler;
        };
    }

    public override void Shown(object? parameter)
    {
        RefreshStatus();
        _ = RefreshRecent();
    }

    private void RefreshStatus()
    {
        statusCard.Children.Clear();
        liveToggle.Content = Ui.Row(8, Ui.Icon("\uE90A", 16), new TextBlock { Text = LiveCaptionMode.ManualActive ? "停止听写模式" : "开启听写模式", VerticalAlignment = VerticalAlignment.Center });

        // 1. 浏览器扩展
        string extState;
        FrameworkElement extAction;
        if (BrowserBridge.HasConnectedClient)
        {
            extState = $"已连接 {BrowserBridge.ConnectedSummary} 里的 FloWord 扩展（整句与重读精确同步）";
            extAction = Ui.Caption("已就绪");
        }
        else if (!BrowserBridge.Enabled)
        {
            extState = "已关闭（浏览器视频将跳过扩展直接走本地字幕或画面识别）";
            extAction = Ui.Caption("已关闭");
        }
        else if (BrowserBridge.DiscoveredIds.Count == 0 && !BrowserBridge.IsRegistered)
        {
            extState = "还没在 Edge / Chrome 里找到 FloWord 扩展，安装后会自动连接";
            extAction = ExtensionSync.Available
                ? Ui.Button("安装浏览器扩展", "\uE774", () => _ = Onboarding.PrepareExtension())
                : Ui.Button("重新检测", "\uE72C", async () => { await Task.Run(BrowserBridge.RefreshRegistration); RefreshStatus(); });
        }
        else
        {
            extState = "已发现扩展并自动登记；打开浏览器中的视频页面后会自动连上";
            extAction = Ui.Button("重新检测", "\uE72C", async () => { await Task.Run(BrowserBridge.RefreshRegistration); RefreshStatus(); });
        }
        statusCard.Children.Add(StatusRow("\uE774", "1. 浏览器扩展", extState, extAction));

        // 2. 本地字幕文件
        var localOn = SubtitleFiles.Enabled;
        statusCard.Children.Add(StatusRow("\uE8E5", "2. 本地字幕文件",
            localOn ? "已开启 · 自动读取同目录 .srt / .vtt / .ass 与 MKV / MP4 内嵌轨道" : "已关闭",
            Ui.Caption(localOn ? "已开启" : "已关闭")));

        // 3. Windows 实时辅助字幕
        var win11 = OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22621);
        var liveState = !win11
            ? "需要 Windows 11 22H2 或更新版本"
            : LiveCaptionMode.ManualActive
                ? "听写模式运行中（底部字幕条已显示）"
                : LiveCaptionMode.Active
                    ? "后台自动听写运行中"
                    : "未开启 · 无字幕视频、网课、播客可点「开启听写模式」";
        FrameworkElement liveAction = !win11
            ? Ui.Caption("不支持")
            : Ui.Row(6,
                Ui.Button(LiveCaptionMode.ManualActive ? "停止" : "开启", null, async () => { await LiveCaptionMode.Toggle(); RefreshStatus(); }),
                Ui.Button("语音设置", null, () => _ = Windows.System.Launcher.LaunchUriAsync(new Uri("ms-settings:speech"))));
        statusCard.Children.Add(StatusRow("\uE90A", "3. 实时辅助字幕", liveState, liveAction));

        // 4. 画面识别兜底
        var regions = SubtitleController.RegionCount;
        var ocrState = regions > 0 ? $"已为 {regions} 个程序保存字幕位置" : "自动识别字幕区域（认不准时可框选一次按程序记住）";
        var ocrAction = regions > 0
            ? Ui.Row(6, Ui.Button("框选位置", null, () => _ = App.Subtitles.PickRegionFromMenu()), Ui.Button("恢复自动", null, async () => { await SubtitleController.ClearRegions(); RefreshStatus(); App.Shell?.Notice("已清除保存的字幕位置", false); }))
            : (FrameworkElement)Ui.Button("框选位置", null, () => _ = App.Subtitles.PickRegionFromMenu());
        statusCard.Children.Add(StatusRow("\uE8B3", "4. 画面识别兜底", ocrState, ocrAction));
    }

    private static Grid StatusRow(string glyph, string title, string detail, FrameworkElement right)
    {
        var grid = new Grid { ColumnSpacing = 12, Padding = new Thickness(8, 6, 8, 6) };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var icon = Ui.Icon(glyph, 16, Ui.Accent); icon.VerticalAlignment = VerticalAlignment.Center; grid.Children.Add(icon);
        var text = Ui.Stack(2, Ui.Strong(title, 13), Ui.Caption(detail)); Grid.SetColumn(text, 1); grid.Children.Add(text);
        right.VerticalAlignment = VerticalAlignment.Center; Grid.SetColumn(right, 2); grid.Children.Add(right);
        return grid;
    }

    private async Task RefreshRecent()
    {
        var version = ++recentVersion;
        try
        {
            var history = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_HISTORY_LIST" });
            if (version != recentVersion || history["ok"]?.GetValue<bool>() != true) return;
            recent.Children.Clear();
            var items = (history["items"] as JsonArray)?.OfType<JsonObject>()
                .Where(item =>
                {
                    var kind = item["context"]?["source"]?["kind"]?.ToString();
                    var entry = item["context"]?["source"]?["desktop"]?["entry"]?.ToString();
                    return kind == "video" || entry == "subtitle";
                })
                .Take(6).ToArray() ?? [];
            if (items.Length == 0)
            {
                recent.Children.Add(Ui.Body2("还没有视频字幕记录。在任何播放器或浏览器里点一下悬浮球暂停看译文，句子会出现在这里。"));
                return;
            }
            foreach (var item in items)
            {
                if (item["context"] is not JsonObject context) continue;
                var sentence = context["sentence"]?.ToString() ?? "";
                var title = context["title"]?.ToString() ?? context["url"]?.ToString() ?? "";
                if (context["source"]?["kind"]?.ToString() == "desktop") title = $"桌面 · {context["source"]?["desktop"]?["process"]}" + (title.Length > 0 ? " · " + title : "");
                var button = new Button
                {
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left,
                    Padding = new Thickness(14, 10, 14, 10),
                    Content = Ui.Stack(2, Ui.Text(sentence, 14, null, null, false), Ui.Caption(title)),
                };
                button.Click += async (_, _) => await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_CONTINUE_SOURCE", ["source"] = context.DeepClone() });
                recent.Children.Add(button);
            }
        }
        catch { }
    }
}
