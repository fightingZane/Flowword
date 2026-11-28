using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace FlowWord.UI.Pages;

// HelpPage 使用帮助：用四个场景讲清楚怎么用，并列出全部快捷键；首次启动时的引导也引用这里的内容
internal sealed class HelpPage : AppPage
{
    public HelpPage()
    {
        var root = Ui.Stack(18, Ui.Title("1 分钟上手"), Ui.Body2("FloWord 常驻在后台：屏幕边上的蓝色悬浮球、托盘图标和快捷键都能随时叫出它，在任何程序里都能用。"));
        var capture = Ui.Body2("");
        void CaptureText() => capture.Text = "按 " + string.Join(" + ", Core.Hotkeys.Display(App.Hotkeys.Shortcut("capture"))) + "，或在悬浮球右键菜单选「框选翻译」。拖动框住英文，松手后截图会飞进一张结果卡：上面是截图，下面是原文、译文和值得记住的表达。卡片大小按内容自动适配，也可以拖边或右下角改大小；点钉住可以一直留在屏幕上。";
        CaptureText(); App.Hotkeys.Changed += () => DispatcherQueue.TryEnqueue(CaptureText);
        root.Children.Add(Step("1", "看视频：点悬浮球暂停并翻译这一句", Ui.Body2("在任何播放器或网页（Edge、Chrome、B 站、YouTube、本地播放器）看带英文字幕的视频时，左键点一下悬浮球：视频暂停，弹出这一句字幕的原文、译文和重点表达；再点一次悬浮球或「继续观看」接着播放。认不准字幕位置时，在字幕卡或悬浮球菜单里「框选字幕位置」框一次，这个程序以后都按这个位置识别。"), ""));
        root.Children.Add(Step("2", "划词翻译、悬浮查词", Ui.Body2("在任何程序里选中英文（拖选或双击），松手处出现「翻译」按钮，点一下展开划词卡。鼠标在英文单词上停一下，旁边显示音标和释义，可直接加入单词本。两项都能在悬浮球右键菜单里一键开关。"), ""));
        root.Children.Add(Step("3", "框选屏幕上的任何英文", capture, ""));
        root.Children.Add(Step("4", "查词、收藏与复习", Ui.Body2("顶部搜索框或「查词与翻译」页可以查单词、翻译整句。任何结果里点「加入」就进单词本；「复习」页每轮最多 10 个，空格看答案，按 1 / 2 / 3 评分，系统按记忆曲线安排下次时间。"), ""));
        root.Children.Add(Ui.Subtitle("翻译服务"));
        root.Children.Add(Ui.Body2("联网翻译默认关闭，关闭时查词、识别、单词本和复习都能用。要翻译整句和标出重点表达，到「设置 → 翻译服务」开启联网翻译并填一个模型（DeepSeek、OpenAI 等），或用免费的 MyMemory 参考机译。"));
        root.Children.Add(Ui.Button("去配置翻译服务", "", () => App.Shell?.Open("settings", "model"), accent: true));
        root.Children.Add(Ui.Subtitle("快捷键"));
        foreach (var (action, label) in new[] { ("capture", "框选屏幕翻译"), ("toggle-playback", "暂停 / 继续正在播放的视频"), ("repeat-sentence", "往回几秒重听这一句"), ("translate-clipboard", "翻译剪贴板"), ("silent-ocr", "静默识别并复制") })
            root.Children.Add(Ui.SettingRow("", label, "全局有效，可在设置里改", Ui.HotkeyBadge(action)));
        root.Children.Add(Ui.Subtitle("小技巧"));
        root.Children.Add(Ui.Body2("· 悬浮球可以拖到任何位置，松手会吸到屏幕边；右键菜单里可以锁定位置、开关划词与悬浮查词。\n· 点悬浮球不会抢走播放器的焦点，全屏看视频时也能用。\n· 关闭主窗口只是收到托盘，从托盘图标右键「退出」才会完全关闭。\n· 截图、视频画面、PDF 都只在本机识别，只有识别出的文字会在联网翻译开启后发给你配置的翻译服务。"));
        Content = Ui.PageScroll(root, 820);
        Loaded += (_, _) => Motion.Enter(root.Children.Cast<UIElement>(), 14, 30);
    }

    private static Grid Step(string number, string title, TextBlock text, string glyph)
    {
        var badge = new Border { Width = 36, Height = 36, CornerRadius = new CornerRadius(18), Background = Ui.Res("AccentFillColorDefaultBrush"), Child = Ui.Text(number, 16, Microsoft.UI.Text.FontWeights.SemiBold, Ui.Res("TextOnAccentFillColorPrimaryBrush")) };
        ((TextBlock)badge.Child).HorizontalAlignment = HorizontalAlignment.Center; ((TextBlock)badge.Child).VerticalAlignment = VerticalAlignment.Center;
        var grid = new Grid { ColumnSpacing = 14 }; grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); grid.ColumnDefinitions.Add(new ColumnDefinition());
        grid.Children.Add(badge);
        var body = Ui.Stack(4, Ui.Row(8, Ui.Icon(glyph, 18, Ui.Accent), Ui.Strong(title, 16)), text); Grid.SetColumn(body, 1); grid.Children.Add(body);
        return Ui.LiftCard(grid, 18);
    }
}

// Onboarding 首次启动的三步引导对话框，看完或跳过后不再自动出现，可从「使用帮助」重看
internal static class Onboarding
{
    public static async Task Show(XamlRoot root)
    {
        var steps = new[]
        {
            ("", "看视频时点一下悬浮球", "在任何播放器或网页看带英文字幕的视频，左键点屏幕边上的蓝色悬浮球：视频暂停，这一句字幕的译文和重点表达马上出现；再点一次继续播放。"),
            ("", "选中英文就能翻译", "在任何程序里选中英文，松手处出现「翻译」按钮；鼠标停在英文单词上会显示释义。悬浮球右键菜单可以开关。"),
            ("", "框选屏幕上的英文", "按 " + string.Join(" + ", Core.Hotkeys.Display(App.Hotkeys.Shortcut("capture"))) + " 或用悬浮球菜单，拖动框住英文，松手就出译文卡。"),
        };
        var index = 0;
        var title = Ui.Subtitle(""); var text = Ui.Body2(""); var icon = Ui.Icon("", 40, Ui.Accent); var dots = Ui.Caption("");
        void Render() { title.Text = steps[index].Item2; text.Text = steps[index].Item3; icon.Glyph = steps[index].Item1; dots.Text = $"{index + 1} / {steps.Length}"; }
        Render();
        var install = Ui.Button("安装浏览器扩展", "\uE774", () => _ = PrepareExtension());
        install.Visibility = Core.ExtensionSync.Available && Core.BrowserBridge.DiscoveredIds.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        var dialog = new ContentDialog { XamlRoot = root, Title = "欢迎使用 FloWord", Content = Ui.Stack(12, icon, title, text, dots, install), PrimaryButtonText = "下一步", CloseButtonText = "跳过", DefaultButton = ContentDialogButton.Primary, RequestedTheme = Theme.Requested };
        dialog.PrimaryButtonClick += (_, args) => { if (index < steps.Length - 1) { args.Cancel = true; index++; Render(); if (index == steps.Length - 1) dialog.PrimaryButtonText = "开始使用"; } };
        await dialog.ShowAsync();
        await App.Settings.Set("native.onboarded", true);
    }

    // PrepareExtension 将包复制到固定路径，帮助用户通过 Chrome 自带管理页完成首次加载
    internal static async Task PrepareExtension()
    {
        try
        {
            if (!Core.ExtensionSync.Available) { App.Shell?.Notice("当前构建未包含浏览器扩展。", true); return; }
            await Task.Run(Core.ExtensionSync.Prepare);
            Core.ClipboardGrab.WriteText(Core.ExtensionSync.ManagedPath);
            var chrome = new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.LocalApplicationData }
                .Select(folder => Path.Combine(Environment.GetFolderPath(folder), "Google", "Chrome", "Application", "chrome.exe")).FirstOrDefault(File.Exists);
            if (chrome is not null)
            {
                var start = new System.Diagnostics.ProcessStartInfo(chrome) { UseShellExecute = true };
                start.ArgumentList.Add("chrome://extensions/");
                System.Diagnostics.Process.Start(start);
            }
            App.Shell?.Notice("路径已复制。打开 chrome://extensions，启用开发者模式 → 加载未打包的扩展程序 → 粘贴路径。", false);
        }
        catch (Exception error) { App.Shell?.Notice("准备扩展失败：" + error.Message, true); }
    }
}
