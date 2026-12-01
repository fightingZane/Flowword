using System.Text.Json.Nodes;
using Windows.Media.Ocr;
using Windows.Media.SpeechSynthesis;

namespace FlowWord.Core;

// LearningLanguages 学习语言范围：可选语言、按语系分组、设置读写与本机能力检测。
// 设置存在 settings.json 的 flowword.language.v1，学习引擎读同一份；缺省等于今天的行为（只学英语、译成简体中文）
internal static class LearningLanguages
{
    public const string Key = "flowword.language.v1";

    public sealed record Language(string Code, string Name, string Native, string Group);

    // All 固定顺序：同一语系相邻，单词本「全部语言」分组与筛选条都按这个顺序排
    public static readonly Language[] All =
    [
        new("en", "英语", "English", "英语"),
        new("fr", "法语", "Français", "欧洲语言"),
        new("de", "德语", "Deutsch", "欧洲语言"),
        new("es", "西班牙语", "Español", "欧洲语言"),
        new("ru", "俄语", "Русский", "欧洲语言"),
        new("ja", "日语", "日本語", "东亚语言"),
        new("ko", "韩语", "한국어", "东亚语言"),
    ];

    public static readonly (string Value, string Label)[] Targets = [("zh-CN", "简体中文"), ("zh-TW", "繁體中文")];
    public static readonly (string Value, string Label)[] DetectModes = [("auto", "自动识别（只在语言范围内）"), ("primary", "始终按主学语言")];

    public static IEnumerable<string> Groups => All.Select(language => language.Group).Distinct();
    public static Language Find(string? code) => All.FirstOrDefault(language => language.Code == code) ?? All[0];
    public static bool Known(string? code) => All.Any(language => language.Code == code);
    public static int Order(string? code) { var index = Array.FindIndex(All, language => language.Code == code); return index < 0 ? All.Length : index; }

    // EntryLanguage 词条语言；后端还没写 language 字段的旧词条一律按英语
    public static string EntryLanguage(JsonObject entry) => entry["language"]?.ToString() is { } code && Known(code) ? code : "en";

    private static JsonObject Raw => App.Settings.Get(Key) as JsonObject ?? new JsonObject();

    // Enabled 语言范围：只认识表里的语言，按固定顺序，至少保留一门（默认英语）
    public static IReadOnlyList<string> Enabled
    {
        get
        {
            var stored = (Raw["enabled"] as JsonArray)?.Select(item => item?.ToString()).ToHashSet() ?? [];
            var list = All.Where(language => stored.Contains(language.Code)).Select(language => language.Code).ToList();
            return list.Count > 0 ? list : ["en"];
        }
    }

    // Primary 主学语言：单词本默认筛选它；单个词分不清语言时按它处理。必须在语言范围内
    public static string Primary => Raw["primary"]?.ToString() is { } code && Enabled.Contains(code) ? code : Enabled[0];
    public static string Detect => Raw["detect"]?.ToString() == "primary" ? "primary" : "auto";
    public static string Target => Raw["target"]?.ToString() == "zh-TW" ? "zh-TW" : "zh-CN";

    public static JsonObject Current() => new()
    {
        ["enabled"] = new JsonArray(Enabled.Select(code => (JsonNode)JsonValue.Create(code)!).ToArray()),
        ["primary"] = Primary,
        ["detect"] = Detect,
        ["target"] = Target,
    };

    // Update 改一处后整体规整再写回，并通知学习引擎与可信页面
    public static async Task Update(Action<JsonObject> change)
    {
        var value = Current();
        change(value);
        var stored = (value["enabled"] as JsonArray)?.Select(item => item?.ToString()).ToHashSet() ?? [];
        var enabled = All.Where(language => stored.Contains(language.Code)).Select(language => language.Code).ToList();
        if (enabled.Count == 0) enabled.Add("en");
        var primary = value["primary"]?.ToString();
        var clean = new JsonObject
        {
            ["enabled"] = new JsonArray(enabled.Select(code => (JsonNode)JsonValue.Create(code)!).ToArray()),
            ["primary"] = primary is not null && enabled.Contains(primary) ? primary : enabled[0],
            ["detect"] = value["detect"]?.ToString() == "primary" ? "primary" : "auto",
            ["target"] = value["target"]?.ToString() == "zh-TW" ? "zh-TW" : "zh-CN",
        };
        await App.Settings.Set(Key, clean);
        App.Engine.Broadcast(new JsonObject { ["storage"] = new JsonObject { [Key] = clean.DeepClone() } }, App.Settings);
    }

    // 本机能力：离线词典只有英语（ECDICT）；文字识别与朗读取决于 Windows 是否装了对应语言的识别包和语音包
    public static bool HasDictionary(string code) => code == "en";

    // HasOcr 英语用任何已装的识别引擎都能读（OcrService 没有英语包时回退到系统语言引擎）；其他语言要装对应识别包
    public static bool HasOcr(string code)
    {
        try { return OcrEngine.AvailableRecognizerLanguages.Any(language => code == "en" || Matches(language.LanguageTag, code)); }
        catch { return false; }
    }

    public static bool HasVoice(string code)
    {
        try { return SpeechSynthesizer.AllVoices.Any(voice => Matches(voice.Language, code)) || (code == "en" && UI.Speech.SapiLanguages().Length > 0); }
        catch { return false; }
    }

    private static bool Matches(string tag, string code) => tag.Equals(code, StringComparison.OrdinalIgnoreCase) || tag.StartsWith(code + "-", StringComparison.OrdinalIgnoreCase);
}
