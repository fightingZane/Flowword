using System.Text.Json.Nodes;
using FlowWord.Core;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace FlowWord.UI.Pages;

// LanguageSettings 「设置 → 语言」：按语系分组勾选学习语言范围，每门语言标出本机的离线词典、文字识别和朗读支持；
// 再选主学语言（单词本默认筛选）、识别语言方式和译文语言。全部写入 flowword.language.v1，学习引擎读同一份
internal sealed class LanguageSettings
{
    private readonly Dictionary<string, CheckBox> boxes = new();
    private readonly Dictionary<string, Border> badges = new();
    private readonly ComboBox primary = new() { MinWidth = 160 };
    private readonly TextBlock scopeSummary = Ui.Caption("");
    private readonly InfoBar note = new()
    {
        IsOpen = true,
        IsClosable = false,
        Severity = InfoBarSeverity.Informational,
        Title = "英语以外的语言",
        Message = "翻译、重点表达和句子结构要开启联网翻译，用云端模型或本机 Codex CLI（MyMemory 只给整句译文）。离线词典只有英语：其他语言悬浮查词先显示单词本里的释义，没收藏过的词点「查词」联网查。截图识别和朗读要 Windows 装好对应语言包。",
    };
    private bool syncing;

    public List<UIElement> Rows { get; } = new();

    public LanguageSettings()
    {
        var scope = Ui.Stack(2);
        foreach (var group in LearningLanguages.Groups)
        {
            var heading = Ui.Text(group, 13, FontWeights.SemiBold, Ui.Secondary);
            heading.Margin = new Thickness(0, scope.Children.Count == 0 ? 2 : 12, 0, 2);
            scope.Children.Add(heading);
            foreach (var language in LearningLanguages.All.Where(item => item.Group == group)) scope.Children.Add(LanguageRow(language));
        }
        var title = new Grid { ColumnSpacing = 12 };
        title.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        title.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        title.Children.Add(Ui.Strong("学习语言范围", 16));
        scopeSummary.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(scopeSummary, 1); title.Children.Add(scopeSummary);
        var install = Ui.Link("在 Windows 设置里安装语言包（文字识别、朗读）→", () => _ = Windows.System.Launcher.LaunchUriAsync(new Uri("ms-settings:regionlanguage")));
        install.Margin = new Thickness(-4, 6, 0, 0);
        var card = Ui.Card(Ui.Stack(6, title, Ui.Caption("勾选你在学的语言。范围外的文字不弹划词工具条、不查词；同一门语言的收藏在单词本里放在一起。"), scope, install), 16);
        Rows.Add(card);

        Ui.AutomationName(primary, "主学语言");
        primary.SelectionChanged += async (_, _) =>
        {
            if (syncing || (primary.SelectedItem as ComboBoxItem)?.Tag is not string code || code == LearningLanguages.Primary) return;
            await LearningLanguages.Update(value => value["primary"] = code);
        };
        Rows.Add(Ui.SettingRow("", "主学语言", "单词本默认只显示这门语言；单个词分不清是哪门语言时也按它处理", primary));

        var detect = FeatureOptions.BoundCombo(LearningLanguages.Key, () => LearningLanguages.Detect, value => LearningLanguages.Update(item => item["detect"] = value), "识别语言方式", 220, LearningLanguages.DetectModes);
        Rows.Add(Ui.SettingRow("", "识别语言", "自动识别时按文字判断是哪门语言，只在已勾选的范围里选；分不清时按主学语言", detect));

        var target = FeatureOptions.BoundCombo(LearningLanguages.Key, () => LearningLanguages.Target, value => LearningLanguages.Update(item => item["target"] = value), "译文语言", 160, LearningLanguages.Targets);
        Rows.Add(Ui.SettingRow("", "译文语言", "译文、释义和重点表达说明用的语言", target));

        note.ActionButton = Ui.Button("翻译服务设置", null, () => App.Shell?.Open("settings", "model"));
        Rows.Add(note);

        FeatureOptions.BindSetting(card, LearningLanguages.Key, Sync);
    }

    // LanguageRow 一门语言：复选框（中文名 + 本名）、主学标记，右侧是本机能力标签
    private UIElement LanguageRow(LearningLanguages.Language language)
    {
        var box = new CheckBox { Content = Ui.Row(8, Ui.Text(language.Name, 14, wrap: false), Ui.Text(language.Native, 13, null, Ui.Secondary, wrap: false)), MinWidth = 0, VerticalAlignment = VerticalAlignment.Center };
        Ui.AutomationName(box, "语言范围 " + language.Name);
        box.Checked += (_, _) => _ = Toggle(language.Code, true);
        box.Unchecked += (_, _) => _ = Toggle(language.Code, false);
        boxes[language.Code] = box;

        var badge = new Border
        {
            Child = Ui.Text("主学", 12, FontWeights.SemiBold, Ui.Res("TextOnAccentFillColorPrimaryBrush"), wrap: false),
            Background = Ui.Res("AccentFillColorDefaultBrush"),
            Padding = new Thickness(8, 1, 8, 2),
            CornerRadius = new CornerRadius(10),
            VerticalAlignment = VerticalAlignment.Center,
            Visibility = Visibility.Collapsed,
        };
        badges[language.Code] = badge;

        var dictionary = LearningLanguages.HasDictionary(language.Code);
        var ocr = LearningLanguages.HasOcr(language.Code);
        var voice = LearningLanguages.HasVoice(language.Code);
        var chips = Ui.Row(6,
            Chip("", dictionary ? "离线词典" : "查词需联网", dictionary),
            Chip("", ocr ? "文字识别" : "文字识别未安装", ocr),
            Chip("", voice ? "朗读" : "朗读未安装", voice));
        chips.VerticalAlignment = VerticalAlignment.Center;

        var grid = new Grid { ColumnSpacing = 10, MinHeight = 40 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.Children.Add(box);
        Grid.SetColumn(badge, 1); grid.Children.Add(badge);
        Grid.SetColumn(chips, 3); grid.Children.Add(chips);
        return new Border { Child = grid, Padding = new Thickness(12, 2, 12, 2), CornerRadius = new CornerRadius(6), Background = Ui.Subtle };
    }

    // Chip 能力标签：有就用次要文字色加浅底，没有就只描边、用更淡的文字
    private static Border Chip(string glyph, string text, bool on)
    {
        var brush = on ? Ui.Secondary : Ui.Tertiary;
        return new Border
        {
            Child = Ui.Row(5, Ui.Icon(glyph, 12, brush), Ui.Text(text, 12, null, brush, wrap: false)),
            Padding = new Thickness(8, 2, 8, 3),
            CornerRadius = new CornerRadius(10),
            Background = on ? Ui.Res("ControlFillColorSecondaryBrush") : null,
            BorderBrush = Ui.CardStroke,
            BorderThickness = new Thickness(on ? 0 : 1),
        };
    }

    private async Task Toggle(string code, bool on)
    {
        if (syncing) return;
        var enabled = LearningLanguages.Enabled.ToList();
        if (on && !enabled.Contains(code)) enabled.Add(code);
        if (!on)
        {
            if (enabled.Count == 1 && enabled[0] == code) { App.Shell?.Notice("至少保留一门学习语言", true); Sync(); return; }
            enabled.Remove(code);
        }
        await LearningLanguages.Update(value => value["enabled"] = new JsonArray(enabled.Select(item => (JsonNode)JsonValue.Create(item)!).ToArray()));
    }

    // Sync 按当前设置刷新勾选、主学标记、主学语言下拉和提示
    private void Sync()
    {
        syncing = true;
        try
        {
            var enabled = LearningLanguages.Enabled;
            var main = LearningLanguages.Primary;
            foreach (var (code, box) in boxes) box.IsChecked = enabled.Contains(code);
            foreach (var (code, badge) in badges) badge.Visibility = code == main ? Visibility.Visible : Visibility.Collapsed;
            primary.Items.Clear();
            foreach (var code in enabled) primary.Items.Add(new ComboBoxItem { Content = LearningLanguages.Find(code).Name, Tag = code });
            primary.SelectedItem = primary.Items.OfType<ComboBoxItem>().FirstOrDefault(item => item.Tag?.ToString() == main);
            primary.IsEnabled = enabled.Count > 1;
            scopeSummary.Text = $"已选 {enabled.Count} 门：{string.Join("、", enabled.Select(code => LearningLanguages.Find(code).Name))}";
            note.Visibility = enabled.Any(code => code != "en") ? Visibility.Visible : Visibility.Collapsed;
        }
        finally { syncing = false; }
    }
}
