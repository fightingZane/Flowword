using System.Text.Json.Nodes;
using FlowWord.Core;
using System.Text.RegularExpressions;
using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.Foundation;
using Windows.Media.Playback;
using Windows.Media.SpeechSynthesis;

namespace FlowWord.UI;

// WrapPanel 自动换行排列子元素，用于带旁注的原句
internal sealed class WrapPanel : Panel
{
    public double LineSpacing { get; set; } = 6;

    protected override Size MeasureOverride(Size available)
    {
        double x = 0, y = 0, line = 0, width = 0;
        foreach (var child in Children)
        {
            child.Measure(new Size(available.Width, double.PositiveInfinity));
            var size = child.DesiredSize;
            if (x > 0 && x + size.Width > available.Width) { y += line + LineSpacing; x = 0; line = 0; }
            x += size.Width; line = Math.Max(line, size.Height); width = Math.Max(width, x);
        }
        return new Size(double.IsInfinity(available.Width) ? width : Math.Min(width, available.Width), y + line);
    }

    protected override Size ArrangeOverride(Size final)
    {
        double x = 0, y = 0, line = 0;
        foreach (var child in Children)
        {
            var size = child.DesiredSize;
            if (x > 0 && x + size.Width > final.Width) { y += line + LineSpacing; x = 0; line = 0; }
            child.Arrange(new Rect(x, y, size.Width, size.Height));
            x += size.Width; line = Math.Max(line, size.Height);
        }
        return final;
    }
}

// Mark 是原句里要标注的表达：原文、释义与掌握状态（new / saved / known / unknown）
internal sealed record Mark(string Text, string Meaning, string State);

// LearningViews 构建原生版的学习内容：带行间旁注的原句、表达卡、朗读，与扩展里的样式规则一致
internal static partial class LearningViews
{
    // 按深浅主题提供高对比度高亮色（与底色对比度均 ≥ 4.5:1）
    private static Brush MarkBrush => new SolidColorBrush(Ui.Hex(Theme.EffectiveDark ? "#F2C94C" : "#B57800"));
    private static Brush UnknownBrush => new SolidColorBrush(Ui.Hex(Theme.EffectiveDark ? "#FF8A93" : "#C42B1C"));
    private static Brush KnownBrush => new SolidColorBrush(Ui.Hex(Theme.EffectiveDark ? "#6CCB5F" : "#0F7B0F"));

    // ShortGloss 把完整释义压成旁注：只取第一个义项，去掉词性与括号，最多 7 个字
    public static string ShortGloss(string meaning)
    {
        var plain = Regex.Replace(meaning ?? "", "[（(][^）)]*[）)]", "");
        plain = Regex.Replace(plain, "^\\s*(?:[a-z]{1,5}\\.\\s*|[\\u4e00-\\u9fff]{1,4}[：:]\\s*)", "", RegexOptions.IgnoreCase);
        var first = Regex.Split(plain, "[；;，,、/\\n]")[0].Trim();
        return first.Length > 7 ? first[..7] + "…" : first;
    }

    // MarkRanges 在原句中找出不重叠的完整表达位置，大小写不敏感且要求词边界，找不到的表达忽略
    public static List<(int Start, int End, Mark Mark)> MarkRanges(string text, IEnumerable<Mark> marks)
    {
        var ranges = new List<(int Start, int End, Mark Mark)>();
        foreach (var mark in marks)
        {
            var body = Regex.Replace(Regex.Escape(mark.Text.Trim()), "(\\\\ )+|\\s+", "\\s+");
            if (body.Length == 0) continue;
            var match = Regex.Match(text, "(?<![A-Za-z])" + body + "(?![A-Za-z])", RegexOptions.IgnoreCase);
            if (!match.Success) continue;
            var (start, end) = (match.Index, match.Index + match.Length);
            if (!ranges.Any(range => start < range.End && end > range.Start)) ranges.Add((start, end, mark));
        }
        return ranges.OrderBy(range => range.Start).ToList();
    }

    // Sentence 构建带旁注的原句：标注的表达下方显示中文旁注，点表达调 onPick，点其他单词调 onWord（可为空）
    public static WrapPanel Sentence(string text, IEnumerable<Mark> marks, double size, Action<string>? onPick, Action<string>? onWord, string? active = null)
    {
        var panel = new WrapPanel { LineSpacing = 4 };
        var ranges = MarkRanges(text, marks);
        var cursor = 0;
        foreach (var (start, end, mark) in ranges)
        {
            if (start > cursor) Plain(panel, text[cursor..start], size, onWord);
            var spaceAfter = end < text.Length && char.IsWhiteSpace(text[end]);
            panel.Children.Add(MarkElement(text[start..end], mark, size, onPick, spaceAfter, mark.Text == active));
            cursor = end;
        }
        if (cursor < text.Length) Plain(panel, text[cursor..], size, onWord);
        return panel;
    }

    private static void Plain(WrapPanel panel, string segment, double size, Action<string>? onWord)
    {
        foreach (Match part in Regex.Matches(segment, "\\S+|\\s+"))
        {
            if (string.IsNullOrWhiteSpace(part.Value)) { if (panel.Children.LastOrDefault() is FrameworkElement last) last.Margin = new Thickness(0, 0, size * 0.32, 0); continue; }
            var word = Ui.Text(part.Value, size, FontWeights.SemiBold, wrap: false);
            var clean = Regex.Match(part.Value, "[A-Za-z]+(?:[-'’][A-Za-z]+)*").Value;
            if (onWord is not null && clean.Length > 0)
            {
                word.PointerEntered += (_, _) => word.Foreground = Ui.Accent;
                word.PointerExited += (_, _) => word.ClearValue(TextBlock.ForegroundProperty);
                word.Tapped += (_, _) => onWord(clean);
                ToolTipService.SetToolTip(word, "查义 " + clean);
            }
            panel.Children.Add(word);
        }
    }

    private static FrameworkElement MarkElement(string text, Mark mark, double size, Action<string>? onPick, bool spaceAfter, bool active)
    {
        var line = mark.State == "known" ? new SolidColorBrush(Colors.Transparent) : mark.State == "unknown" ? UnknownBrush : mark.State == "saved" ? Ui.Accent : MarkBrush;
        var word = new Border { Child = Ui.Text(text, size, FontWeights.SemiBold, wrap: false), BorderBrush = line, BorderThickness = new Thickness(0, 0, 0, 2.5), Padding = new Thickness(1, 0, 1, 0), CornerRadius = new CornerRadius(2), Background = active ? Ui.Subtle : null };
        var gloss = Ui.Text(ShortGloss(mark.Meaning), Math.Max(12, size * 0.58), null, mark.State == "unknown" ? UnknownBrush : Ui.Secondary, wrap: false);
        gloss.HorizontalAlignment = HorizontalAlignment.Center;
        var stack = new StackPanel { Spacing = 1, Margin = new Thickness(0, 0, spaceAfter ? size * 0.32 : 0, 0) };
        stack.Children.Add(word); stack.Children.Add(gloss);
        ToolTipService.SetToolTip(stack, mark.Meaning);
        if (onPick is not null) stack.Tapped += (_, _) => onPick(mark.Text);
        return stack;
    }

    // ExpressionCard 表达卡：标题行只放朗读与加入，释义占满整行，下方一行是用法说明与认识 / 不认识
    public static Grid ExpressionCard(JsonObject expression, string state, bool saved, Func<Task<bool>> onAdd, Action? onAsk = null)
    {
        var text = expression["text"]?.ToString() ?? ""; var meaning = expression["meaning"]?.ToString() ?? ""; var kind = expression["partOfSpeech"]?.ToString() ?? ""; var reason = expression["reason"]?.ToString() ?? "";
        var title = new Grid { ColumnSpacing = 6 };
        title.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        title.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        title.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var heading = Ui.Row(8, Ui.Strong(text, 15), Ui.Caption(kind)); title.Children.Add(heading);
        var speak = SpeakButton(text); Grid.SetColumn(speak, 1); title.Children.Add(speak);
        var add = new Button { Padding = new Thickness(8, 4, 10, 4) };
        void Render(bool done) { add.Content = Ui.Row(6, Ui.Icon(done ? "" : "", 14, done ? Ui.Accent : null), Ui.Text(done ? "已加入" : "加入", 13)); }
        Render(saved);
        Ui.AutomationName(add, "加入单词本 " + text);
        add.Click += async (_, _) => { add.IsEnabled = false; if (await onAdd()) { Render(true); Motion.Pop(add); } add.IsEnabled = true; };
        Grid.SetColumn(add, 2); title.Children.Add(add);
        var reasonText = Ui.Body2(reason); reasonText.Visibility = Visibility.Collapsed;
        var tools = Ui.Row(2);
        if (reason.Length > 0) { var usage = Ui.Link("用法说明", () => reasonText.Visibility = reasonText.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible); usage.FontSize = 12; tools.Children.Add(usage); }
        foreach (var (label, value) in new[] { ("认识", "known"), ("不认识", "unknown") })
        {
            var feedback = Ui.Link(label, async () => { await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_KNOWLEDGE_SET", ["text"] = text, ["knowledge"] = value }); App.Shell?.Notice($"已记为「{label}」，只影响推荐顺序", false); });
            feedback.FontSize = 12; tools.Children.Add(feedback);
        }
        if (onAsk is not null) tools.Children.Add(AskCard.AskLink("问 AI", onAsk));
        var stripe = new Border { Width = 3, CornerRadius = new CornerRadius(2), Background = state == "saved" ? Ui.Accent : state == "unknown" ? UnknownBrush : state == "known" ? KnownBrush : Ui.Subtle, Margin = new Thickness(0, 4, 10, 4) };
        var body = Ui.Stack(2, title, Ui.Text(meaning, 14), tools, reasonText);
        var grid = new Grid(); grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.Children.Add(stripe); Grid.SetColumn(body, 1); grid.Children.Add(body);
        return Ui.LiftCard(grid, new Thickness(8, 8, 10, 6));
    }

    // Skeleton 等待时的占位灰条，lines 为行数
    public static StackPanel Skeleton(int lines = 2)
    {
        var panel = Ui.Stack(8);
        for (var i = 0; i < lines; i++) panel.Children.Add(new Border { Height = 12, CornerRadius = new CornerRadius(4), Background = Ui.Subtle, HorizontalAlignment = HorizontalAlignment.Left, Width = i == lines - 1 && lines > 1 ? 180 : 300 });
        var bar = new ProgressBar { IsIndeterminate = true, Margin = new Thickness(0, 2, 0, 0) }; panel.Children.Add(bar);
        return panel;
    }
}

// Speech 用 Windows 自带语音按指定口音朗读（优先 OneCore 语音，未安装时自动回退到系统 SAPI5 桌面语音），均缺少时提示安装
internal static class Speech
{
    private static readonly MediaPlayer player = new();
    private static SpeechSynthesizer? synthesizer;
    private static object? sapiVoice;
    private static readonly SemaphoreSlim gate = new(1, 1);
    private static int request;

    public static string[] SapiLanguages()
    {
        var result = new List<string>();
        foreach (var (lcid, tag) in new[] { ("409", "en-US"), ("809", "en-GB") })
            if (FindSapiToken(lcid) is not null) result.Add(tag);
        return [.. result];
    }

    private static object? EnsureSapi()
    {
        if (sapiVoice is not null) return sapiVoice;
        var type = Type.GetTypeFromProgID("SAPI.SpVoice");
        return type is null ? null : sapiVoice = Activator.CreateInstance(type);
    }

    private static object? FindSapiToken(string lcid)
    {
        try
        {
            var sp = EnsureSapi(); if (sp is null) return null;
            var tokens = sp.GetType().InvokeMember("GetVoices", System.Reflection.BindingFlags.InvokeMethod, null, sp, [$"Language={lcid}"]);
            if (tokens is null) return null;
            var count = Convert.ToInt32(tokens.GetType().InvokeMember("Count", System.Reflection.BindingFlags.GetProperty, null, tokens, null));
            return count > 0 ? tokens.GetType().InvokeMember("Item", System.Reflection.BindingFlags.InvokeMethod, null, tokens, [0]) : null;
        }
        catch { return null; }
    }

    public static async void Speak(string text, bool british = false, string? language = null)
    {
        var current = ++request;
        await gate.WaitAsync();
        try
        {
            if (current != request) return;
            var clipped = text.Length > 1500 ? text[..1500] : text;
            synthesizer ??= new SpeechSynthesizer();
            var nonEnglish = LearningLanguages.Known(language) && language != "en";
            var tag = nonEnglish ? language! : british ? "en-GB" : "en-US";
            var voice = SpeechSynthesizer.AllVoices.FirstOrDefault(item => item.Language.Equals(tag, StringComparison.OrdinalIgnoreCase) ||
                (nonEnglish && item.Language.StartsWith(tag + "-", StringComparison.OrdinalIgnoreCase)));
            if (voice is not null)
            {
                try { sapiVoice?.GetType().InvokeMember("Speak", System.Reflection.BindingFlags.InvokeMethod, null, sapiVoice, ["", 3]); } catch { }
                synthesizer.Voice = voice; synthesizer.Options.SpeakingRate = 0.9;
                var stream = await synthesizer.SynthesizeTextToStreamAsync(clipped);
                if (current != request) { stream.Dispose(); return; }
                player.Source = Windows.Media.Core.MediaSource.CreateFromStream(stream, stream.ContentType);
                player.Play();
                return;
            }
            if (nonEnglish)
            {
                var notice = "没有安装 " + LearningLanguages.Find(language).Name + " 语音，可在 Windows 设置里添加";
                App.Shell?.Notice(notice, true); App.Host.Balloon("没有安装所选朗读语音", notice);
                return;
            }
            var lcid = british ? "809" : "409";
            if (FindSapiToken(lcid) is { } token && EnsureSapi() is { } sp)
            {
                player.Pause();
                sp.GetType().InvokeMember("Voice", System.Reflection.BindingFlags.SetProperty, null, sp, [token]);
                sp.GetType().InvokeMember("Rate", System.Reflection.BindingFlags.SetProperty, null, sp, [-1]);
                sp.GetType().InvokeMember("Speak", System.Reflection.BindingFlags.InvokeMethod, null, sp, [clipped, 3]);
                return;
            }
            var message = $"请在 Windows 设置 → 时间和语言 → 语音 中添加{(british ? "英国" : "美国")}英语语音。";
            App.Shell?.Notice(message, true); App.Host.Balloon("没有安装所选朗读语音", message);
        }
        catch (Exception error) { App.Shell?.Notice("朗读不可用：" + error.Message, true); }
        finally { gate.Release(); }
    }
}
