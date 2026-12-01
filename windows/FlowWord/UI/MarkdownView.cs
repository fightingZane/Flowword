using System.Text;
using System.Text.RegularExpressions;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Documents;
using Microsoft.UI.Xaml.Media;
using Windows.UI.Text;

namespace FlowWord.UI;

// MarkdownView 把 AI 回答里有限的 Markdown 排成原生控件：「一句话：」摘要条、标题、段落、加粗 / 斜体 / 行内代码、
// 有序与无序列表、表格、引用和代码块；链接只留文字，图片与 HTML 不显示。
// 流式生成时每次传入完整文本，只重建发生变化的块；没闭合的 ** 和 ` 按已闭合显示（不会闪出符号），末尾带闪烁光标
internal sealed class MarkdownView
{
    public StackPanel Root { get; } = new() { Spacing = 8 };
    public double FontSize { get; set; } = 14;
    private readonly List<(string Key, FrameworkElement Element, Paragraph? Tail)> rendered = new();
    private string text = "";
    private bool streaming;
    private Run? caret;
    private Paragraph? caretHost;
    private TextBlock? caretBlock;
    private DispatcherTimer? blink;
    private bool caretOn;

    private static readonly FontFamily Mono = new("Cascadia Mono, Consolas, Courier New");
    private static readonly Regex ListLine = new("^(\\s*)([-*•+]|\\d{1,2}[.)、])\\s+(.*)$");

    private sealed record Block(string Kind, List<string> Lines);

    public string Text => text;

    // Update 用 value 的完整文本重排；live 为真表示还在生成，末尾显示光标
    public void Update(string value, bool live)
    {
        text = value; streaming = live;
        Apply();
    }

    // Rebuild 主题变化后整段重排，换上新颜色
    public void Rebuild()
    {
        RemoveCaret(); rendered.Clear(); Root.Children.Clear();
        Apply();
    }

    private void Apply()
    {
        RemoveCaret();
        var blocks = Parse(text);
        var keep = 0;
        while (keep < blocks.Count && keep < rendered.Count && rendered[keep].Key == Key(blocks[keep])) keep++;
        for (var i = rendered.Count - 1; i >= keep; i--) { Root.Children.Remove(rendered[i].Element); rendered.RemoveAt(i); }
        for (var i = keep; i < blocks.Count; i++)
        {
            var (element, tail) = Render(blocks[i]);
            Root.Children.Add(element);
            rendered.Add((Key(blocks[i]), element, tail));
        }
        if (streaming && rendered.Count > 0) AddCaret(); else StopBlink();
    }

    private static string Key(Block block) => block.Kind + "\u0001" + string.Join("\n", block.Lines);

    // —— 光标 ——
    private void AddCaret()
    {
        var tail = rendered[^1].Tail;
        if (tail is not null)
        {
            caret = new Run { Text = "▍", Foreground = Ui.Accent };
            tail.Inlines.Add(caret); caretHost = tail;
        }
        else
        {
            caretBlock = new TextBlock { Text = "▍", Foreground = Ui.Accent, FontSize = FontSize };
            Root.Children.Add(caretBlock);
        }
        caretOn = true;
        if (blink is null)
        {
            blink = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(520) };
            blink.Tick += (_, _) =>
            {
                caretOn = !caretOn;
                var brush = caretOn ? Ui.Accent : new SolidColorBrush(Microsoft.UI.Colors.Transparent);
                if (caret is not null) caret.Foreground = brush;
                if (caretBlock is not null) caretBlock.Foreground = brush;
            };
        }
        if (Motion.Enabled && !blink.IsEnabled) blink.Start();
    }

    private void RemoveCaret()
    {
        if (caret is not null && caretHost is not null) caretHost.Inlines.Remove(caret);
        if (caretBlock is not null) Root.Children.Remove(caretBlock);
        caret = null; caretHost = null; caretBlock = null;
    }

    private void StopBlink() { blink?.Stop(); }

    // —— 解析：按行切成块 ——
    private static List<Block> Parse(string value)
    {
        var lines = value.Replace("\r", "").Split('\n');
        var blocks = new List<Block>();
        var first = true;
        var i = 0;
        while (i < lines.Length)
        {
            var trimmed = lines[i].Trim();
            if (trimmed.Length == 0) { i++; continue; }
            if (trimmed.StartsWith("```"))
            {
                var body = new List<string>(); i++;
                while (i < lines.Length && !lines[i].Trim().StartsWith("```")) body.Add(lines[i++]);
                i++; blocks.Add(new Block("code", body)); first = false; continue;
            }
            if (first && Regex.IsMatch(trimmed, "^(\\*\\*)?一句话(\\*\\*)?[：:]")) { blocks.Add(new Block("summary", [trimmed])); i++; first = false; continue; }
            first = false;
            var heading = Regex.Match(trimmed, "^#{1,6}\\s+(.*)$");
            if (heading.Success) { blocks.Add(new Block("heading", [heading.Groups[1].Value])); i++; continue; }
            if (trimmed.StartsWith('|'))
            {
                var rows = new List<string>();
                while (i < lines.Length && lines[i].Trim().StartsWith('|')) rows.Add(lines[i++].Trim());
                blocks.Add(new Block("table", rows)); continue;
            }
            if (ListLine.IsMatch(lines[i]))
            {
                var items = new List<string>();
                while (i < lines.Length)
                {
                    var line = lines[i];
                    if (line.Trim().Length == 0)
                    {
                        if (i + 1 < lines.Length && ListLine.IsMatch(lines[i + 1])) { i++; continue; }
                        break;
                    }
                    if (ListLine.IsMatch(line)) items.Add(line);
                    else if (char.IsWhiteSpace(line[0]) && items.Count > 0) items[^1] += "\n" + line.Trim();
                    else break;
                    i++;
                }
                blocks.Add(new Block("list", items)); continue;
            }
            if (trimmed.StartsWith('>'))
            {
                var quote = new List<string>();
                while (i < lines.Length && lines[i].Trim().StartsWith('>')) quote.Add(lines[i++].Trim().TrimStart('>').Trim());
                blocks.Add(new Block("quote", quote)); continue;
            }
            var paragraph = new List<string>();
            while (i < lines.Length && lines[i].Trim().Length > 0 && (paragraph.Count == 0 || !StartsBlock(lines[i]))) paragraph.Add(lines[i++].Trim());
            blocks.Add(new Block("paragraph", paragraph));
        }
        return blocks;
    }

    private static bool StartsBlock(string line)
    {
        var trimmed = line.Trim();
        return trimmed.StartsWith("```") || trimmed.StartsWith('|') || trimmed.StartsWith('>') || Regex.IsMatch(trimmed, "^#{1,6}\\s") || ListLine.IsMatch(line);
    }

    // —— 排版 ——
    private (FrameworkElement Element, Paragraph? Tail) Render(Block block)
    {
        switch (block.Kind)
        {
            case "summary":
            {
                var content = Regex.Replace(block.Lines[0], "^(\\*\\*)?一句话(\\*\\*)?[：:]\\s*", "");
                if (content.EndsWith("**") && !content[..^2].Contains("**")) content = content[..^2];
                var (rich, paragraph) = Rich(FontSize, FontWeights.SemiBold);
                paragraph.Inlines.Add(new Run { Text = "一句话  ", Foreground = Ui.Accent, FontSize = FontSize - 1 });
                AddInlines(paragraph.Inlines, content);
                var border = new Border
                {
                    Child = rich, Padding = new Thickness(10, 7, 10, 8), CornerRadius = new CornerRadius(6), Background = Ui.Subtle,
                    BorderBrush = Ui.Res("AccentFillColorDefaultBrush"), BorderThickness = new Thickness(3, 0, 0, 0),
                };
                return (border, paragraph);
            }
            case "heading":
            {
                var (rich, paragraph) = Rich(FontSize + 1, FontWeights.SemiBold);
                AddInlines(paragraph.Inlines, block.Lines[0]);
                rich.Margin = new Thickness(0, 4, 0, 0);
                return (rich, paragraph);
            }
            case "list":
            {
                var panel = Ui.Stack(5);
                Paragraph? tail = null;
                foreach (var item in block.Lines)
                {
                    var match = ListLine.Match(item.Split('\n')[0]);
                    var level = Math.Min(2, match.Groups[1].Value.Replace("\t", "    ").Length / 2);
                    var marker = match.Groups[2].Value;
                    var body = match.Groups[3].Value + (item.Contains('\n') ? item[item.IndexOf('\n')..] : "");
                    var grid = new Grid { ColumnSpacing = 6, Margin = new Thickness(level * 16, 0, 0, 0) };
                    grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(char.IsDigit(marker[0]) ? 20 : 12) });
                    grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    var bullet = Ui.Text(char.IsDigit(marker[0]) ? marker.TrimEnd(')', '、').TrimEnd('.') + "." : level > 0 ? "◦" : "•", FontSize, char.IsDigit(marker[0]) ? FontWeights.SemiBold : null, char.IsDigit(marker[0]) ? Ui.Accent : Ui.Secondary);
                    bullet.HorizontalAlignment = HorizontalAlignment.Left;
                    grid.Children.Add(bullet);
                    var (rich, paragraph) = Rich(FontSize);
                    AddLines(paragraph, body.Split('\n'));
                    Grid.SetColumn(rich, 1); grid.Children.Add(rich);
                    panel.Children.Add(grid);
                    tail = paragraph;
                }
                return (panel, tail);
            }
            case "table": return (Table(block.Lines), null);
            case "quote":
            {
                var (rich, paragraph) = Rich(FontSize, null, Ui.Secondary);
                AddLines(paragraph, block.Lines);
                return (new Border { Child = rich, Padding = new Thickness(10, 2, 0, 2), BorderBrush = Ui.Tertiary, BorderThickness = new Thickness(2, 0, 0, 0) }, paragraph);
            }
            case "code":
            {
                var code = new TextBlock { Text = string.Join("\n", block.Lines), FontFamily = Mono, FontSize = FontSize - 1, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true };
                return (new Border { Child = code, Padding = new Thickness(10, 8, 10, 8), CornerRadius = new CornerRadius(6), Background = Ui.Subtle }, null);
            }
            default:
            {
                var (rich, paragraph) = Rich(FontSize);
                AddLines(paragraph, block.Lines);
                return (rich, paragraph);
            }
        }
    }

    private static (RichTextBlock Block, Paragraph Paragraph) Rich(double size, FontWeight? weight = null, Brush? brush = null)
    {
        var block = new RichTextBlock { FontSize = size, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true, LineHeight = Math.Round(size * 1.6) };
        if (weight is { } value) block.FontWeight = value;
        if (brush is not null) block.Foreground = brush;
        var paragraph = new Paragraph();
        block.Blocks.Add(paragraph);
        return (block, paragraph);
    }

    private static void AddLines(Paragraph paragraph, IEnumerable<string> lines)
    {
        var index = 0;
        foreach (var line in lines)
        {
            if (index++ > 0) paragraph.Inlines.Add(new LineBreak());
            AddInlines(paragraph.Inlines, line);
        }
    }

    // Table 竖线表格：第一行是表头，分隔行 |---| 跳过；生成到一半的行也照常显示
    private FrameworkElement Table(List<string> lines)
    {
        var rows = lines.Where(line => !Regex.IsMatch(line, "^\\|?\\s*:?-{2,}")).Select(Cells).Where(cells => cells.Count > 0).ToList();
        var columns = rows.Count == 0 ? 1 : rows.Max(cells => cells.Count);
        var grid = new Grid();
        // 列宽按内容分配：权重取该列最长单元格的显示宽度（中文算两格），最小宽度要放得下该列最长的英文单词，避免 Transformer 被拆成两行
        for (var c = 0; c < columns; c++)
        {
            var cells = rows.Where(row => c < row.Count).Select(row => Regex.Replace(row[c], "[*`]", "")).ToList();
            var weight = Math.Clamp(cells.Select(Visual).DefaultIfEmpty(4).Max(), 4, 24);
            var longest = cells.SelectMany(cell => Regex.Matches(cell, "[A-Za-z0-9_.+#-]+").Select(match => match.Length)).DefaultIfEmpty(0).Max();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(weight, GridUnitType.Star), MinWidth = Math.Max(44, longest * (FontSize - 1) * 0.58 + 18) });
        }

        static int Visual(string cell) => cell.Sum(ch => ch > 0x2E80 ? 2 : 1);
        for (var r = 0; r < rows.Count; r++)
        {
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            for (var c = 0; c < columns; c++)
            {
                var (rich, paragraph) = Rich(FontSize - 1, r == 0 ? FontWeights.SemiBold : null);
                rich.LineHeight = Math.Round((FontSize - 1) * 1.5);
                if (c < rows[r].Count) AddInlines(paragraph.Inlines, rows[r][c]);
                var cell = new Border
                {
                    Child = rich, Padding = new Thickness(8, 5, 8, 6), BorderBrush = Ui.CardStroke,
                    BorderThickness = new Thickness(0, 0, c < columns - 1 ? 1 : 0, r < rows.Count - 1 ? 1 : 0),
                    Background = r == 0 ? Ui.Subtle : null,
                };
                Grid.SetRow(cell, r); Grid.SetColumn(cell, c); grid.Children.Add(cell);
            }
        }
        return new Border { Child = grid, CornerRadius = new CornerRadius(6), BorderBrush = Ui.CardStroke, BorderThickness = new Thickness(1) };

        static List<string> Cells(string line)
        {
            var trimmed = line.Trim();
            if (trimmed.StartsWith('|')) trimmed = trimmed[1..];
            if (trimmed.EndsWith('|') && !trimmed.EndsWith("\\|")) trimmed = trimmed[..^1];
            return trimmed.Length == 0 ? [] : trimmed.Split('|').Select(cell => cell.Trim()).ToList();
        }
    }

    // AddInlines 行内格式：**加粗**、*斜体*、`代码`；链接只留文字，图片与 HTML 标签去掉，反斜杠转义按原字符显示
    private static void AddInlines(InlineCollection target, string value)
    {
        value = Regex.Replace(value, "!\\[[^\\]]*\\]\\([^)]*\\)", "");
        value = Regex.Replace(value, "\\[([^\\]]+)\\]\\([^)]*\\)", "$1");
        value = Regex.Replace(value, "<[^>]{1,80}>", "");
        var buffer = new StringBuilder();
        bool bold = false, italic = false;
        var i = 0;
        while (i < value.Length)
        {
            var c = value[i];
            if (c == '\\' && i + 1 < value.Length && "*`_[]\\|#>".Contains(value[i + 1])) { buffer.Append(value[i + 1]); i += 2; continue; }
            if (c == '`')
            {
                var end = value.IndexOf('`', i + 1);
                var code = end < 0 ? value[(i + 1)..] : value[(i + 1)..end];
                Flush();
                if (code.Length > 0) target.Add(Wrap(new Run { Text = code, FontFamily = Mono, Foreground = Ui.Accent }));
                i = end < 0 ? value.Length : end + 1; continue;
            }
            if (c == '*' && i + 1 < value.Length && value[i + 1] == '*') { Flush(); bold = !bold; i += 2; continue; }
            if (c == '*' && (italic ? i > 0 && !char.IsWhiteSpace(value[i - 1]) : i + 1 < value.Length && !char.IsWhiteSpace(value[i + 1])))
            {
                Flush(); italic = !italic; i++; continue;
            }
            buffer.Append(c); i++;
        }
        Flush();

        void Flush()
        {
            if (buffer.Length == 0) return;
            target.Add(Wrap(new Run { Text = buffer.ToString() }));
            buffer.Clear();
        }

        Inline Wrap(Inline inline)
        {
            if (italic) { var span = new Italic(); span.Inlines.Add(inline); inline = span; }
            if (bold) { var span = new Bold(); span.Inlines.Add(inline); inline = span; }
            return inline;
        }
    }
}
