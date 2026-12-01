using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using FlowWord.Core;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.Graphics;

namespace FlowWord.UI;

// GlobalText 把扩展里的「划词翻译」和「悬浮查词」搬到整个系统：任何程序里选中英文后出现小工具条，点翻译展开划词卡；
// 鼠标停在英文单词上显示离线释义小卡。取词顺序：系统无障碍接口 → 模拟复制（仅划词）→ 本机文字识别（仅悬浮查词）
internal static class GlobalText
{
    private static SelectionBar? bar;
    private static WordPopup? popup;
    private static FloatingCard? card;
    private static SentenceView? view;
    private static int selectionVersion, hoverVersion;
    private static string lastSelection = "";
    private static IntPtr lastSelectionWindow;
    private static Selection activeSelection = new("");
    private static Win32.RECT? hoverBox;
    private static DateTime leftAt = DateTime.MaxValue;
    private static readonly Dictionary<IntPtr, (uint ProcessId, string Name)> processNames = new();

    // 设置：native.text = { selection, autoTranslate, clipboard, hover: plain | ctrl | off }
    private static JsonObject Options => App.Settings.Get("native.text") as JsonObject ?? new JsonObject();
    public static bool SelectionOn => Options["selection"]?.GetValue<bool>() != false;
    public static bool AutoTranslate => Options["autoTranslate"]?.GetValue<bool>() == true;
    public static bool ClipboardOn => Options["clipboard"]?.GetValue<bool>() != false;
    public static bool FixedAutoTranslate => Options["fixedAutoTranslate"]?.GetValue<bool>() == true;
    public static bool Paused => long.TryParse(Options["pausedUntil"]?.ToString(), out var until) && until > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    public static JsonObject AppRules => Options["apps"] as JsonObject ?? new JsonObject();
    public static string HoverMode => Options["hover"]?.ToString() is "ctrl" or "shift" or "off" ? Options["hover"]!.ToString() : "plain";

    public static async Task Set(string field, JsonNode value)
    {
        var options = (JsonObject)Options.DeepClone(); options[field] = value;
        await App.Settings.Set("native.text", options);
        if (field == "selection" && !SelectionOn) { bar?.Hide(); if (card is { Pinned: false }) card.Hide(); }
        if (field == "hover" && HoverMode == "off") HidePopup();
        if (field == "pausedUntil" && Paused) { selectionVersion++; hoverVersion++; bar?.Hide(); HidePopup(); }
    }

    // SetAppRule 保存程序级划词和悬停开关，恢复两项时移除该程序的例外
    public static async Task SetAppRule(string process, string? feature = null)
    {
        var rules = AppRules;
        if (feature is null) rules.Remove(process);
        else
        {
            var rule = rules[process] as JsonObject ?? new JsonObject();
            rule[feature] = false;
            if (rules[process] is null) rules[process] = rule;
        }
        await Set("apps", rules);
        selectionVersion++; hoverVersion++; bar?.Hide(); HidePopup();
    }

    private static string ProcessAt(IntPtr root)
    {
        Win32.GetWindowThreadProcessId(root, out var pid);
        if (pid == 0) return "";
        if (processNames.TryGetValue(root, out var cached) && cached.ProcessId == pid) return cached.Name;
        if (processNames.Count >= 128) processNames.Clear();
        var name = Win32.ProcessName(root).ToLowerInvariant();
        processNames[root] = (pid, name);
        return name;
    }

    private static bool Allowed(IntPtr root, string feature) => ClipboardGrab.Allowed(root) && AppRules[ProcessAt(root)]?[feature]?.GetValue<bool>() != false;

    public static void Start()
    {
        InputWatcher.LeftUp += gesture => _ = OnSelect(gesture);
        InputWatcher.LeftDown += OnDown;
        InputWatcher.OtherDown += OnDown;
        InputWatcher.Rest += point => _ = OnRest(point);
        InputWatcher.Moved += OnMoved;
        InputWatcher.Wheel += () => { HidePopup(); if (bar?.IsOpen == true) bar.Hide(); };
    }

    private static void OnDown(Win32.POINT point)
    {
        selectionVersion++;
        hoverVersion++;
        if (popup?.Contains(point) != true) HidePopup();
        if (bar?.IsOpen == true && !bar.Contains(point)) bar.Hide();
        if (card is { IsOpen: true, Pinned: false } && !card.Contains(point) && !Win32.IsOwn(Win32.RootAt(point))) card.Hide();
    }

    // OnSelect 拖动选择或双击、三击之后读取选中文字，是英文就在松手处显示工具条
    private static async Task OnSelect(InputWatcher.Gesture gesture)
    {
        if (!SelectionOn || Paused || (!gesture.Dragged && gesture.Clicks < 2)) return;
        var root = Win32.RootAt(gesture.Up); if (!Allowed(root, "selection")) return;
        var version = ++selectionVersion;
        await Task.Delay(gesture.Clicks >= 2 ? 90 : 50);
        var foreground = Win32.GetForegroundWindow();
        if (foreground != root && Win32.GetAncestor(foreground, 3) != root) return;
        var hit = await Uia.SelectedText();
        if (hit?.Protected == true || version != selectionVersion || Win32.GetForegroundWindow() != foreground) return;
        var text = hit?.Text;
        if (hit is null && ClipboardOn && gesture.TextCursor) text = Uia.SelectionConfigured(await ClipboardGrab.CopySelection(foreground))?.Text;
        if (version != selectionVersion || string.IsNullOrEmpty(text) || Win32.GetForegroundWindow() != foreground) return;
        if (!gesture.TextCursor && text == lastSelection && root == lastSelectionWindow) return;   // 拖动窗口等操作读到的是旧选区，不重复弹出
        lastSelection = text; lastSelectionWindow = root;
        Selected(new Selection(text, hit?.Context ?? "", root), gesture.Up);
    }

    internal sealed record Selection(string Text, string Context = "", IntPtr Window = default);

    // Selected 处理一段新选中的英文：钉住的划词卡直接更新内容；开启自动翻译时直接展开划词卡；否则先显示小工具条
    public static void Selected(string text, Win32.POINT at) => Selected(new Selection(text), at);

    public static void Selected(Selection selection, Win32.POINT at, bool toolbarOnly = false)
    {
        HidePopup();
        if (!toolbarOnly && card is { IsOpen: true, Pinned: true }) { OpenCard(selection, at, FixedAutoTranslate); return; }
        if (!toolbarOnly && AutoTranslate) { OpenCard(selection, at, true); return; }
        bar ??= new SelectionBar();
        bar.Show(selection, at);
    }

    // OpenCard 在 at 附近展开划词卡，translate 为真时立即翻译
    public static void OpenCard(string text, Win32.POINT at, bool translate) => OpenCard(new Selection(text), at, translate);

    public static void OpenCard(Selection selection, Win32.POINT at, bool translate)
    {
        bar?.Hide();
        activeSelection = selection;
        if (card is null)
        {
            view = new SentenceView { Tag = "划词翻译", FontSize = 17 };
            card = new FloatingCard(view, true, () => ShowMenu(activeSelection, activePoint));
            card.GeometryChanged += () => _ = SaveGeometry();
        }
        activePoint = at;
        view!.Source = DesktopLearningSource.FromWindow(selection.Window, "selection");
        view.Caption = selection.Context.Length > 0 ? "发送选中文字和所在句 · 收藏保存在本机" : "只发送选中文字 · 收藏保存在本机";
        view.SetText(selection.Text, false, selection.Context);
        if (!card.IsOpen || !card.Pinned) PlaceCard(at);
        if (translate) _ = view.Translate();
    }

    private static Win32.POINT activePoint;
    private static RectInt32? SavedGeometry
    {
        get
        {
            if (App.Settings.Get("native.selectionCard") is not JsonObject config || config["x"] is not JsonValue x || config["y"] is not JsonValue y) return null;
            return new RectInt32(x.GetValue<int>(), y.GetValue<int>(), config["width"]?.GetValue<int>() ?? 0, config["height"]?.GetValue<int>() ?? 0);
        }
    }

    private static void PlaceCard(Win32.POINT at)
    {
        var saved = SavedGeometry;
        var width = Math.Clamp(330 + activeSelection.Text.Length * 1.2, 360, 520);
        card!.Present("划词翻译", "", new Win32.RECT { Left = at.X, Top = at.Y, Right = at.X + 1, Bottom = at.Y + 1 }, false, width, saved: saved);
        if (saved.HasValue) card.SetPinned(true);
    }

    private static Task SaveGeometry()
    {
        if (card is null) return Task.CompletedTask;
        if (!card.Pinned) return App.Settings.Set("native.selectionCard", null);
        var geometry = card.Geometry;
        if (geometry == SavedGeometry) return Task.CompletedTask;
        return App.Settings.Set("native.selectionCard", new JsonObject { ["x"] = geometry.X, ["y"] = geometry.Y, ["width"] = geometry.Width, ["height"] = geometry.Height });
    }

    // ShowMenu 给工具条和划词卡共用的原生操作菜单
    public static void ShowMenu(Selection selection, Win32.POINT at)
    {
        var process = ProcessAt(selection.Window);
        var items = new List<(int, string, bool)>
        {
            (1, "复制选区", false), (2, "收藏选区", false), (3, "打开单词本", false), (4, "粘贴翻译", false),
            (0, "", false), (5, "划词设置", false), (6, "模型设置", false),
            (7, card?.Pinned == true ? "取消固定" : "固定划词卡", false), (8, "恢复默认位置与大小", false)
        };
        if (process.Length > 0) { items.Add((9, $"在 {process} 停用划词", false)); items.Add((10, $"在 {process} 停用悬浮查词", false)); }
        items.Add((11, "关闭", false));
        App.Host.ShowMenu(items, action => _ = ExecuteMenuAction(action, selection, at));
    }

    internal static async Task ExecuteMenuAction(int action, Selection selection, Win32.POINT at)
    {
        var process = ProcessAt(selection.Window);
        switch (action)
        {
            case 1: ClipboardGrab.WriteText(selection.Text); break;
            case 2: App.Host.Balloon("FloWord", await SaveSelection(selection) ? "已收藏" : "收藏失败"); break;
            case 3: App.Shell?.Open("wordbook"); break;
            case 4: await ClipboardTools.Translate(); break;
            case 5: App.Shell?.Open("settings", "selection"); break;
            case 6: App.Shell?.Open("settings", "model"); break;
            case 7: if (card?.Pinned == true) card.SetPinned(false); else { OpenCard(selection, at, false); card!.SetPinned(true); } break;
            case 8: await App.Settings.Set("native.selectionCard", null); if (card?.IsOpen == true) { card.SetPinned(false); PlaceCard(activePoint); } break;
            case 9: if (process.Length > 0) await SetAppRule(process, "selection"); break;
            case 10: if (process.Length > 0) await SetAppRule(process, "hover"); break;
            case 11: bar?.Hide(); card?.Dismiss(); break;
        }
    }

    public static async Task<bool> SaveSelection(Selection selection)
    {
        var text = selection.Text;
        var view = new SentenceView { Tag = "划词翻译", Source = DesktopLearningSource.FromWindow(selection.Window, "selection") };
        view.SetText(text, false, selection.Context);
        return await view.Save(text, "", Regex.IsMatch(text, "[.!?][\"'”’)]?$") || text.Split(' ').Length > 4 ? "sentence" : text.Split(' ').Length == 1 ? "word" : "phrase", "未分类");
    }

    // —— 悬浮查词 ——
    private static async Task OnRest(Win32.POINT point)
    {
        var mode = HoverMode; if (mode == "off" || Paused) return;
        if (TestHooks.Enabled) App.Trace($"hover rest {point.X},{point.Y} root={Win32.ClassOf(Win32.RootAt(point))}");
        if (!HoverModifierHeld(mode)) return;
        if (popup?.Contains(point) == true || InBox(point, 4)) return;
        var root = Win32.RootAt(point); if (!Allowed(root, "hover")) return;
        var version = ++hoverVersion;
        var hit = await Uia.WordAt(point);
        if (version != hoverVersion) return;
        if (TestHooks.Enabled) App.Trace($"hover uia={hit?.Text ?? "-"}");
        hit ??= await OcrWordAt(point);
        if (version != hoverVersion || !HoverModifierHeld(mode)) return;
        if (TestHooks.Enabled) App.Trace($"hover word={hit?.Text ?? "-"}");
        if (hit is not { } word) return;
        ShowHover(word.Text, word.Box);
    }

    // ShowHover 词典查得到显示释义卡；查不到但像专有名词或缩写时显示「词典未收录 · 问 AI」小卡
    private static void ShowHover(string text, Win32.RECT box)
    {
        var (lemma, entry) = WordLookup.Find(text);
        var unknown = entry is null;
        if (unknown && (!AskPresets.UnknownHint || !AskPresets.LooksLikeTerm(text))) return;
        popup ??= new WordPopup();
        hoverBox = box; leftAt = DateTime.MaxValue;
        if (unknown) popup.ShowUnknown(AskCard.CleanTerm(text), box);
        else popup.Show(lemma, entry!, box);
    }

    // HoverModifierHeld 检查所需修饰键仍按住，避免等待 OCR 时松手后弹出查词卡
    private static bool HoverModifierHeld(string mode) => mode switch
    {
        "ctrl" => Win32.KeyDown(Win32.VK_CONTROL),
        "shift" => Win32.KeyDown(Win32.VK_SHIFT),
        _ => true,
    };

    // OcrWordAt 截取鼠标附近一小块屏幕做本机文字识别，返回鼠标所在的英文单词
    public static async Task<Uia.WordHit?> OcrWordAt(Win32.POINT point)
    {
        var (bounds, _, scale) = Win32.MonitorAt(point);
        int width = (int)(380 * scale), height = (int)(70 * scale);
        var area = new Win32.RECT { Left = Math.Clamp(point.X - width / 2, bounds.Left, bounds.Right - width), Top = Math.Clamp(point.Y - height / 2, bounds.Top, bounds.Bottom - height) };
        area.Right = area.Left + width; area.Bottom = area.Top + height;
        var shot = ScreenCapture.Capture(area, scale);
        var lines = await OcrService.RecognizeLines(shot.Pixels, shot.Width, shot.Height);
        foreach (var word in lines.SelectMany(line => line.Words))
        {
            var box = new Win32.RECT { Left = area.Left + (int)word.Box.Left, Top = area.Top + (int)word.Box.Top, Right = area.Left + (int)Math.Ceiling(word.Box.Right), Bottom = area.Top + (int)Math.Ceiling(word.Box.Bottom) };
            if (point.X < box.Left - 2 || point.X > box.Right + 2 || point.Y < box.Top - 3 || point.Y > box.Bottom + 3) continue;
            var match = Regex.Match(word.Text, "[A-Za-z]+(?:[-'’][A-Za-z]+)*");
            return match.Success && match.Length >= 2 ? new Uia.WordHit(match.Value, box) : null;
        }
        return null;
    }

    // OnMoved 鼠标离开单词和释义卡超过 0.3 秒就收起释义卡
    private static void OnMoved(Win32.POINT point)
    {
        if (popup?.IsOpen != true) return;
        if (popup.Contains(point) || InBox(point, 6)) { leftAt = DateTime.MaxValue; return; }
        if (leftAt == DateTime.MaxValue) { leftAt = DateTime.Now; _ = HideLater(); }
    }

    private static async Task HideLater()
    {
        await Task.Delay(300);
        if (leftAt != DateTime.MaxValue && (DateTime.Now - leftAt).TotalMilliseconds >= 280) HidePopup();
    }

    private static bool InBox(Win32.POINT point, int pad) => hoverBox is { } box && point.X >= box.Left - pad && point.X <= box.Right + pad && point.Y >= box.Top - pad && point.Y <= box.Bottom + pad;

    private static void HidePopup() { if (popup?.IsOpen == true) popup.Hide(); hoverBox = null; leftAt = DateTime.MaxValue; }

    // 测试用状态
    public static JsonObject State() => new() { ["bar"] = bar?.IsOpen == true ? bar.Text : null, ["popup"] = popup?.IsOpen == true ? popup.Word : null, ["savedSentences"] = popup?.IsOpen == true ? popup.SavedCount : 0, ["card"] = card?.IsOpen == true ? view?.Text : null, ["context"] = card?.IsOpen == true ? view?.Context : null, ["pinned"] = card?.IsOpen == true && card.Pinned, ["translation"] = card?.IsOpen == true ? view?.Translation : null, ["translateRequested"] = card?.IsOpen == true && view?.TranslateRequested == true };
    public static void TestClick(string what) { if (what == "translate") bar?.Translate(); }
    public static void TestHover(string word, Win32.RECT box) => ShowHover(word, box);
    public static void TestAsk() => bar?.Ask();
    public static void TestDown(Win32.POINT point) => OnDown(point);
    public static void TestPin() => card?.SetPinned(true);
    public static void TestDismiss() { bar?.Hide(); card?.Dismiss(); }
    public static bool TestAllowed(IntPtr hwnd, string feature) => Allowed(hwnd, feature);
    public static Task TestMenu(int action, Selection? selection = null, Win32.POINT? at = null) => ExecuteMenuAction(action, selection ?? activeSelection, at ?? activePoint);
}

// SelectionBar 选中英文后出现的小工具条：翻译、收藏；不抢焦点，原程序的选区保持高亮
internal sealed class SelectionBar : FloatWindow
{
    public string Text => selection.Text;
    private GlobalText.Selection selection = new("");
    private Win32.POINT at;
    private readonly Button save;
    private readonly Button ask;
    private CancellationTokenSource? idle;

    public SelectionBar() : base($"{Brand.Name} 划词", true, false)
    {
        var root = new Grid { Padding = new Thickness(6, 4, 6, 4), Background = Ui.Res("SolidBackgroundFillColorBaseBrush") };
        Theme.Apply(root);
        Theme.Changed += () => DispatcherQueue?.TryEnqueue(() => { Theme.Apply(root); root.Background = Ui.Res("SolidBackgroundFillColorBaseBrush"); });
        var translate = Ui.Button("翻译", "\uE8C1", Translate, accent: true, tooltip: "翻译选中的英文");
        save = Ui.Button("收藏", "\uE734", () => _ = Save(), tooltip: "把选中的英文加入单词本");
        var menu = Ui.IconButton("\uE712", "划词菜单", () => DispatcherQueue.TryEnqueue(() => GlobalText.ShowMenu(selection, at)), 14);
        ask = AskCard.AskButton("讲解", Ask);
        var row = Ui.Row(6, Ui.Mark(22), translate, ask, save, menu); row.VerticalAlignment = VerticalAlignment.Center;
        root.Children.Add(row);
        Content = root;
        root.PointerEntered += (_, _) => idle?.Cancel();
        root.PointerExited += (_, _) => AutoHide();
    }

    public void Show(GlobalText.Selection value, Win32.POINT point)
    {
        selection = value; at = point;
        ((StackPanel)save.Content).Children.OfType<TextBlock>().First().Text = "收藏";
        var term = AskPresets.IsTerm(value.Text);   // 短词组才给「讲解」，整句整段仍用翻译与句子结构
        ask.Visibility = term ? Visibility.Visible : Visibility.Collapsed;
        var (_, work, scale) = Win32.MonitorAt(point);
        int width = (int)((term ? 326 : 240) * scale), height = (int)(46 * scale);
        int x = Math.Clamp(point.X - width / 2, work.Left + 8, work.Right - width - 8), y = point.Y + (int)(16 * scale);
        if (y + height > work.Bottom - 8) y = point.Y - height - (int)(16 * scale);
        ShowAt(new RectInt32(x, y, width, height));
        AutoHide();
    }

    private void AutoHide()
    {
        idle?.Cancel(); idle = new CancellationTokenSource(); var token = idle.Token;
        _ = Task.Delay(6000, token).ContinueWith(task => { if (!task.IsCanceled) DispatcherQueue.TryEnqueue(Hide); });
    }

    public void Translate() => GlobalText.OpenCard(selection, at, true);

    // Ask 工具条原地收起，讲解卡在同一位置出现，带上选区所在的那句话
    public void Ask()
    {
        Hide();
        AskCard.Open(selection.Text, AskCard.SentenceAround(selection.Context, selection.Text), new Win32.RECT { Left = at.X, Top = at.Y, Right = at.X + 1, Bottom = at.Y + 1 }, false, DesktopLearningSource.FromWindow(selection.Window, "selection"));
    }

    private async Task Save()
    {
        var label = ((StackPanel)save.Content).Children.OfType<TextBlock>().First();
        label.Text = await GlobalText.SaveSelection(selection) ? "已收藏" : "收藏失败";
        Motion.Pop(save);
    }
}

// WordPopup 鼠标停在英文单词上时显示的释义小卡：音标、离线释义、朗读、加入单词本；不抢焦点
internal sealed class WordPopup : FloatWindow
{
    public string Word { get; private set; } = "";
    public int SavedCount { get; private set; }
    private readonly StackPanel panel = Ui.Stack(6);
    private readonly Grid root = new() { Padding = new Thickness(14, 10, 14, 10) };
    private Win32.RECT anchor;
    private int version;
    private int width;
    private double scale;
    private Win32.RECT work;
    private JsonObject options = new();

    public static JsonObject Options => App.Settings.Get("native.hover") as JsonObject ?? new JsonObject();
    public static int Dimension(JsonObject options, string key, int min, int max, int fallback) => int.TryParse(options[key]?.ToString(), out var value) ? Math.Clamp(value, min, max) : fallback;

    public WordPopup() : base($"{Brand.Name} 查词", true, false)
    {
        root.Background = Ui.Res("SolidBackgroundFillColorBaseBrush");
        Theme.Apply(root);
        Theme.Changed += () => DispatcherQueue?.TryEnqueue(() => { Theme.Apply(root); root.Background = Ui.Res("SolidBackgroundFillColorBaseBrush"); });
        panel.VerticalAlignment = VerticalAlignment.Top;
        panel.SizeChanged += (_, args) => FitTo(args.NewSize.Height);   // 按钮样式加载后内容才是最终高度，按实际大小贴合
        // 放进纵向不限高的容器里，内容按完整高度排版，SizeChanged 报告的就是真实高度而不是被窗口截断后的高度
        root.Children.Add(new ScrollViewer { Content = panel, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollMode = ScrollMode.Disabled });
        Content = root;
    }

    // FitTo 内容变化时重新按已选的屏幕位置摆放，并以设置高度为上限
    private void FitTo(double contentHeight)
    {
        if (!IsOpen || contentHeight <= 0) return;
        var rect = Geometry(contentHeight + 20 + Frame / scale);
        if (rect == new RectInt32(AppWindow.Position.X, AppWindow.Position.Y, AppWindow.Size.Width, AppWindow.Size.Height)) return;
        AppWindow.MoveAndResize(rect);
    }

    private RectInt32 Geometry(double heightDip)
    {
        var margin = (int)(12 * scale);
        var gap = (int)(8 * scale);
        var left = work.Left + margin;
        var top = work.Top + margin;
        var right = Math.Max(left, work.Right - margin - width);
        var height = Math.Max(1, Math.Min((int)Math.Ceiling(Math.Min(heightDip, Dimension(options, "height", 260, 1000, 520)) * scale), work.Height - 2 * margin));
        var bottom = Math.Max(top, work.Bottom - margin - height);
        var (x, y) = options["placement"]?.ToString() switch
        {
            "top-left" => (left, top), "top-right" => (right, top),
            "bottom-left" => (left, bottom), "bottom-right" => (right, bottom),
            "center" => ((left + right) / 2, (top + bottom) / 2),
            "custom" => (left + (right - left) * Dimension(options, "x", 0, 100, 100) / 100, top + (bottom - top) * Dimension(options, "y", 0, 100, 0) / 100),
            _ => (Math.Clamp(anchor.Left, left, right), Math.Clamp(anchor.Bottom + gap + height <= work.Bottom - margin ? anchor.Bottom + gap : anchor.Top - gap - height, top, bottom))
        };
        return new RectInt32(x, y, width, height);
    }

    public void Show(string word, JsonObject entry, Win32.RECT box)
    {
        Word = word;
        SavedCount = 0;
        var current = ++version;
        options = Options;
        var font = Dimension(options, "fontSize", 12, 24, 14);
        panel.Children.Clear();
        var phonetic = entry["phonetic"]?.ToString();
        var head = Ui.Row(8, Ui.Strong(word, font + 4)); if (phonetic is { Length: > 0 }) { var ph = Ui.Caption($"/{phonetic}/"); ph.VerticalAlignment = VerticalAlignment.Center; head.Children.Add(ph); }
        head.Children.Add(LearningViews.SpeakButton(word));
        panel.Children.Add(head);
        var meaning = string.Join("\n", (entry["translation"]?.ToString() ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Take(4));
        panel.Children.Add(Ui.Text(meaning.Length > 0 ? meaning : "离线词典暂未收录释义", font));
        var add = Ui.Button("加入单词本", "\uE710", () => { });
        add.Click += async (_, _) =>
        {
            var view = new SentenceView { Tag = "悬浮查词" };
            var ok = await view.Save(word, meaning.Split('\n')[0], "word", "未分类");
            ((StackPanel)add.Content).Children.OfType<TextBlock>().First().Text = ok ? "已加入" : "加入失败"; Motion.Pop(add);
        };
        var more = Ui.Link("全部", () => { Hide(); App.Shell?.OpenLookup(word); });
        var ask = AskCard.AskButton("讲解", () => { Hide(); AskCard.Open(word, "", box); });
        panel.Children.Add(Ui.Row(6, add, ask, more));
        Place(box);
        _ = AppendSaved();
        if (panel.ActualHeight > 0) DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => FitTo(panel.ActualHeight));

        async Task AppendSaved()
        {
            var rows = Ui.Stack(6);
            var count = await LearningViews.SavedSentences(rows, word, 3, () => IsOpen && current == version, font);
            if (count > 0 && IsOpen && current == version)
            {
                SavedCount = count;
                panel.Children.Insert(2, Ui.Stack(4, Ui.Strong("收藏原句"), rows));
            }
        }
    }

    // ShowUnknown 词典没收录、但像专有名词或缩写的词：提示一句，主操作是「✦ 问 AI」
    public void ShowUnknown(string word, Win32.RECT box)
    {
        Word = word;
        SavedCount = 0;
        ++version;
        options = Options;
        var font = Dimension(options, "fontSize", 12, 24, 14);
        panel.Children.Clear();
        panel.Children.Add(Ui.Row(8, Ui.Strong(word, font + 4), LearningViews.SpeakButton(word)));
        panel.Children.Add(Ui.Text("词典里没有这个词，可能是专有名词、缩写或新词。", font - 1, null, Ui.Secondary));
        var ask = AskCard.AskButton("问 AI", () => { Hide(); AskCard.Open(word, "", box); }, "用 AI 讲解：是什么、怎么用、区别…", accent: true);
        panel.Children.Add(ask);
        Place(box);
    }

    // Place 按设置的宽度放到单词 box 旁边，高度贴合内容
    private void Place(Win32.RECT box)
    {
        (_, work, scale) = Win32.MonitorAt(new Win32.POINT { X = box.Left, Y = box.Bottom });
        width = Math.Max(1, Math.Min((int)(Dimension(options, "width", 300, 900, 300) * scale), work.Width - (int)(24 * scale)));
        anchor = box;
        root.Measure(new Windows.Foundation.Size(width / scale, double.PositiveInfinity));
        ShowAt(Geometry(root.DesiredSize.Height + 12));
    }
}
