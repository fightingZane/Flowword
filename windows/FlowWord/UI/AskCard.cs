using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using FlowWord.Core;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;

namespace FlowWord.UI;

// AskCard 管理「AI 讲解」悬浮卡：没钉住的卡反复复用，钉住的保留（最多 3 张）；点外面收起没钉住且没在生成的卡。
// 入口：全局划词工具条、悬浮查词卡（含词典未收录的术语）、卡片里点词的查词浮层、重点表达卡；查词页用 Inline 内嵌
internal static class AskCard
{
    public const double CardWidth = 400;
    private static readonly List<(FloatingCard Card, AskView View)> cards = new();
    private static bool watching;

    public static AskView? Current => cards.LastOrDefault(item => item.Card.IsOpen).View;

    // Open 在 anchor（物理像素）旁打开讲解卡：beside 为真时放在参照窗口左右（从卡片里打开时不挡住原卡），否则放在下方
    public static void Open(string term, string context, Win32.RECT anchor, bool beside = false, DesktopLearningSource? source = null)
    {
        term = CleanTerm(term);
        if (term.Length == 0) return;
        Watch();
        var slot = cards.FirstOrDefault(item => !item.Card.Pinned);
        if (slot.Card is null)
        {
            if (cards.Count >= 4) { slot = cards[0]; cards.RemoveAt(0); cards.Add(slot); slot.Card.SetPinned(false); }
            else slot = Create();
        }
        slot.View.Open(term, context, source);
        slot.Card.Present(term, "AI 讲解", anchor, beside, CardWidth);
        if (AskPresets.Direct && AskPresets.Enabled.FirstOrDefault() is { } first) _ = slot.View.AskPreset(first);
    }

    // OpenFrom 从 host 所在的卡片里打开：放在那张卡旁边；host 在主窗口里时放在鼠标下方
    public static void OpenFrom(FrameworkElement host, string term, string context, DesktopLearningSource? source = null)
    {
        Win32.GetCursorPos(out var cursor);
        var hwnd = WindowOf(host);
        if (hwnd != IntPtr.Zero && hwnd != App.ShellHandle && Win32.GetWindowRect(hwnd, out var rect)) Open(term, context, rect, true, source);
        else Open(term, context, new Win32.RECT { Left = cursor.X, Top = cursor.Y, Right = cursor.X + 1, Bottom = cursor.Y + 1 }, false, source);
    }

    // Inline 查词页内嵌的讲解区：选项、输入框和回答直接排在页面里，不弹窗
    public static FrameworkElement Inline(string term, string context = "")
    {
        var view = new AskView(inline: true);
        view.Open(CleanTerm(term), context, null);
        return view.InlineElement!;
    }

    private static (FloatingCard Card, AskView View) Create()
    {
        var view = new AskView();
        var card = new FloatingCard(view, true, null, "讲解") { MaxHeightRatio = 0.6 };
        // 跟随规则（方便边生成边读）：新回答短于可见区时滚到底；长过可见区后把这条回答的开头停在顶部，不再往下追。
        // 你自己往上或往下翻过之后就不再自动滚动，下一次提问时恢复
        var follow = true; var target = -1d;
        card.Scroller.ViewChanged += (_, args) =>
        {
            if (args.IsIntermediate) return;
            var scroller = card.Scroller;
            follow = Math.Abs(scroller.VerticalOffset - target) < 24 || scroller.ScrollableHeight - scroller.VerticalOffset < 24;
        };
        view.Asked += host => { follow = true; Follow(host, true); };
        view.Streamed += host => { if (follow) Follow(host, false); };

        void Follow(FrameworkElement host, bool animate) => card.DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () =>
        {
            var scroller = card.Scroller;
            if (!card.IsOpen || scroller.Content is not UIElement content) return;
            scroller.UpdateLayout();
            double top;
            try { top = host.TransformToVisual(content).TransformPoint(new Windows.Foundation.Point(0, 0)).Y; }
            catch { return; }
            target = Math.Min(scroller.ScrollableHeight, Math.Max(0, top - 4));
            if (Math.Abs(scroller.VerticalOffset - target) > 1) scroller.ChangeView(null, target, null, !animate);
        });
        var slot = (card, view);
        cards.Add(slot);
        return slot;
    }

    private static void Watch()
    {
        if (watching) return;
        watching = true;
        InputWatcher.LeftDown += OnDown;
        InputWatcher.OtherDown += OnDown;
    }

    private static void OnDown(Win32.POINT point)
    {
        foreach (var (card, view) in cards.ToArray())
            if (card.IsOpen && !card.Pinned && !view.Busy && !card.Contains(point) && !Win32.IsOwn(Win32.RootAt(point))) card.Hide();
    }

    private static IntPtr WindowOf(FrameworkElement element)
    {
        try { return element.XamlRoot?.ContentIslandEnvironment?.AppWindowId is { } id ? Microsoft.UI.Win32Interop.GetWindowFromWindowId(id) : IntPtr.Zero; }
        catch { return IntPtr.Zero; }
    }

    public static string CleanTerm(string term) => AskPresets.Clip(term, AskPresets.MaxTerm).Trim(' ', '.', ',', ';', ':', '!', '?', '"', '\'', '“', '”', '‘', '’', '(', ')', '[', ']');

    // SentenceAround 从 text 里切出包含 word 的那一句（≤600 字），找不到且原文过长时返回空串
    public static string SentenceAround(string text, string word)
    {
        text = Regex.Replace(text ?? "", "\\s+", " ").Trim();
        if (text.Length <= AskPresets.MaxContext && (word.Length == 0 || text.Contains(word, StringComparison.OrdinalIgnoreCase))) return text;
        var at = word.Length > 0 ? text.IndexOf(word, StringComparison.OrdinalIgnoreCase) : -1;
        if (at < 0) return text.Length <= AskPresets.MaxContext ? text : "";
        var start = at; while (start > 0 && ".!?。！？".IndexOf(text[start - 1]) < 0) start--;
        var end = at + word.Length; while (end < text.Length && ".!?。！？".IndexOf(text[end]) < 0) end++;
        if (end < text.Length) end++;
        var sentence = text[start..end].Trim();
        if (sentence.Length <= AskPresets.MaxContext) return sentence;
        var from = Math.Max(0, at - start - 280);
        return sentence.Substring(from, Math.Min(AskPresets.MaxContext, sentence.Length - from)).Trim();
    }

    // Sparkle 讲解入口统一用的 ✦ 标记
    public static TextBlock Sparkle(double size = 13) => new() { Text = "✦", FontFamily = new FontFamily("Segoe UI Symbol"), FontSize = size, Foreground = Ui.Accent, VerticalAlignment = VerticalAlignment.Center };

    // AskButton 「✦ 讲解」按钮（工具条、悬浮查词卡、查词浮层）
    public static Button AskButton(string label, Action click, string tooltip = "用 AI 讲解这个词：是什么、怎么用、区别…", bool accent = false)
    {
        var text = new TextBlock { Text = label, VerticalAlignment = VerticalAlignment.Center };
        var sparkle = Sparkle(); if (accent) sparkle.Foreground = Ui.Res("TextOnAccentFillColorPrimaryBrush");
        var button = new Button { Content = Ui.Row(6, sparkle, text) };
        if (accent) button.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
        button.Click += (_, _) => click();
        ToolTipService.SetToolTip(button, tooltip); Ui.AutomationName(button, "AI " + label);
        return button;
    }

    // AskLink 「✦ 问 AI」文字链接（表达卡的工具行）
    public static HyperlinkButton AskLink(string label, Action click)
    {
        var link = new HyperlinkButton { Content = Ui.Row(4, Sparkle(11), new TextBlock { Text = label, FontSize = 12 }), Padding = new Thickness(4, 2, 4, 2) };
        link.Click += (_, _) => click();
        ToolTipService.SetToolTip(link, "用 AI 讲解这个表达"); Ui.AutomationName(link, "AI " + label);
        return link;
    }

    // —— 测试 ——
    public static void TestOpen(string term, string context, Win32.POINT at) => Open(term, context, new Win32.RECT { Left = at.X, Top = at.Y, Right = at.X + 1, Bottom = at.Y + 1 });
    public static void TestClose() { foreach (var (card, _) in cards) if (card.IsOpen) card.Dismiss(); }
    public static JsonObject TestState()
    {
        var open = cards.Where(item => item.Card.IsOpen).ToList();
        var state = new JsonObject { ["ok"] = true, ["open"] = open.Count, ["pinned"] = open.Count(item => item.Card.Pinned) };
        if (Current is { } view) foreach (var (key, value) in view.State()) state[key] = value?.DeepClone();
        return state;
    }
}

// AskView 讲解卡的内容：上方是原句与一问一答（回答逐字出现），底部固定常用问题、输入框和「加入单词本」。
// 在浮动卡里 Body 可滚动、Footer 固定在底部；inline 为真时整块嵌进查词页
internal sealed class AskView : ICardContent
{
    public StackPanel Body { get; } = new() { Spacing = 14 };
    public StackPanel Footer { get; } = new() { Spacing = 8 };
    public event Action? Changed;
    public event Action<FrameworkElement>? Streamed;
    public event Action<FrameworkElement>? Asked;
    public bool Editing => false;
    public bool Busy => turns.Any(turn => turn.Status is "waiting" or "streaming");
    public FrameworkElement? InlineElement { get; }

    private readonly bool inline;
    private readonly List<Turn> turns = new();
    private readonly WrapPanel chips = new() { LineSpacing = 6 };
    private readonly TextBox input = new() { PlaceholderText = "问点别的，回车发送…", MinHeight = 32 };
    private readonly Button send = new() { Padding = new Thickness(10, 6, 10, 6), VerticalAlignment = VerticalAlignment.Stretch };
    private readonly Button save = new() { Padding = new Thickness(8, 4, 10, 4) };
    private readonly TextBlock note = Ui.Caption("");
    private string term = "", context = "";
    private DesktopLearningSource? source;
    private Task<AskReadiness>? readiness;
    private CancellationTokenSource? flight;
    private int askVersion, openVersion;
    private bool saved;

    private sealed class Turn
    {
        public string Label = "", Question = "";
        public string? PresetId;
        public bool Custom, Cached, Fresh;
        public string Status = "waiting", Text = "", Summary = "", Error = "", Code = "", Notice = "";
        public int Updates;
        public readonly MarkdownView Markdown = new() { FontSize = 14 };
        public readonly StackPanel Host = new() { Spacing = 8 };
    }

    public AskView(bool inline = false)
    {
        this.inline = inline;
        Ui.AutomationName(input, "向 AI 提问");
        input.KeyDown += (_, args) =>
        {
            if (args.Key != Windows.System.VirtualKey.Enter) return;
            args.Handled = true; Submit();
        };
        send.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
        send.Click += (_, _) => { if (Busy) Stop(); else Submit(); };
        save.Click += async (_, _) => await Save();
        note.TextTrimming = TextTrimming.CharacterEllipsis; note.TextWrapping = TextWrapping.NoWrap; note.VerticalAlignment = VerticalAlignment.Center;
        Body.KeyDown += OnKey; Footer.KeyDown += OnKey;
        BuildFooter();
        if (inline)
        {
            var caption = Ui.Caption("是什么、怎么用、区别…点一个，或直接输入问题"); caption.VerticalAlignment = VerticalAlignment.Center;
            var title = Ui.Row(8, AskCard.Sparkle(16), Ui.Strong("AI 讲解", 15), caption);
            InlineElement = Ui.Card(Ui.Stack(12, title, Footer, Body), 16);
        }
    }

    // Open 换成讲解 value：清空问答，原句 sentence 作语境（可为空）
    public void Open(string value, string sentence, DesktopLearningSource? from)
    {
        Cancel();
        term = value; context = AskPresets.Clip(sentence, AskPresets.MaxContext); source = from;
        turns.Clear(); saved = false; input.Text = "";
        openVersion++;
        readiness = AskClient.Check();
        _ = RefreshNote(openVersion);
        Render();
    }

    public Task AskPreset(AskPresets.Preset preset)
    {
        var asked = turns.LastOrDefault(turn => turn.PresetId == preset.Id && turn.Status == "done");
        if (asked is not null) { BringIntoView(asked); Motion.Pop(asked.Host); return Task.CompletedTask; }
        return Ask(new Turn { Label = preset.Label, Question = AskPresets.Fill(preset.Prompt, term, context), PresetId = preset.Id });
    }

    public Task AskCustom(string question) => Ask(new Turn { Label = AskPresets.Clip(question, 80), Question = AskPresets.Clip(question, AskPresets.MaxPrompt), Custom = true });

    private void Submit()
    {
        var text = input.Text.Trim();
        if (text.Length == 0) { input.Focus(FocusState.Programmatic); return; }
        input.Text = "";
        _ = AskCustom(text);
    }

    public void Stop()
    {
        flight?.Cancel();
        askVersion++;
        foreach (var turn in turns.Where(turn => turn.Status is "waiting" or "streaming")) { turn.Status = "stopped"; RenderTurn(turn); }
        RefreshComposer(); Changed?.Invoke();
    }

    // Cancel 卡片关闭或换词时撤销正在进行的讲解
    public void Cancel()
    {
        if (Busy) Stop();
        flight?.Cancel();
        askVersion++;
    }

    private async Task Ask(Turn turn, bool reuse = false)
    {
        if (Busy) Stop();
        var version = ++askVersion;
        var opened = openVersion;
        var cancel = flight = new CancellationTokenSource();
        turn.Status = "waiting"; turn.Text = ""; turn.Error = ""; turn.Code = ""; turn.Updates = 0; turn.Cached = false;
        turn.Markdown.Update("", false);
        if (!reuse)
        {
            turns.Add(turn);
            Body.Children.Add(turn.Host);
            Motion.Enter([turn.Host], 8, 0, 220);
        }
        RenderTurn(turn); RefreshComposer();
        Asked?.Invoke(turn.Host); Changed?.Invoke();
        if (inline) BringIntoView(turn);

        var ready = await (readiness ??= AskClient.Check());
        if (version != askVersion || opened != openVersion) return;
        if (!ready.Ready)
        {
            turn.Status = "error"; turn.Code = ready.Code; turn.Error = ready.Message;
            RenderTurn(turn); RefreshComposer(); Changed?.Invoke(); return;
        }
        var history = turns.Where(item => item != turn && item.Status == "done").TakeLast(2).Select(item => new AskTurn(item.Question, AskPresets.Clip(item.Text, 1200))).ToList();
        var request = new AskRequest(term, context, turn.Question, history, AskPresets.Length, turn.Fresh);
        var result = await AskClient.Ask(request, text =>
        {
            if (version != askVersion) return;
            var first = turn.Status == "waiting";
            turn.Status = "streaming"; turn.Text = text; turn.Updates++;
            if (first) RenderTurn(turn);
            turn.Markdown.Update(text, true);
            Streamed?.Invoke(turn.Host);
        }, cancel.Token);
        if (version != askVersion || opened != openVersion) return;
        if (result.Ok)
        {
            turn.Status = "done"; turn.Text = result.Answer; turn.Cached = result.Cached;
            turn.Summary = result.Summary.Length > 0 ? result.Summary : AskClient.SummaryOf(result.Answer);
            turn.Markdown.Update(result.Answer, false);
        }
        else if (result.Cancelled) turn.Status = "stopped";
        else { turn.Status = "error"; turn.Code = result.Code; turn.Error = result.Error; }
        turn.Fresh = false;
        RenderTurn(turn); RefreshComposer(); Changed?.Invoke(); Streamed?.Invoke(turn.Host);
    }

    // —— 排版 ——
    public void Render()
    {
        Body.Children.Clear();
        if (!inline) Body.Children.Add(ContextRow());
        foreach (var turn in turns) { turn.Markdown.Rebuild(); RenderTurn(turn); Body.Children.Add(turn.Host); }
        RefreshComposer();
        Changed?.Invoke();
    }

    // ContextRow 卡片顶部：朗读这个词，并显示一并发给 AI 的原句
    private FrameworkElement ContextRow()
    {
        var grid = new Grid { ColumnSpacing = 4 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var speak = LearningViews.SpeakButton(term); speak.VerticalAlignment = VerticalAlignment.Top; speak.Margin = new Thickness(-8, -4, 0, 0);
        grid.Children.Add(speak);
        var quote = context.Length > 0 ? Ui.Text("“" + context + "”", 13, null, Ui.Secondary) : Ui.Text("没有带原句，按最常见的意思讲解", 13, null, Ui.Tertiary);
        quote.MaxLines = 2; quote.TextTrimming = TextTrimming.CharacterEllipsis; quote.VerticalAlignment = VerticalAlignment.Center;
        if (context.Length > 0) ToolTipService.SetToolTip(quote, context);
        Grid.SetColumn(quote, 1); grid.Children.Add(quote);
        return grid;
    }

    private void RenderTurn(Turn turn)
    {
        turn.Host.Children.Clear();
        if (turns.IndexOf(turn) > 0) turn.Host.Children.Add(new Border { Height = 1, Background = Ui.CardStroke, Margin = new Thickness(0, 0, 0, 4) });
        var bar = new Border { Width = 3, CornerRadius = new CornerRadius(1.5), Background = Ui.Res("AccentFillColorDefaultBrush"), Margin = new Thickness(0, 2, 0, 2) };
        var label = Ui.Text(turn.Label, 13, FontWeights.SemiBold, Ui.Accent); label.MaxLines = 2; label.TextTrimming = TextTrimming.CharacterEllipsis;
        var head = new Grid { ColumnSpacing = 8 };
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        head.Children.Add(bar); Grid.SetColumn(label, 1); head.Children.Add(label);
        turn.Host.Children.Add(head);

        if (turn.Status == "waiting")
        {
            var label2 = readiness is { IsCompletedSuccessfully: true } ? readiness.Result : null;
            var hint = label2 is { Ready: true, Streaming: false } ? "本机 CLI 不能逐字显示，一般要 5–20 秒…" : $"正在问 {(label2?.Label is { Length: > 0 } name ? name : "AI")}…";
            turn.Host.Children.Add(Ui.Stack(6, LearningViews.Skeleton(2), Ui.Caption(hint)));
            return;
        }
        if (turn.Text.Length > 0) turn.Host.Children.Add(turn.Markdown.Root);
        if (turn.Status == "error")
        {
            var info = new InfoBar { IsOpen = true, IsClosable = false, Severity = turn.Code is "offline" or "unsupported" or "unconfigured" or "unauthorized" or "missing" ? InfoBarSeverity.Informational : InfoBarSeverity.Warning, Message = turn.Error };
            if (Remedy(turn) is { } action) info.ActionButton = action;
            turn.Host.Children.Add(info);
            return;
        }
        if (turn.Status == "streaming") return;
        var tools = Ui.Row(2);
        if (turn.Status == "stopped") tools.Children.Add(Small(Ui.Caption("已停止")));
        if (turn.Text.Length > 0)
        {
            HyperlinkButton? copy = null;
            copy = Ui.Link("复制", () => { ClipboardGrab.WriteText(turn.Text); copy!.Content = "已复制"; Motion.Pop(copy); });
            tools.Children.Add(Small(copy));
        }
        tools.Children.Add(Small(Ui.Link(turn.Status == "stopped" ? "重新生成" : "换个说法", () => { turn.Fresh = true; _ = Ask(turn, reuse: true); })));
        if (turn.Custom && turn.Status == "done" && turn.Notice.Length == 0)
            tools.Children.Add(Small(Ui.Link("☆ 存为选项", async () =>
            {
                var name = await AskPresets.SaveQuestion(turn.Question, term);
                turn.Notice = name is null ? "常用问题已满 8 个，先到设置里删掉一个" : $"已存为常用问题「{name}」";
                RenderTurn(turn); RefreshComposer();
            })));
        if (turn.Notice.Length > 0) tools.Children.Add(Small(Ui.Caption(turn.Notice)));
        if (turn.Cached) tools.Children.Add(Small(Ui.Caption("· 本机缓存")));
        turn.Host.Children.Add(tools);
        Changed?.Invoke();

        static FrameworkElement Small(FrameworkElement element)
        {
            element.VerticalAlignment = VerticalAlignment.Center;
            if (element is HyperlinkButton link) link.FontSize = 12;
            if (element is TextBlock text) text.Margin = new Thickness(4, 0, 4, 0);
            return element;
        }
    }

    // Remedy 用不了时的一键补救：开启联网、去设置模型或重试
    private Button? Remedy(Turn turn)
    {
        switch (turn.Code)
        {
            case "offline":
                return Ui.Button("开启联网", null, async () =>
                {
                    await App.Settings.Set("flowword.onlineTranslation.v1", true);
                    App.Engine.Broadcast(new JsonObject { ["storage"] = new JsonObject { ["flowword.onlineTranslation.v1"] = true } }, App.Settings);
                    readiness = AskClient.Check(); _ = RefreshNote(openVersion);
                    _ = Ask(turn, reuse: true);
                });
            case "unsupported" or "unconfigured" or "unauthorized":
                return Ui.Button("去设置模型", null, () => App.Shell?.Open("settings", "model"));
            case "missing" or "invalid" or "cancelled": return null;
            default: return Ui.Button("重试", null, () => _ = Ask(turn, reuse: true));
        }
    }

    // —— 底部：常用问题、输入框、加入单词本 ——
    private void BuildFooter()
    {
        var row = new Grid { ColumnSpacing = 6 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.Children.Add(input); Grid.SetColumn(send, 1); row.Children.Add(send);
        Footer.Children.Add(chips);
        Footer.Children.Add(row);
        var line = new Grid { ColumnSpacing = 10 };
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        if (!inline) line.Children.Add(save);
        Grid.SetColumn(note, 1); line.Children.Add(note);
        var edit = Ui.IconButton("", "编辑常用问题", () => App.Shell?.Open("settings", "explain"), 13);
        edit.Padding = new Thickness(7, 6, 7, 6);
        Grid.SetColumn(edit, 2); line.Children.Add(edit);
        Footer.Children.Add(line);
        Ui.AutomationName(save, "把这个词加入单词本");
    }

    private void RefreshComposer()
    {
        chips.Children.Clear();
        var index = 0;
        foreach (var preset in AskPresets.Enabled)
        {
            var asked = turns.Any(turn => turn.PresetId == preset.Id && turn.Status is "done" or "streaming" or "waiting");
            // 问过的选项用品牌蓝描边与加粗文字标出（不加图标，宽度不变，5 个选项保持一行）
            var label = Ui.Text(preset.Label, 13, asked ? FontWeights.SemiBold : null, asked ? Ui.Accent : null, wrap: false);
            var chip = new Button
            {
                Content = label,
                Padding = new Thickness(10, 3, 10, 4), MinHeight = 0, CornerRadius = new CornerRadius(13), Margin = new Thickness(0, 0, 6, 0),
            };
            if (asked) { chip.BorderBrush = Ui.Res("AccentFillColorDefaultBrush"); chip.BorderThickness = new Thickness(1.5); }
            ToolTipService.SetToolTip(chip, (++index <= 9 ? $"{index} · " : "") + AskPresets.Fill(preset.Prompt, term, context));
            Ui.AutomationName(chip, "问 AI：" + preset.Label);
            chip.Click += (_, _) => _ = AskPreset(preset);
            chips.Children.Add(chip);
        }

        send.Content = Ui.Icon(Busy ? "" : "", 14);
        ToolTipService.SetToolTip(send, Busy ? "停止生成" : "发送（回车）");
        Ui.AutomationName(send, Busy ? "停止生成" : "发送问题");
        input.PlaceholderText = turns.Any(turn => turn.Status == "done") ? "接着问，比如「和…比有什么不同」" : "问点别的，回车发送…";

        save.Content = Ui.Row(6, Ui.Icon(saved ? "" : "", 14, saved ? Ui.Accent : null), Ui.Text(saved ? "已加入" : "加入单词本", 13, null, null, false));
        save.IsEnabled = !saved && term.Length > 0;
    }

    private async Task RefreshNote(int version)
    {
        var parts = context.Length > 0 ? "词、所在句和问题" : "词和问题";
        note.Text = $"发送：{parts}";
        if (readiness is null) return;
        var ready = await readiness;
        if (version != openVersion) return;
        note.Text = ready.Ready ? $"发送：{parts} · {ready.Label}" : $"发送：{parts}";
        ToolTipService.SetToolTip(note, ready.Ready ? $"只发送这个词{(context.Length > 0 ? "、所在的那句话" : "")}和你的问题，用的是「翻译服务」里配置的 {ready.Label}" : ready.Message);
    }

    private async Task Save()
    {
        var meaning = turns.Where(turn => turn.Status == "done" && turn.Summary.Length > 0).Select(turn => turn.Summary).FirstOrDefault();
        if (meaning is null)
        {
            var entry = term.Contains(' ') ? App.Dictionary.Lookup(term) : WordLookup.Find(term).Entry;
            meaning = (entry?["translation"]?.ToString() ?? "").Split('\n').FirstOrDefault()?.Trim() ?? "";
        }
        var now = DateTimeOffset.Now.ToUnixTimeMilliseconds();
        var contexts = source is not null && context.Length > 0 ? new JsonArray(source.Context(context)) : new JsonArray();
        var item = new JsonObject
        {
            ["id"] = "", ["kind"] = term.Contains(' ') ? "phrase" : "word", ["text"] = term, ["lemma"] = term, ["translation"] = meaning, ["partOfSpeech"] = "未分类",
            ["tags"] = new JsonArray("AI 讲解"), ["examTags"] = new JsonArray(), ["contexts"] = contexts, ["createdAt"] = now, ["updatedAt"] = now,
        };
        save.IsEnabled = false;
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_SAVE", ["entry"] = item, ["autoExamTags"] = true });
        saved = result["ok"]?.GetValue<bool>() == true;
        RefreshComposer();
        if (saved) { Motion.Pop(save); note.Text = "已加入单词本" + (meaning.Length > 0 ? "：" + meaning : ""); }
        else note.Text = result["error"]?.ToString() ?? "收藏失败，请重试";
    }

    // OnKey 卡片有焦点（且不在输入框里）时按 1–9 直接点对应的常用问题
    private void OnKey(object sender, KeyRoutedEventArgs args)
    {
        if (args.OriginalSource is TextBox) return;
        var number = (int)args.Key - (int)Windows.System.VirtualKey.Number1;
        if (number is < 0 or > 8) number = (int)args.Key - (int)Windows.System.VirtualKey.NumberPad1;
        var presets = AskPresets.Enabled;
        if (number < 0 || number >= presets.Count) return;
        args.Handled = true;
        _ = AskPreset(presets[number]);
    }

    private void BringIntoView(Turn turn) =>
        turn.Host.DispatcherQueue?.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => turn.Host.StartBringIntoView(new BringIntoViewOptions { VerticalAlignmentRatio = 0, AnimationDesired = true }));

    // State 测试用：当前词与每一轮问答的状态
    public JsonObject State() => new()
    {
        ["term"] = term, ["context"] = context, ["saved"] = saved,
        ["chips"] = new JsonArray(AskPresets.Enabled.Select(preset => (JsonNode)preset.Label).ToArray()),
        ["turns"] = new JsonArray(turns.Select(turn => (JsonNode)new JsonObject { ["label"] = turn.Label, ["question"] = turn.Question, ["status"] = turn.Status, ["text"] = turn.Text, ["summary"] = turn.Summary, ["updates"] = turn.Updates, ["cached"] = turn.Cached, ["code"] = turn.Code, ["error"] = turn.Error }).ToArray()),
    };

    // TestAsk 测试用：按选项编号点选项，或输入问题发送
    public Task TestAsk(string? presetId, string? question)
    {
        if (question is { Length: > 0 }) return AskCustom(question);
        var preset = AskPresets.Enabled.FirstOrDefault(item => item.Id == presetId) ?? AskPresets.Enabled.FirstOrDefault();
        return preset is null ? Task.CompletedTask : AskPreset(preset);
    }
}
