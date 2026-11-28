using System.Text.Json.Nodes;
using FlowWord.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace FlowWord.UI.Pages;

// AnkiSettings 配置牌组和笔记类型，连接测试会读取目标字段供映射
internal sealed class AnkiSettings
{
    private readonly ToggleSwitch enabled = new() { Header = "启用 Anki 集成" };
    private readonly ToggleSwitch sync = new() { Header = "收藏时自动同步" };
    private readonly ComboBox deck = new() { Header = "牌组", MinWidth = 160 };
    private readonly ComboBox model = new() { Header = "笔记类型", MinWidth = 160 };
    private readonly PasswordBox key = new() { Header = "AnkiConnect API Key（仅插件配置了密钥时填写）" };
    private readonly StackPanel mapping = Ui.Stack(6);
    private readonly TextBlock status = Ui.Caption("默认使用 FlowWord 牌组和笔记类型，首次导出时创建。");
    private bool loading;
    private int version;
    public Expander View { get; }

    public AnkiSettings()
    {
        var options = AnkiExport.Options;
        enabled.IsOn = AnkiExport.Enabled;
        sync.IsOn = options["auto"]?.GetValue<bool>() == true;
        key.Password = options["key"]?.ToString() ?? "";
        SetChoices(deck, [], options["deck"]?.ToString() ?? "FlowWord");
        SetChoices(model, [], options["model"]?.ToString() ?? "FlowWord");
        sync.IsEnabled = enabled.IsOn;
        enabled.Toggled += async (_, _) => { sync.IsEnabled = enabled.IsOn; await Save(includeMapping: false); if (!enabled.IsOn) { version++; status.Text = "Anki 集成已关闭。"; } };
        sync.Toggled += async (_, _) => await Save(includeMapping: false);
        deck.SelectionChanged += async (_, _) => { if (!loading) await Save(includeMapping: false); };
        model.SelectionChanged += async (_, _) => { if (!loading) { await Save(includeMapping: false); await LoadFields(); } };
        View = new Expander
        {
            Header = "Anki 导出",
            HorizontalAlignment = HorizontalAlignment.Stretch,
            Content = Ui.Stack(8, enabled, sync, key, Ui.Row(8, deck, model), mapping, Ui.Row(8,
                Ui.Button("检测连接并读取牌组", null, () => _ = Check(), accent: true),
                Ui.Button("保存", null, () => _ = Save(includeMapping: true))), status,
                Ui.Caption("开启后，字幕和框选收藏会在本机保留小图。AnkiConnect 地址固定为 127.0.0.1:8765。"))
        };
    }

    private static void SetChoices(ComboBox box, IEnumerable<string> values, string selected)
    {
        box.Items.Clear();
        foreach (var item in new[] { "FlowWord", selected }.Concat(values).Distinct(StringComparer.Ordinal)) box.Items.Add(item);
        box.SelectedItem = selected;
    }

    private async Task Check()
    {
        if (!enabled.IsOn) { status.Text = "请先开启 Anki 集成。"; return; }
        status.Text = "正在连接本机 Anki…";
        try
        {
            await Save(false);
            var protocol = await AnkiExport.Request("version");
            var decks = await AnkiExport.Request("deckNames") as JsonArray;
            var models = await AnkiExport.Request("modelNames") as JsonArray;
            if (!enabled.IsOn) return;
            loading = true;
            try
            {
                SetChoices(deck, Names(decks), deck.SelectedItem?.ToString() ?? "FlowWord");
                SetChoices(model, Names(models), model.SelectedItem?.ToString() ?? "FlowWord");
            }
            finally { loading = false; }
            status.Text = "已连接 AnkiConnect · 版本 " + protocol;
            await LoadFields();
        }
        catch (Exception error) { status.Text = error.Message; }
    }

    private async Task LoadFields()
    {
        var current = ++version;
        mapping.Children.Clear();
        var selected = model.SelectedItem?.ToString() ?? "FlowWord";
        if (selected == "FlowWord" || !enabled.IsOn) return;
        try
        {
            var fields = await AnkiExport.Request("modelFieldNames", new JsonObject { ["modelName"] = selected }) as JsonArray;
            if (current != version) return;
            var saved = AnkiExport.Options["fields"] as JsonObject;
            mapping.Children.Add(Ui.Caption("映射到已有笔记类型。请映射第一个目标字段，每个目标字段只用一次。"));
            foreach (var field in AnkiExport.FieldNames)
            {
                var box = new ComboBox { Header = field, Tag = field, MinWidth = 190 };
                box.Items.Add("不映射");
                foreach (var name in Names(fields)) box.Items.Add(name);
                var value = saved?[field]?.ToString();
                box.SelectedItem = value is not null && box.Items.Contains(value) ? value : box.Items[0];
                mapping.Children.Add(box);
            }
        }
        catch (Exception error) { if (current == version) status.Text = error.Message; }
    }

    private static IEnumerable<string> Names(JsonArray? values) => values?.Select(item => item?.ToString()).OfType<string>() ?? [];

    private async Task Save(bool includeMapping)
    {
        var options = AnkiExport.Options;
        var previous = options["model"]?.ToString();
        var selected = model.SelectedItem?.ToString() ?? "FlowWord";
        options["enabled"] = enabled.IsOn;
        options["auto"] = sync.IsOn;
        options["deck"] = deck.SelectedItem?.ToString() ?? "FlowWord";
        options["model"] = selected;
        options["key"] = key.Password.Trim();
        if (previous != selected) options.Remove("fields");
        if (includeMapping && mapping.Children.OfType<ComboBox>().Any())
        {
            var fields = new JsonObject();
            var assigned = new HashSet<string>();
            foreach (var box in mapping.Children.OfType<ComboBox>().Where(box => box.SelectedIndex > 0))
            {
                var target = box.SelectedItem.ToString()!;
                if (!assigned.Add(target)) { status.Text = "目标字段「" + target + "」被重复使用。"; return; }
                fields[box.Tag.ToString()!] = target;
            }
            options["fields"] = fields;
        }
        await App.Settings.Set(AnkiExport.ConfigKey, options);
        if (includeMapping) status.Text = "已保存 Anki 设置。";
    }
}
