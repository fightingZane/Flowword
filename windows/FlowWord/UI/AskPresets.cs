using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace FlowWord.UI;

// AskPresets 「AI 讲解」的常用问题与选项，保存在本机设置 native.explain：
// { presets: [{ id, label, prompt, on }], length: brief | standard | detailed, direct, unknownHint }
// 问法模板里的 {词} 换成要讲解的词，{原句} 换成所在句；讲解卡、设置页、功能页共用
internal static class AskPresets
{
    public const string Key = "native.explain";
    public const int MaxPresets = 8, MaxLabel = 6, MaxPrompt = 300, MaxTerm = 80, MaxContext = 600;

    internal sealed record Preset(string Id, string Label, string Prompt, bool On);

    public static readonly IReadOnlyList<Preset> Defaults =
    [
        new("what", "是什么", "「{词}」是什么？先用一句话说清，再说明它在原句里指什么。", true),
        new("usage", "怎么用", "「{词}」一般怎么用？列出常见搭配或场景，给 2 个英文例句并附中文。", true),
        new("diff", "区别", "「{词}」和最容易混淆的 2–3 个概念有什么区别？用表格对比。", true),
        new("example", "举个例子", "用一个生活中的例子或类比，让外行也能听懂「{词}」。", true),
        new("origin", "来历", "「{词}」这个名字是怎么来的？如果是缩写，给出全称和每个词的意思。", true),
    ];

    public static readonly (string Value, string Label)[] Lengths = [("brief", "简洁（约 200 字）"), ("standard", "标准（约 400 字）"), ("detailed", "详细（约 800 字）")];

    private static JsonObject Options => App.Settings.Get(Key) as JsonObject ?? new JsonObject();

    // All 全部选项（含停用的），没有保存过或保存内容无效时用默认 5 个
    public static List<Preset> All
    {
        get
        {
            if (Options["presets"] is not JsonArray list) return Defaults.ToList();
            var presets = new List<Preset>();
            foreach (var item in list.OfType<JsonObject>())
            {
                var label = Clip(item["label"]?.ToString() ?? "", MaxLabel); var prompt = Clip(item["prompt"]?.ToString() ?? "", MaxPrompt);
                if (label.Length == 0 || prompt.Length == 0) continue;
                presets.Add(new Preset(item["id"]?.ToString() is { Length: > 0 } id ? id : NewId(), label, prompt, item["on"]?.GetValue<bool>() != false));
                if (presets.Count >= MaxPresets) break;
            }
            return presets;
        }
    }

    public static List<Preset> Enabled => All.Where(preset => preset.On).ToList();
    public static string Length => Options["length"]?.ToString() is "standard" or "detailed" ? Options["length"]!.ToString() : "brief";
    public static bool Direct => Options["direct"]?.GetValue<bool>() == true;
    public static bool UnknownHint => Options["unknownHint"]?.GetValue<bool>() != false;

    public static Task Set(string field, JsonNode? value)
    {
        var options = (JsonObject)Options.DeepClone(); options[field] = value?.DeepClone();
        return App.Settings.Set(Key, options);
    }

    public static Task SavePresets(IEnumerable<Preset> presets) =>
        Set("presets", new JsonArray(presets.Take(MaxPresets).Select(preset => (JsonNode)new JsonObject { ["id"] = preset.Id, ["label"] = Clip(preset.Label, MaxLabel), ["prompt"] = Clip(preset.Prompt, MaxPrompt), ["on"] = preset.On }).ToArray()));

    public static Task Reset() => Set("presets", null);

    public static string NewId() => "c" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString("x") + Random.Shared.Next(16, 255).ToString("x");

    // Fill 把问法模板里的占位换成实际内容，结果不超过 300 字
    public static string Fill(string prompt, string term, string context)
    {
        var filled = prompt.Replace("{词}", term).Replace("{term}", term)
            .Replace("{原句}", context.Length > 0 ? context : "（没有原句）").Replace("{context}", context.Length > 0 ? context : "（没有原句）");
        return Clip(filled, MaxPrompt);
    }

    // SaveQuestion 把自己输入的问题存成选项：问题里的词换回 {词}，名称取前 6 个字；返回名称，满了返回 null
    public static async Task<string?> SaveQuestion(string question, string term)
    {
        var presets = All;
        if (presets.Count >= MaxPresets) return null;
        var prompt = term.Length > 0 ? Regex.Replace(question, Regex.Escape(term), "{词}", RegexOptions.IgnoreCase) : question;
        var label = Clip(Regex.Replace(question.Replace(term, ""), "[\\s「」\"“”？?。.，,！!]+", ""), MaxLabel);
        if (label.Length == 0) label = "我的问题";
        presets.Add(new Preset(NewId(), label, Clip(prompt, MaxPrompt), true));
        await SavePresets(presets);
        return label;
    }

    // IsTerm 划词工具条是否显示「讲解」：像词或术语的短语——不超过 6 个词、80 个字符，含英文字母、不含中文，
    // 不以句号问号叹号结尾、中间没有逗号分号（那是句子，用翻译和句子结构）；e.g.、U.S. 这类缩写不算句末
    public static bool IsTerm(string text)
    {
        text = text.Trim();
        if (text.Length is 0 or > MaxTerm || !Regex.IsMatch(text, "[A-Za-z]") || Regex.IsMatch(text, "[\\u3400-\\u9fff]")) return false;
        var words = text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        if (words.Length > 6 || Regex.IsMatch(text, "[,;，；]\\s")) return false;
        return words.Length == 1 || !Regex.IsMatch(text, "[!?！？。]$|[a-z]{2,}\\.$");
    }

    // LooksLikeTerm 词典没收录的词里，像专有名词或缩写的才在悬停时提示「问 AI」：
    // 全大写缩写（RLHF）、大小写混排（PyTorch、iPhone）、带数字或连字符（GPT-4、x86-64）、首字母大写（Kubernetes）
    public static bool LooksLikeTerm(string word)
    {
        word = word.Trim();
        if (word.Length < 2 || word.Length > 40 || !Regex.IsMatch(word, "[A-Za-z]")) return false;
        return Regex.IsMatch(word, "^[A-Z][A-Z0-9]+$")
            || Regex.IsMatch(word, "[a-z][A-Z]")
            || Regex.IsMatch(word, "[A-Za-z].*[0-9]|[0-9].*[A-Za-z]")
            || Regex.IsMatch(word, "^[A-Za-z]+-[A-Za-z0-9-]+$") && Regex.IsMatch(word, "[A-Z0-9]")
            || Regex.IsMatch(word, "^[A-Z][a-z]{2,}");
    }

    public static string Clip(string text, int max)
    {
        text = Regex.Replace(text, "\\s+", " ").Trim();
        return text.Length <= max ? text : text[..max];
    }
}
