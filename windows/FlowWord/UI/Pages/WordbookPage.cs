using System.Text.Json;
using System.Text.Json.Nodes;
using FlowWord.Core;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Navigation;
using Windows.Storage.Pickers;

namespace FlowWord.UI.Pages;

// WordbookPage 单词本：左边列表，右边详情。顶部语言筛选条（默认主学语言，「全部语言」时按语言分组，同一语系相邻）、搜索与筛选；
// 可改状态、语言、标签、释义，删除可撤销，支持多选批量操作、导入导出备份
internal sealed class WordbookPage : AppPage
{
    private const int PageSize = 40;
    private readonly WrapPanel languageBar = new() { LineSpacing = 6 };
    private readonly List<(string Code, int Count)> languageCounts = new();
    private readonly MenuFlyoutSubItem batchLanguage = new() { Text = "语言" };
    private readonly MenuFlyoutSeparator batchLanguageSeparator = new();
    private static string language = "";   // 空表示全部语言；静态是为了换主题重建页面后保留
    private static bool languageChosen;     // 本次运行里手动选过就不再跟随主学语言
    private bool languageSupported;  // 学习引擎的单词本是否已带语言字段；没有时所有旧词条都按英语
    private bool guarding;
    private int bookTotal;
    private readonly TextBox search = new() { PlaceholderText = "搜索词句、译文、标签或来源", MinWidth = 220 };
    private readonly ComboBox kind = Combo("类型", ("", "全部类型"), ("word", "单词"), ("phrase", "短语"), ("sentence", "语句"));
    private readonly ComboBox status = Combo("学习状态", ("", "全部状态"), ("new", "新收藏"), ("learning", "学习中"), ("mastered", "已掌握"));
    private readonly ComboBox source = Combo("来源", ("", "全部来源"));
    private readonly ComboBox tag = Combo("标签", ("", "全部标签"));
    private readonly ComboBox sort = Combo("排序", ("recent", "最近加入"), ("alphabet", "按字母"), ("kind", "按类型"));
    private readonly ListView list = new() { SelectionMode = ListViewSelectionMode.Extended };
    private readonly StackPanel detail = Ui.Stack(12);
    private readonly TextBlock summary = Ui.Body2("");
    private readonly TextBlock pageInfo = Ui.Caption("");
    private readonly Button previous, next, batchDelete, batchStatus;
    private readonly Button exportAnki;
    private readonly List<JsonObject> entries = new();
    private int offset, total;
    private CancellationTokenSource? typing;

    public WordbookPage()
    {
        NavigationCacheMode = NavigationCacheMode.Enabled;
        Ui.AutomationName(search, "搜索单词本");
        search.TextChanged += async (_, _) => { typing?.Cancel(); var token = (typing = new CancellationTokenSource()).Token; try { await Task.Delay(250, token); offset = 0; await Load(); } catch (TaskCanceledException) { } };
        foreach (var box in new[] { kind, status, source, tag, sort }) box.SelectionChanged += (_, _) => { offset = 0; _ = Load(); };
        previous = Ui.Button("上一页", "", () => { offset = Math.Max(0, offset - PageSize); _ = Load(); });
        next = Ui.Button("下一页", "", () => { offset += PageSize; _ = Load(); });
        batchDelete = Ui.Button("删除所选", "", () => _ = DeleteSelected());
        batchStatus = Ui.Button("所选设为…", "", () => { });
        var statusMenu = new MenuFlyout();
        foreach (var (value, label) in new[] { ("new", "新收藏"), ("learning", "学习中"), ("mastered", "已掌握") }) { var item = new MenuFlyoutItem { Text = label }; item.Click += (_, _) => _ = Batch(new JsonObject { ["status"] = value }); statusMenu.Items.Add(item); }
        statusMenu.Items.Add(batchLanguageSeparator);
        statusMenu.Items.Add(batchLanguage);
        statusMenu.Opening += (_, _) => FillBatchLanguages();
        batchStatus.Flyout = statusMenu;
        exportAnki = Ui.Button("导出到 Anki / CSV", "\uE74E", () => { });
        var ankiMenu = new MenuFlyout();
        var sendAnkiItem = new MenuFlyoutItem { Text = "导出所选到 Anki" };
        sendAnkiItem.Click += (_, _) => _ = SendAnki();
        var exportCsvItem = new MenuFlyoutItem { Text = "导出所选为 CSV" };
        exportCsvItem.Click += (_, _) => _ = ExportSelectedCsv();
        var ankiSettingsItem = new MenuFlyoutItem { Text = "Anki 连接设置…" };
        ankiSettingsItem.Click += (_, _) => App.Shell?.Open("settings", "features:wordbook");
        ankiMenu.Items.Add(sendAnkiItem);
        ankiMenu.Items.Add(exportCsvItem);
        ankiMenu.Items.Add(new MenuFlyoutSeparator());
        ankiMenu.Items.Add(ankiSettingsItem);
        exportAnki.Flyout = ankiMenu;

        var header = new Grid(); header.ColumnDefinitions.Add(new ColumnDefinition()); header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.Children.Add(Ui.Stack(4, Ui.Title("单词本"), summary));
        var commands = Ui.Row(8, exportAnki, Ui.Button("开始复习", "", () => App.Shell?.Open("review"), accent: true), Ui.Button("导出备份", "", () => _ = Export()), Ui.Button("导入备份", "", () => _ = Import()));
        commands.VerticalAlignment = VerticalAlignment.Center; Grid.SetColumn(commands, 1); header.Children.Add(commands);
        var filters = new WrapPanel { LineSpacing = 8 };
        foreach (var element in new FrameworkElement[] { search, kind, status, source, tag, sort }) { element.Margin = new Thickness(0, 0, 8, 0); filters.Children.Add(element); }
        Ui.AutomationName(languageBar, "语言筛选");
        var toolbar = Ui.Stack(10, languageBar, filters);

        list.ItemTemplate = null;
        list.SelectionChanged += (_, _) => { SkipHeaders(); ShowDetail(); };
        var listHost = new Grid(); listHost.RowDefinitions.Add(new RowDefinition()); listHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        listHost.Children.Add(list);
        var pager = Ui.Row(8, previous, pageInfo, next, batchStatus, batchDelete); pager.Margin = new Thickness(0, 8, 0, 0); pageInfo.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetRow(pager, 1); listHost.Children.Add(pager);

        var split = new Grid { ColumnSpacing = 16 };
        split.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.2, GridUnitType.Star) });
        split.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star), MinWidth = 280 });
        split.Children.Add(Ui.Card(listHost, 8));
        var detailScroll = new ScrollViewer { Content = detail, Padding = new Thickness(4) };
        var detailCard = Ui.Card(detailScroll, 18); Grid.SetColumn(detailCard, 1); split.Children.Add(detailCard);

        var page = new Grid { Margin = new Thickness(36, 24, 36, 24), RowSpacing = 14 };
        page.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); page.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); page.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        page.Children.Add(header); Grid.SetRow(toolbar, 1); page.Children.Add(toolbar); Grid.SetRow(split, 2); page.Children.Add(split);
        Content = page;
        App.Engine.Event += value => { if (value["message"]?["type"]?.ToString() == "FLOWWORD_BOOK_CHANGED") DispatcherQueue.TryEnqueue(() => _ = Refresh(keepSelection: true)); };
        // 语言设置变了（范围、主学语言）就重读；只在页面显示时订阅，离开页面后回来由 Shown 重读
        Action<JsonObject> languageChanged = patch => { if (patch.ContainsKey(LearningLanguages.Key)) DispatcherQueue.TryEnqueue(() => _ = Refresh(keepSelection: true)); };
        Loaded += (_, _) => App.Settings.Changed += languageChanged;
        Unloaded += (_, _) => App.Settings.Changed -= languageChanged;
        ShowDetail();
    }

    private async Task Refresh(bool keepSelection = false) { await LoadSummary(); await Load(keepSelection); }

    // VisibleLanguages 筛选条上出现的语言：语言范围内的，加上单词本里已经有词条的，按固定顺序（同一语系相邻）
    private List<string> VisibleLanguages()
    {
        var codes = LearningLanguages.Enabled.Concat(languageCounts.Where(item => item.Count > 0).Select(item => item.Code)).Distinct();
        return codes.OrderBy(LearningLanguages.Order).ToList();
    }

    private bool MultiLanguage => VisibleLanguages().Count > 1;
    private int CountOf(string code) => languageCounts.FirstOrDefault(item => item.Code == code).Count;

    // BuildLanguageBar 「全部语言」+ 每门语言一个胶囊按钮（带条数），不同语系之间用竖线隔开，末尾是「管理语言」
    private void BuildLanguageBar()
    {
        languageBar.Children.Clear();
        var visible = VisibleLanguages();
        languageBar.Visibility = visible.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        if (visible.Count <= 1) return;
        languageBar.Children.Add(Pill("", "全部语言", bookTotal));
        string? group = null;
        foreach (var code in visible)
        {
            var info = LearningLanguages.Find(code);
            if (group is not null && info.Group != group) languageBar.Children.Add(new Border { Width = 1, Height = 20, Background = Ui.Res("DividerStrokeColorDefaultBrush"), Margin = new Thickness(2, 6, 10, 0), VerticalAlignment = VerticalAlignment.Top });
            group = info.Group;
            languageBar.Children.Add(Pill(code, info.Name, CountOf(code)));
        }
        var manage = Ui.Link("管理语言…", () => App.Shell?.Open("settings", "language"));
        manage.Margin = new Thickness(0, 4, 0, 0);
        languageBar.Children.Add(manage);
    }

    private ToggleButton Pill(string code, string label, int count)
    {
        var pill = new ToggleButton
        {
            Content = Ui.Row(6, new TextBlock { Text = label, VerticalAlignment = VerticalAlignment.Center }, new TextBlock { Text = count.ToString(), FontSize = 12, Opacity = 0.72, VerticalAlignment = VerticalAlignment.Center }),
            IsChecked = code == language,
            CornerRadius = new CornerRadius(16),
            Padding = new Thickness(14, 5, 14, 6),
            Margin = new Thickness(0, 0, 8, 0),
        };
        Ui.AutomationName(pill, code.Length == 0 ? "全部语言" : "只看" + label);
        pill.Click += (_, _) => { languageChosen = true; SelectLanguage(code); };
        return pill;
    }

    private void SelectLanguage(string code)
    {
        if (code == language) { BuildLanguageBar(); return; }
        language = code; offset = 0;
        BuildLanguageBar();
        _ = Load();
    }

    // FillBatchLanguages 「所选设为…」菜单里的语言子菜单，只在用到多门语言时出现
    private void FillBatchLanguages()
    {
        batchLanguage.Items.Clear();
        var multi = MultiLanguage;
        batchLanguage.Visibility = batchLanguageSeparator.Visibility = multi ? Visibility.Visible : Visibility.Collapsed;
        if (!multi) return;
        foreach (var code in VisibleLanguages())
        {
            var item = new MenuFlyoutItem { Text = LearningLanguages.Find(code).Name };
            item.Click += (_, _) => _ = Batch(new JsonObject { ["language"] = code });
            batchLanguage.Items.Add(item);
        }
    }

    // SkipHeaders 分组标题不可选：点到、键盘移到或全选时都把它去掉；只剩标题时改选它下面的第一条
    private void SkipHeaders()
    {
        if (guarding) return;
        var headers = list.SelectedItems.OfType<ListViewItem>().Where(item => item.Tag is null).ToList();
        if (headers.Count == 0) return;
        guarding = true;
        try
        {
            foreach (var header in headers) list.SelectedItems.Remove(header);
            if (list.SelectedItems.Count == 0)
            {
                var index = list.Items.IndexOf(headers[^1]);
                if (list.Items.Skip(index + 1).OfType<ListViewItem>().FirstOrDefault(item => item.Tag is not null) is { } next) list.SelectedItem = next;
            }
        }
        finally { guarding = false; }
    }

    // GroupHeader 「全部语言」时每门语言前的分组标题：中文名、本名和这门语言的条数
    private ListViewItem GroupHeader(string code, bool first)
    {
        var info = LearningLanguages.Find(code);
        var grid = new Grid { ColumnSpacing = 8, Padding = new Thickness(4, first ? 2 : 14, 4, 4), BorderBrush = Ui.Res("DividerStrokeColorDefaultBrush"), BorderThickness = new Thickness(0, 0, 0, 1) };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var name = Ui.Text(info.Name, 14, FontWeights.SemiBold, Ui.Accent, wrap: false);
        var native = Ui.Caption(info.Native); native.VerticalAlignment = VerticalAlignment.Center;
        var count = Ui.Caption($"{CountOf(code)} 条"); count.VerticalAlignment = VerticalAlignment.Center;
        grid.Children.Add(name);
        Grid.SetColumn(native, 1); grid.Children.Add(native);
        Grid.SetColumn(count, 2); grid.Children.Add(count);
        var item = new ListViewItem { Content = grid, Tag = null, IsHitTestVisible = false, IsTabStop = false, MinHeight = 0, Padding = new Thickness(12, 0, 12, 0), HorizontalContentAlignment = HorizontalAlignment.Stretch };
        Ui.AutomationName(item, $"{info.Name}分组");
        return item;
    }

    private static ComboBox Combo(string name, params (string Value, string Label)[] options)
    {
        var box = new ComboBox { MinWidth = 120 };
        foreach (var (value, label) in options) box.Items.Add(new ComboBoxItem { Content = label, Tag = value });
        box.SelectedIndex = 0; Ui.AutomationName(box, name + "筛选");
        return box;
    }

    private static string Value(ComboBox box) => (box.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "";

    public override void Shown(object? parameter)
    {
        if (parameter is string code && (code.Length == 0 || LearningLanguages.Known(code))) { language = code; languageChosen = true; offset = 0; }
        _ = Refresh();
    }

    // LoadSummary 读取总数、各语言条数、来源与标签，用于头部统计、语言筛选条和筛选下拉；
    // 没手动选过语言时默认筛主学语言（只用到一门语言时不筛）
    private async Task LoadSummary()
    {
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_SUMMARY" });
        if (result["ok"]?.GetValue<bool>() != true) return;
        var counts = result["counts"] as JsonObject;
        bookTotal = result["total"]?.GetValue<int>() ?? 0;
        summary.Text = $"共 {bookTotal} 条 · 单词 {counts?["word"] ?? 0} · 短语 {counts?["phrase"] ?? 0} · 语句 {counts?["sentence"] ?? 0}";
        languageCounts.Clear();
        languageSupported = result["languages"] is JsonArray;
        if (result["languages"] is JsonArray languages)
            foreach (var item in languages.OfType<JsonObject>())
                if (item["code"]?.ToString() is { } code && LearningLanguages.Known(code)) languageCounts.Add((code, item["count"]?.GetValue<int>() ?? 0));
        if (!languageSupported && bookTotal > 0) languageCounts.Add(("en", bookTotal));
        var visible = VisibleLanguages();
        if (visible.Count <= 1) language = "";
        else if (!languageChosen) language = visible.Contains(LearningLanguages.Primary) ? LearningLanguages.Primary : "";
        else if (language.Length > 0 && !visible.Contains(language)) language = "";
        BuildLanguageBar();
        Refill(source, (result["sources"] as JsonArray)?.OfType<JsonObject>().Select(item => (item["id"]?.ToString() ?? "", $"{item["title"]} ({item["count"]})")) ?? []);
        Refill(tag, (result["tags"] as JsonArray)?.Select(item => (item?.ToString() ?? "", item?.ToString() ?? "")) ?? []);
    }

    private static void Refill(ComboBox box, IEnumerable<(string Value, string Label)> options)
    {
        var selected = Value(box);
        while (box.Items.Count > 1) box.Items.RemoveAt(1);
        foreach (var (value, label) in options) box.Items.Add(new ComboBoxItem { Content = label.Length > 40 ? label[..40] + "…" : label, Tag = value });
        box.SelectedItem = box.Items.OfType<ComboBoxItem>().FirstOrDefault(item => item.Tag?.ToString() == selected) ?? box.Items[0];
    }

    // Load 按当前筛选读取一页条目；「全部语言」且用到多门语言时按语言分组（引擎按语言顺序排，本页再稳定排一次），每组前加标题
    private async Task Load(bool keepSelection = false)
    {
        var selectedId = (list.SelectedItem as ListViewItem)?.Tag?.ToString();
        var grouped = language.Length == 0 && MultiLanguage;
        var query = new JsonObject { ["search"] = search.Text.Trim(), ["kind"] = Value(kind), ["status"] = Value(status), ["tag"] = Value(tag), ["sort"] = Value(sort), ["offset"] = offset, ["limit"] = PageSize };
        if (Value(source) is { Length: > 0 } sourceId) query["sourceId"] = sourceId;
        if (language.Length > 0) query["language"] = language;
        if (grouped) query["groupByLanguage"] = true;
        JsonObject result;
        if (!languageSupported && language.Length > 0 && language != "en") result = new JsonObject { ["ok"] = true, ["total"] = 0, ["entries"] = new JsonArray() };   // 引擎还没有语言字段时旧词条都是英语
        else result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_QUERY", ["query"] = query });
        if (result["ok"]?.GetValue<bool>() != true) { App.Shell?.Notice(result["error"]?.ToString() ?? "读取单词本失败", true); return; }
        total = result["total"]?.GetValue<int>() ?? 0;
        entries.Clear(); entries.AddRange((result["entries"] as JsonArray)?.OfType<JsonObject>() ?? []);
        if (grouped)
        {
            var ordered = entries.OrderBy(entry => LearningLanguages.Order(LearningLanguages.EntryLanguage(entry))).ToList();
            entries.Clear(); entries.AddRange(ordered);
        }
        list.Items.Clear();
        string? current = null;
        foreach (var entry in entries)
        {
            var code = LearningLanguages.EntryLanguage(entry);
            if (grouped && code != current) { list.Items.Add(GroupHeader(code, current is null)); current = code; }
            list.Items.Add(Row(entry));
        }
        pageInfo.Text = total == 0 ? "没有符合条件的条目" : $"{offset + 1}–{Math.Min(total, offset + PageSize)} / {total}";
        previous.IsEnabled = offset > 0; next.IsEnabled = offset + PageSize < total;
        if (keepSelection && selectedId is not null) list.SelectedItem = list.Items.OfType<ListViewItem>().FirstOrDefault(item => item.Tag?.ToString() == selectedId);
        if (list.SelectedItem is null && list.Items.OfType<ListViewItem>().FirstOrDefault(item => item.Tag is not null) is { } first) list.SelectedItem = first;
        ShowDetail();
    }

    private static ListViewItem Row(JsonObject entry)
    {
        var kindLabel = entry["kind"]?.ToString() switch { "word" => "单词", "phrase" => "短语", _ => "语句" };
        var state = entry["status"]?.ToString() switch { "learning" => "学习中", "mastered" => "已掌握", _ => "新收藏" };
        var text = Ui.Text(entry["text"]?.ToString() ?? "", 15, FontWeights.SemiBold, wrap: false);
        var meaning = Ui.Text((entry["translation"]?.ToString() ?? "").Split('\n')[0], 13, null, Ui.Secondary, wrap: false);
        var meta = Ui.Caption($"{kindLabel} · {state}"); meta.HorizontalAlignment = HorizontalAlignment.Right;
        var grid = new Grid { ColumnSpacing = 12, Padding = new Thickness(4, 6, 4, 6) }; grid.ColumnDefinitions.Add(new ColumnDefinition()); grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.Children.Add(Ui.Stack(2, text, meaning)); Grid.SetColumn(meta, 1); meta.VerticalAlignment = VerticalAlignment.Center; grid.Children.Add(meta);
        var item = new ListViewItem { Content = grid, Tag = entry["id"]?.ToString(), HorizontalContentAlignment = HorizontalAlignment.Stretch };
        Ui.AutomationName(item, entry["text"]?.ToString() ?? "");
        return item;
    }

    private JsonObject? Selected => list.SelectedItem is ListViewItem item ? entries.FirstOrDefault(entry => entry["id"]?.ToString() == item.Tag?.ToString()) : null;

    // ShowDetail 在右侧显示选中条目：可朗读、改释义、标签和状态，查看全部来源语境并回到原文
    private void ShowDetail()
    {
        detail.Children.Clear();
        exportAnki.IsEnabled = true;
        var many = list.SelectedItems.Count > 1;
        batchDelete.Visibility = batchStatus.Visibility = many ? Visibility.Visible : Visibility.Collapsed;
        if (many) { detail.Children.Add(Ui.Subtitle($"已选 {list.SelectedItems.Count} 条")); detail.Children.Add(Ui.Body2("可以批量导出到 Anki、设置状态或删除。按住 Ctrl 或 Shift 点击可以继续多选。")); return; }
        if (Selected is not { } entry)
        {
            if (total == 0 && bookTotal > 0 && language.Length > 0 && search.Text.Length == 0)
            {
                var name = LearningLanguages.Find(language).Name;
                detail.Children.Add(Ui.Subtitle($"还没有{name}词条"));
                detail.Children.Add(Ui.Body2($"在{name}网页、视频或任何程序里划词、框选后点「加入」，就会收进这里。语言认错的词条可以在详情里改。"));
                detail.Children.Add(Ui.Link("查看全部语言 →", () => { languageChosen = true; SelectLanguage(""); }));
                return;
            }
            detail.Children.Add(Ui.Subtitle(total == 0 && search.Text.Length == 0 ? "单词本还是空的" : "选择左侧一条查看详情"));
            detail.Children.Add(Ui.Body2(total == 0 ? "在查词页、框选结果卡、学习浏览器的视频或划词卡里点「加入」，收藏的词句会出现在这里，并按记忆曲线安排复习。" : "点击条目查看释义、来源语境，也可以编辑或删除。"));
            return;
        }
        var text = entry["text"]?.ToString() ?? "";
        var entryLanguage = LearningLanguages.EntryLanguage(entry);
        detail.Children.Add(Ui.Row(10, Ui.Text(text, 24, FontWeights.SemiBold), Ui.IconButton("", "朗读 " + text, () => Speech.Speak(text))));
        var meaning = new TextBox { Text = entry["translation"]?.ToString() ?? "", AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, Header = "释义", MinHeight = 64 };
        var part = new TextBox { Text = entry["partOfSpeech"]?.ToString() ?? "", Header = "词性 / 分类", MinWidth = 140 };
        var tags = new TextBox { Text = string.Join("，", (entry["tags"] as JsonArray)?.Select(item => item?.ToString()) ?? []), Header = "标签（用逗号分隔）" };
        var state = Combo("学习状态", ("new", "新收藏"), ("learning", "学习中"), ("mastered", "已掌握")); state.Header = "学习状态";
        state.SelectedItem = state.Items.OfType<ComboBoxItem>().FirstOrDefault(item => item.Tag?.ToString() == (entry["status"]?.ToString() ?? "new")) ?? state.Items[0];
        // 语言：只在用到多门语言（或这条不是英语）时出现，用来改正认错的语言
        var languageBox = Combo("词条语言", VisibleLanguages().Append(entryLanguage).Distinct().OrderBy(LearningLanguages.Order).Select(code => (code, LearningLanguages.Find(code).Name)).ToArray()); languageBox.Header = "语言";
        languageBox.SelectedItem = languageBox.Items.OfType<ComboBoxItem>().FirstOrDefault(item => item.Tag?.ToString() == entryLanguage) ?? languageBox.Items[0];
        var editable = new WrapPanel { LineSpacing = 8 };
        foreach (var element in MultiLanguage || entryLanguage != "en" ? new FrameworkElement[] { state, languageBox, part } : new FrameworkElement[] { state, part }) { element.Margin = new Thickness(0, 0, 8, 0); editable.Children.Add(element); }
        detail.Children.Add(meaning); detail.Children.Add(editable); detail.Children.Add(tags);
        detail.Children.Add(Ui.Row(8, Ui.Button("保存修改", "", () => _ = SaveEdits(entry, meaning.Text, part.Text, tags.Text, Value(state), Value(languageBox)), accent: true), Ui.Button("删除", "", () => _ = Delete(entry))));
        var review = entry["review"] as JsonObject;
        if (review is not null) detail.Children.Add(Ui.Caption($"下次复习：{DateTimeOffset.FromUnixTimeMilliseconds(review["dueAt"]?.GetValue<long>() ?? 0).LocalDateTime:M月d日} · 已复习 {review["repetitions"]} 次"));
        var contexts = Ui.Stack(8, Ui.Strong("来源语境"), Ui.Caption("读取中…"));
        detail.Children.Add(contexts);
        _ = LoadOccurrences(entry, contexts);
    }

    private async Task LoadOccurrences(JsonObject entry, StackPanel host)
    {
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_OCCURRENCES", ["id"] = entry["id"]?.DeepClone() });
        if (host.Children.Count > 1) host.Children.RemoveAt(1);
        var occurrences = (result["occurrences"] as JsonArray)?.OfType<JsonObject>().ToList() ?? new();
        if (occurrences.Count == 0) { host.Children.Add(Ui.Body2("这条是直接收藏的，没有来源语境。")); return; }
        foreach (var occurrence in occurrences)
        {
            var capture = occurrence["capture"] as JsonObject; var sentence = capture?["sentence"]?.ToString() ?? ""; var title = capture?["title"]?.ToString() ?? capture?["url"]?.ToString() ?? "";
            if (capture?["source"]?["kind"]?.ToString() == "desktop") title = $"桌面 · {capture["source"]?["desktop"]?["process"]}" + (title.Length > 0 ? " · " + title : "");
            var time = capture?["time"]?.GetValue<double?>() is { } seconds ? $" · {TimeSpan.FromSeconds(seconds):m\\:ss}" : "";
            var back = Ui.Link("回到原文", async () => { if (capture is not null) await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_REPLAY_SOURCE", ["source"] = capture.DeepClone() }); });
            host.Children.Add(new Border { Child = Ui.Stack(2, Ui.Text(sentence, 14), Ui.Body2(occurrence["translation"]?.ToString() ?? ""), Ui.Row(6, Ui.Caption(title + time), back)), Padding = new Thickness(12, 8, 12, 8), CornerRadius = new CornerRadius(6), Background = Ui.Subtle });
        }
    }

    private async Task SaveEdits(JsonObject entry, string meaning, string part, string tagText, string state, string entryLanguage)
    {
        var tags = new JsonArray(tagText.Split(new[] { ',', '，', '、' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Distinct().Select(item => (JsonNode)JsonValue.Create(item)!).ToArray());
        var changes = new JsonObject { ["partOfSpeech"] = part.Trim().Length > 0 ? part.Trim() : "未分类", ["tags"] = tags, ["status"] = state };
        if (LearningLanguages.Known(entryLanguage) && entryLanguage != LearningLanguages.EntryLanguage(entry)) changes["language"] = entryLanguage;   // 只在改了语言时才发，引擎据此换到对应语言分组
        var patch = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_BATCH", ["ids"] = new JsonArray(entry["id"]!.DeepClone()), ["patch"] = changes });
        if (patch["ok"]?.GetValue<bool>() != true) { App.Shell?.Notice(patch["error"]?.ToString() ?? "保存失败", true); return; }
        if (meaning.Trim() != (entry["translation"]?.ToString() ?? "").Trim())
        {
            var updated = (JsonObject)entry.DeepClone(); updated["translation"] = meaning.Trim(); updated["updatedAt"] = DateTimeOffset.Now.ToUnixTimeMilliseconds();
            var saved = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_SAVE", ["entry"] = updated, ["replaceId"] = entry["id"]!.DeepClone() });
            if (saved["ok"]?.GetValue<bool>() != true) { App.Shell?.Notice(saved["error"]?.ToString() ?? "释义保存失败", true); return; }
        }
        App.Shell?.Notice("已保存", false);
    }

    private async Task Delete(JsonObject entry)
    {
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_DELETE", ["id"] = entry["id"]!.DeepClone() });
        Undo(result, 1);
    }

    private async Task DeleteSelected()
    {
        var ids = new JsonArray(list.SelectedItems.OfType<ListViewItem>().Select(item => (JsonNode)JsonValue.Create(item.Tag?.ToString() ?? "")!).ToArray());
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_DELETE_MANY", ["ids"] = ids });
        Undo(result, ids.Count);
    }

    // Undo 删除后在顶部给出撤销入口
    private void Undo(JsonObject result, int count)
    {
        if (result["ok"]?.GetValue<bool>() != true) { App.Shell?.Notice(result["error"]?.ToString() ?? "删除失败", true); return; }
        var token = result["undoToken"]?.ToString();
        var bar = new InfoBar { IsOpen = true, Severity = InfoBarSeverity.Informational, Message = $"已删除 {count} 条", IsClosable = true };
        bar.ActionButton = Ui.Button("撤销", "", async () => { await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_UNDO", ["token"] = token }); bar.IsOpen = false; });
        detail.Children.Insert(0, bar);
    }

    private async Task Batch(JsonObject patch)
    {
        var ids = new JsonArray(list.SelectedItems.OfType<ListViewItem>().Select(item => (JsonNode)JsonValue.Create(item.Tag?.ToString() ?? "")!).ToArray());
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_BATCH", ["ids"] = ids, ["patch"] = patch });
        App.Shell?.Notice(result["ok"]?.GetValue<bool>() == true ? $"已更新 {ids.Count} 条" : result["error"]?.ToString() ?? "批量修改失败", result["ok"]?.GetValue<bool>() != true);
    }

    private async Task Export()
    {
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_EXPORT", ["query"] = new JsonObject() });
        if (result["ok"]?.GetValue<bool>() != true) { App.Shell?.Notice(result["error"]?.ToString() ?? "导出失败", true); return; }
        var picker = new FileSavePicker { SuggestedFileName = $"FlowWord-单词本-{DateTime.Now:yyyyMMdd}" }; picker.FileTypeChoices.Add("JSON 备份", [".json"]);
        WinRT.Interop.InitializeWithWindow.Initialize(picker, App.ShellHandle);
        var file = await picker.PickSaveFileAsync(); if (file is null) return;
        await Windows.Storage.FileIO.WriteTextAsync(file, result["backup"]!.ToJsonString(new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
        App.Shell?.Notice("已导出到 " + file.Path + "（不含模型密钥）", false);
    }

    private async Task SendAnki()
    {
        var ids = list.SelectedItems.OfType<ListViewItem>().Select(item => item.Tag?.ToString()).ToHashSet();
        var selected = entries.Where(entry => ids.Contains(entry["id"]?.ToString())).ToArray();
        if (selected.Length == 0) { App.Shell?.Notice("请先在左侧选择要导出的词条", true); return; }
        exportAnki.IsEnabled = false;
        try
        {
            var result = await AnkiExport.Export(selected);
            var added = result["added"]?.GetValue<int>() ?? 0;
            var updated = result["updated"]?.GetValue<int>() ?? 0;
            var failed = result["failed"] as JsonArray;
            if (result["ok"]?.GetValue<bool>() == true && failed?.Count is null or 0)
            {
                App.Shell?.Notice($"Anki 已新增 {added} 张、更新 {updated} 张。", false); return;
            }
            var error = result["error"]?.ToString() ?? (failed is { Count: > 0 } ? failed[0]?["error"]?.ToString() : null) ?? "Anki 导出失败";
            var dialog = new ContentDialog { Title = "导出到 Anki", Content = Ui.Body2($"已新增 {added} 张、更新 {updated} 张。{error}"), PrimaryButtonText = "导出所选为 CSV", CloseButtonText = "关闭", XamlRoot = XamlRoot };
            if (await dialog.ShowAsync() == ContentDialogResult.Primary) await ExportCsv(selected);
        }
        catch (Exception error) { App.Shell?.Notice(error.Message, true); }
        finally { exportAnki.IsEnabled = true; }
    }

    private async Task ExportSelectedCsv()
    {
        var ids = list.SelectedItems.OfType<ListViewItem>().Select(item => item.Tag?.ToString()).ToHashSet();
        var selected = entries.Where(entry => ids.Contains(entry["id"]?.ToString())).ToArray();
        if (selected.Length == 0) { App.Shell?.Notice("请先在左侧选择要导出的词条", true); return; }
        await ExportCsv(selected);
    }

    private async Task ExportCsv(JsonObject[] entries)
    {
        var result = await App.Engine.Send(new JsonObject { ["type"] = "DESKTOP_ANKI_CSV", ["entries"] = new JsonArray(entries.Select(entry => entry.DeepClone()).ToArray()) });
        if (result["csv"]?.ToString() is not { Length: > 0 } csv) { App.Shell?.Notice(result["error"]?.ToString() ?? "CSV 导出失败", true); return; }
        var picker = new FileSavePicker { SuggestedFileName = $"FlowWord-Anki-{DateTime.Now:yyyyMMdd}" };
        picker.FileTypeChoices.Add("Anki CSV", [".csv"]);
        WinRT.Interop.InitializeWithWindow.Initialize(picker, App.ShellHandle);
        if (await picker.PickSaveFileAsync() is not { } file) return;
        await Windows.Storage.FileIO.WriteTextAsync(file, csv);
        App.Shell?.Notice($"已导出 {entries.Length} 条 CSV。", false);
    }

    private async Task Import()
    {
        var picker = new FileOpenPicker(); picker.FileTypeFilter.Add(".json");
        WinRT.Interop.InitializeWithWindow.Initialize(picker, App.ShellHandle);
        var file = await picker.PickSingleFileAsync(); if (file is null) return;
        JsonNode? backup; try { backup = JsonNode.Parse(await Windows.Storage.FileIO.ReadTextAsync(file)); } catch { App.Shell?.Notice("备份文件格式无效", true); return; }
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_IMPORT", ["backup"] = backup });
        App.Shell?.Notice(result["ok"]?.GetValue<bool>() == true ? "导入完成" : result["error"]?.ToString() ?? "导入失败", result["ok"]?.GetValue<bool>() != true);
        await LoadSummary(); await Load();
    }
}
