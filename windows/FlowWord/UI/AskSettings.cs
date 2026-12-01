using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace FlowWord.UI;

// AskSettings 「设置 → 功能选项 → AI 讲解」：常用问题编辑（开关、名称、问法、排序、增删、恢复默认）、回答长度与两个行为开关；
// 与讲解卡里的「存为选项」读写同一份 native.explain，外部改动时自动刷新（正在输入时不打断）
internal static class AskSettings
{
    public static List<UIElement> Rows()
    {
        var length = FeatureOptions.BoundCombo(AskPresets.Key, () => AskPresets.Length, value => AskPresets.Set("length", value), "回答长度", 190, AskPresets.Lengths);
        var direct = FeatureOptions.BoundToggle(AskPresets.Key, () => AskPresets.Direct, on => AskPresets.Set("direct", on), "点讲解后直接问第一个问题");
        var hint = FeatureOptions.BoundToggle(AskPresets.Key, () => AskPresets.UnknownHint, on => AskPresets.Set("unknownHint", on), "词典没收录的术语也提示问 AI");
        return
        [
            PresetEditor(),
            Ui.SettingRow("", "回答长度", "越长越详细，也更慢、更费额度；只影响之后的提问", length),
            Ui.SettingRow("", "点「讲解」后直接问第一个问题", "关闭时先显示常用问题让你挑（默认）；打开后少点一次", direct),
            Ui.SettingRow("", "词典没收录的术语也提示", "鼠标停在 RLHF、PyTorch、Kubernetes 这类词典里没有的词上时，显示「问 AI」小卡", hint),
        ];
    }

    // PageRow 「屏幕取词」功能页上的入口行
    public static UIElement PageRow()
    {
        var open = Ui.Button("常用问题与选项", null, () => App.Shell?.Open("settings", "explain"));
        return Ui.SettingRow("", "AI 讲解", "划选短词组点「✦ 讲解」，或停在词典没收录的术语上「问 AI」；需要云端模型或本机 CLI", open);
    }

    // PresetEditor 常用问题列表：每行是开关、名称（≤6 字）、问法（≤300 字）、上移、下移、删除
    private static Border PresetEditor()
    {
        var list = Ui.Stack(6);
        var rows = new List<(string Id, CheckBox On, TextBox Label, TextBox Prompt)>();
        var saving = false;
        var add = Ui.Button("添加问题", "", null);
        var reset = Ui.Button("恢复默认", "", null);
        var confirm = Ui.Button("恢复成默认 5 个", null, null, accent: true);
        var resetFlyout = new Flyout { Content = Ui.Stack(10, Ui.Text("会删掉你改过和新加的问题，恢复成默认的 5 个。", 14), confirm) };
        reset.Flyout = resetFlyout;

        void Build(IReadOnlyList<AskPresets.Preset> presets)
        {
            list.Children.Clear(); rows.Clear();
            for (var i = 0; i < presets.Count; i++)
            {
                var preset = presets[i]; var index = i;
                var on = new CheckBox { IsChecked = preset.On, MinWidth = 0, Padding = new Thickness(0), VerticalAlignment = VerticalAlignment.Center };
                Ui.AutomationName(on, $"启用问题：{preset.Label}");
                ToolTipService.SetToolTip(on, "关掉后卡片里不显示这个问题");
                var label = new TextBox { Text = preset.Label, MaxLength = AskPresets.MaxLabel, Width = 104, PlaceholderText = "名称" };
                Ui.AutomationName(label, $"问题名称 {index + 1}");
                var prompt = new TextBox { Text = preset.Prompt, MaxLength = AskPresets.MaxPrompt, TextWrapping = TextWrapping.Wrap, PlaceholderText = "实际问 AI 的话，可用 {词} 和 {原句}" };
                Ui.AutomationName(prompt, $"问题问法 {index + 1}");
                on.Click += (_, _) => _ = Commit();
                label.LostFocus += (_, _) => _ = Commit();
                prompt.LostFocus += (_, _) => _ = Commit();
                var up = Ui.IconButton("", "上移", () => _ = Move(index, -1), 12);
                var down = Ui.IconButton("", "下移", () => _ = Move(index, 1), 12);
                var remove = Ui.IconButton("", "删除这个问题", () => _ = Remove(index), 12);
                up.IsEnabled = index > 0; down.IsEnabled = index < presets.Count - 1; remove.IsEnabled = presets.Count > 1;
                var grid = new Grid { ColumnSpacing = 8 };
                foreach (var width in new[] { GridLength.Auto, GridLength.Auto, new GridLength(1, GridUnitType.Star), GridLength.Auto, GridLength.Auto, GridLength.Auto })
                    grid.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
                var column = 0;
                foreach (var element in new FrameworkElement[] { on, label, prompt, up, down, remove }) { element.VerticalAlignment = VerticalAlignment.Top; Grid.SetColumn(element, column++); grid.Children.Add(element); }
                on.Margin = new Thickness(0, 6, 0, 0);
                list.Children.Add(grid);
                rows.Add((preset.Id, on, label, prompt));
            }
            add.IsEnabled = presets.Count < AskPresets.MaxPresets;
        }

        List<AskPresets.Preset> Collect() => rows.Select(row =>
        {
            var prompt = AskPresets.Clip(row.Prompt.Text, AskPresets.MaxPrompt);
            var label = AskPresets.Clip(row.Label.Text, AskPresets.MaxLabel);
            if (prompt.Length == 0) prompt = $"关于「{{词}}」：{(label.Length > 0 ? label : "讲讲它")}";
            if (label.Length == 0) label = AskPresets.Clip(prompt.Replace("{词}", "").Replace("「」", ""), AskPresets.MaxLabel);
            return new AskPresets.Preset(row.Id, label, prompt, row.On.IsChecked == true);
        }).ToList();

        async Task Commit(List<AskPresets.Preset>? presets = null, bool rebuild = false)
        {
            presets ??= Collect();
            saving = true;
            try { await AskPresets.SavePresets(presets); }
            finally { saving = false; }
            if (rebuild) Build(presets);
        }

        Task Move(int index, int delta)
        {
            var presets = Collect(); var target = index + delta;
            if (target < 0 || target >= presets.Count) return Task.CompletedTask;
            (presets[index], presets[target]) = (presets[target], presets[index]);
            return Commit(presets, true);
        }

        Task Remove(int index)
        {
            var presets = Collect();
            if (presets.Count <= 1) return Task.CompletedTask;
            presets.RemoveAt(index);
            return Commit(presets, true);
        }

        add.Click += async (_, _) =>
        {
            var presets = Collect();
            if (presets.Count >= AskPresets.MaxPresets) return;
            presets.Add(new AskPresets.Preset(AskPresets.NewId(), "新问题", "「{词}」", true));
            await Commit(presets, true);
            var last = rows[^1].Prompt; last.Focus(FocusState.Programmatic); last.SelectionStart = last.Text.Length;
        };
        confirm.Click += async (_, _) =>
        {
            resetFlyout.Hide();
            saving = true;
            try { await AskPresets.Reset(); }
            finally { saving = false; }
            Build(AskPresets.All);
        };

        Build(AskPresets.All);
        Action<JsonObject> changed = patch =>
        {
            if (saving || !patch.ContainsKey(AskPresets.Key)) return;
            list.DispatcherQueue?.TryEnqueue(() =>
            {
                if (rows.Any(row => row.Label.FocusState != FocusState.Unfocused || row.Prompt.FocusState != FocusState.Unfocused)) return;
                Build(AskPresets.All);
            });
        };
        list.Loaded += (_, _) => { App.Settings.Changed -= changed; App.Settings.Changed += changed; Build(AskPresets.All); };
        list.Unloaded += (_, _) => App.Settings.Changed -= changed;

        var head = Ui.Stack(2, Ui.Text("常用问题", 14), Ui.Caption("讲解卡里点一下就问。「名称」显示在按钮上，「问法」是实际发给 AI 的话：{词} 换成要讲解的词，{原句} 换成它所在的那句话。最多 8 个，在卡片里也能把自己输入的问题「存为选项」。"));
        var top = new Grid { ColumnSpacing = 16 };
        top.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        top.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var icon = Ui.Icon("", 18); icon.VerticalAlignment = VerticalAlignment.Top; icon.Margin = new Thickness(0, 2, 0, 0);
        top.Children.Add(icon); Grid.SetColumn(head, 1); top.Children.Add(head);
        var body = Ui.Stack(12, top, list, Ui.Row(8, add, reset));
        return new Border { Child = body, Padding = new Thickness(16, 12, 16, 14), CornerRadius = new CornerRadius(6), Background = Ui.CardFill, BorderBrush = Ui.CardStroke, BorderThickness = new Thickness(1) };
    }
}
