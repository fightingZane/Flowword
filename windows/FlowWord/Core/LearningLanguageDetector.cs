using System.Text;
using System.Text.RegularExpressions;

namespace FlowWord.Core;

// LearningLanguageDetector 为选区与 OCR 复用同一套文字类别和拉丁语言评分规则
internal static class LearningLanguageDetector
{
    private const string Latin = @"[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u1E00-\u1EFF]";
    private const string Cyrillic = @"[\u0400-\u052F\u1C80-\u1C8F\u2DE0-\u2DFF\uA640-\uA69F]";
    private const string Kana = @"[\u3041-\u3096\u309D-\u309F\u30A1-\u30FA\u30FD-\u30FF\u31F0-\u31FF\uFF66-\uFF6F\uFF71-\uFF9D]";
    private const string Hangul = @"[\u1100-\u11FF\u3131-\u318E\uA960-\uA97C\uAC00-\uD7FF\uFFA0-\uFFDC]";
    private static readonly (string Code, string Characters, HashSet<string> Words)[] LatinHints =
    [
        ("en", "", new("the and is are of to that you".Split(' '))),
        ("fr", "éèêëàâçœùûïîô", new("le la les des est une et que pour pas".Split(' '))),
        ("de", "äöüß", new("der die das und ist nicht ein ich".Split(' '))),
        ("es", "ñáíóú¿¡", new("el los las que y es una por para no".Split(' '))),
    ];

    public static bool EnglishOnly(IReadOnlyList<string> enabled) => enabled.Count == 1 && enabled[0] == "en";

    // Detect 从文本与当前设置识别语言，范围外或仅含汉字时返回 null
    public static string? Detect(string text, IReadOnlyList<string> enabled, string primary, string mode)
    {
        var value = text.Normalize(NormalizationForm.FormC).ToLowerInvariant();
        string? Accept(string code) => (mode == "primary" ? code == primary : enabled.Contains(code)) ? code : null;
        if (Regex.IsMatch(value, Kana)) return Accept("ja");
        if (Regex.IsMatch(value, Hangul)) return Accept("ko");
        var letters = value.EnumerateRunes().Count(Rune.IsLetter);
        if (Regex.Matches(value, Cyrillic).Count > letters / 2.0) return Accept("ru");
        if (Regex.Matches(value, Latin).Count <= letters / 2.0) return null;
        var candidates = LatinHints.Where(item => enabled.Contains(item.Code)).ToArray();
        if (mode == "primary") return candidates.Any(item => item.Code == primary) ? primary : null;
        if (candidates.Length == 0) return null;
        var fallback = candidates.Any(item => item.Code == primary) ? primary : candidates[0].Code;
        var words = Regex.Matches(value, Latin + "+").Select(match => match.Value).ToArray();
        if (words.Length <= 1) return fallback;
        var scores = candidates.Select(item => (item.Code, Score: value.Count(character => item.Characters.Contains(character)) * 2 + words.Count(item.Words.Contains)))
            .OrderByDescending(item => item.Score).ToArray();
        return scores[0].Score > 0 && (scores.Length == 1 || scores[0].Score != scores[1].Score) ? scores[0].Code : fallback;
    }

    // ScriptShare 估计 OCR 出文中的目标文字比例，用于选择匹配设置的结果
    public static double ScriptShare(string text, string language)
    {
        var script = language switch { "ja" => Kana + @"|[\u3400-\u9FFF]", "ko" => Hangul, "ru" => Cyrillic, _ => Latin };
        return Regex.Matches(text, script).Count / (double)Math.Max(1, text.EnumerateRunes().Count(Rune.IsLetter));
    }
}
