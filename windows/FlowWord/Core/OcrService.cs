using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Foundation;

namespace FlowWord.Core;

internal sealed record OcrUnit(string Id, string BlockId, string Kind, string Text, string? Marker, int Level, bool Translatable);
internal sealed record OcrLayoutResult(string Text, List<OcrUnit> Units, string DefaultMode);

// OcrService 用 Windows 自带 OCR 识别截图文字：优先英文识别器，没装英文语言包时用系统已有的识别器（中文识别器也能读英文）
// 小字先放大两倍再识别；识别结果把每行文字与位置发给共用学习引擎按版面切块（标题、段落、列表层级、代码行）。截图只在内存中处理
internal static class OcrService
{
    private static OcrEngine? engine;
    public static string EngineLanguage => Engine?.RecognizerLanguage.DisplayName ?? "无";
    public static bool HasEnglish => OcrEngine.AvailableRecognizerLanguages.Any(language => language.LanguageTag.StartsWith("en", StringComparison.OrdinalIgnoreCase));
    private static OcrEngine? Engine => engine ??= (OcrEngine.AvailableRecognizerLanguages.FirstOrDefault(language => language.LanguageTag.StartsWith("en", StringComparison.OrdinalIgnoreCase)) is { } english ? OcrEngine.TryCreateFromLanguage(english) : null) ?? OcrEngine.TryCreateFromUserProfileLanguages();

    // Recognize 识别 BGRA 像素，width/height 为像素尺寸；返回按版面保留格式后的文字，系统无可用识别器时返回 null
    public static async Task<string?> Recognize(byte[] bgra, int width, int height)
    {
        var layout = await RecognizeStructured(bgra, width, height);
        return layout?.Text;
    }

    // RecognizeStructured 识别每行文字与位置，通过共用引擎（FLOWWORD_OCR_LAYOUT）切成结构化块与翻译单位
    public static async Task<OcrLayoutResult?> RecognizeStructured(byte[] bgra, int width, int height)
    {
        var lines = await RecognizeLines(bgra, width, height);
        if (lines.Count == 0) return Engine is null ? null : new OcrLayoutResult("", new(), "stacked");
        return await LayoutLines(lines);
    }

    // RecognizeConfigured 对范围内已安装的 OCR 引擎逐一识别，只用最佳结果进行版面切块
    public static async Task<OcrLayoutResult> RecognizeConfigured(byte[] bgra, int width, int height)
    {
        var enabled = LearningLanguages.Enabled;
        var primary = LearningLanguages.Primary;
        var mode = LearningLanguages.Detect;
        var useEnglishFallback = enabled.Contains("en") && (mode == "auto" || primary == "en") && !HasEnglish;
        var installed = OcrEngine.AvailableRecognizerLanguages;
        var engines = enabled.Select(code => (Code: code, Language: installed.FirstOrDefault(language =>
            language.LanguageTag.Equals(code, StringComparison.OrdinalIgnoreCase) || language.LanguageTag.StartsWith(code + "-", StringComparison.OrdinalIgnoreCase))))
            .Where(item => item.Language is not null)
            .Select(item => (item.Code, Engine: OcrEngine.TryCreateFromLanguage(item.Language))).Where(item => item.Engine is not null).ToList();
        if (useEnglishFallback && Engine is { } system) engines.Add(("en", system));
        if (engines.Count == 0 && !useEnglishFallback)
            throw new InvalidOperationException("没有装 " + string.Join("、", enabled.Select(code => LearningLanguages.Find(code).Name)) + " 的文字识别包");

        List<OcrLineBox>? best = null;
        string? bestLanguage = null;
        double englishScore = double.NegativeInfinity;
        var bestScore = double.NegativeInfinity;
        foreach (var (code, recognizer) in engines)
        {
            var lines = await RecognizeLines(bgra, width, height, recognizer);
            var text = string.Join('\n', lines.Select(line => line.Text));
            var language = LearningLanguageDetector.Detect(text, enabled, primary, mode);
            if (language is null) continue;
            var share = LearningLanguageDetector.ScriptShare(text, language);
            var quality = language == "en" ? Score(text) : 0;
            var score = (code == language ? 2 : 0) + share + Math.Max(-1, quality) * 0.5 + Math.Min(1, text.Length / 100.0) * 0.1;
            if (score > bestScore)
            {
                best = lines;
                bestLanguage = language;
                bestScore = score;
                englishScore = quality;
            }
        }
        if (useEnglishFallback && (bestLanguage is null or "en"))
        {
            var review = StartEnglishReview(bgra, width, height);
            if (await Task.WhenAny(review, Task.Delay(6000)) == review && await review is { Text.Length: > 0 } candidate &&
                LearningLanguageDetector.Detect(candidate.Text, enabled, primary, mode) == "en" &&
                (best is null || Score(candidate.Text) > englishScore + 0.04)) return candidate;
        }
        return best is null ? SingleFallback("") : await LayoutLines(best);
    }

    // LayoutLines 把识别出的行和边界框交给共用学习引擎切块；引擎未就绪时退回本地合并
    public static async Task<OcrLayoutResult> LayoutLines(List<OcrLineBox> lines)
    {
        if (lines.Count == 0) return new OcrLayoutResult("", new(), "stacked");
        var array = new JsonArray();
        foreach (var line in lines)
        {
            array.Add(new JsonObject
            {
                ["text"] = line.Text,
                ["left"] = line.Box.Left,
                ["top"] = line.Box.Top,
                ["width"] = line.Box.Width,
                ["height"] = line.Box.Height,
            });
        }
        try
        {
            var response = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_OCR_LAYOUT", ["lines"] = array }, timeoutSeconds: 15);
            if (ParseLayout(response) is { } parsed) return parsed;
        }
        catch (Exception error) { App.Log(error); }
        var fallback = OcrText.Merge(string.Join('\n', lines.Select(line => line.Text)));
        return SingleFallback(fallback);
    }

    // LayoutText 把纯文本交给共用学习引擎切块（例如用户编辑识别文字后或静默识别兜底）
    public static async Task<OcrLayoutResult> LayoutText(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return new OcrLayoutResult("", new(), "stacked");
        try
        {
            var response = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_OCR_LAYOUT", ["text"] = raw }, timeoutSeconds: 15);
            if (ParseLayout(response) is { } parsed) return parsed;
        }
        catch (Exception error) { App.Log(error); }
        return SingleFallback(OcrText.Merge(raw));
    }

    private static OcrLayoutResult? ParseLayout(JsonObject response)
    {
        if (response["ok"]?.GetValue<bool>() != true || response["text"]?.ToString() is not { } text) return null;
        var units = new List<OcrUnit>();
        if (response["units"] is JsonArray list)
        {
            foreach (var item in list.OfType<JsonObject>())
            {
                var id = item["id"]?.ToString() ?? "";
                var body = item["text"]?.ToString() ?? "";
                if (id.Length == 0 || body.Length == 0) continue;
                units.Add(new OcrUnit(
                    id,
                    item["blockId"]?.ToString() ?? id,
                    item["kind"]?.ToString() ?? "paragraph",
                    body,
                    item["marker"]?.ToString(),
                    item["level"]?.GetValue<int>() ?? 0,
                    item["translatable"]?.GetValue<bool>() != false));
            }
        }
        var mode = response["defaultMode"]?.ToString() ?? "stacked";
        return new OcrLayoutResult(text, units, mode);
    }

    private static OcrLayoutResult SingleFallback(string text)
    {
        var trimmed = (text ?? "").Trim();
        var units = trimmed.Length == 0 ? new List<OcrUnit>() : new List<OcrUnit> { new("u1", "b1", "paragraph", trimmed, null, 0, true) };
        return new OcrLayoutResult(trimmed, units, "stacked");
    }

    // RecognizeLines 识别并返回每一行的文字与位置（以原图像素为单位），用于从画面里挑出字幕行、找鼠标下的单词
    public static async Task<List<OcrLineBox>> RecognizeLines(byte[] bgra, int width, int height, OcrEngine? recognizer = null)
    {
        var run = await Run(bgra, width, height, recognizer); var output = new List<OcrLineBox>(); if (run is null) return output;
        var factor = run.Value.Factor;
        foreach (var line in run.Value.Result.Lines)
        {
            var words = line.Words.Where(word => word.Text.Trim().Length > 0).Select(word => new OcrWord(word.Text.Trim(), new Rect(word.BoundingRect.X / factor, word.BoundingRect.Y / factor, word.BoundingRect.Width / factor, word.BoundingRect.Height / factor))).ToList();
            if (words.Count == 0) continue;
            double left = words.Min(word => word.Box.Left), top = words.Min(word => word.Box.Top), right = words.Max(word => word.Box.Right), bottom = words.Max(word => word.Box.Bottom);
            output.Add(new OcrLineBox(JoinWords(line), new Rect(left, top, right - left, bottom - top), words));
        }
        return output;
    }

    // Run 识别前先放大小图（小字更准），过大时缩到识别器上限；Factor 为识别坐标相对原图的倍数
    private static async Task<(OcrResult Result, double Factor)?> Run(byte[] bgra, int width, int height, OcrEngine? recognizer)
    {
        var ocr = recognizer ?? Engine; if (ocr is null) return null;
        var scale = height < 90 || width < 400 ? 3 : height < 400 ? 2 : 1;
        using var source = SoftwareBitmap.CreateCopyFromBuffer(bgra.AsBuffer(), BitmapPixelFormat.Bgra8, width, height, BitmapAlphaMode.Premultiplied);
        using var enlarged = scale == 1 ? null : await Scale(source, scale);
        var target = enlarged ?? source;
        var limit = (int)OcrEngine.MaxImageDimension;
        if (target.PixelWidth <= limit && target.PixelHeight <= limit)
            return (await ocr.RecognizeAsync(target), scale);
        var shrink = Math.Min((double)limit / target.PixelWidth, (double)limit / target.PixelHeight);
        using var smaller = await Scale(target, shrink);
        return (await ocr.RecognizeAsync(smaller), scale * shrink);
    }

    // Score 识别质量：英文单词里能在离线词典查到的比例（含 I / a），词中夹数字、孤立竖线 |、中文标点/汉字杂符（如中文识别器把 I 认成《）或非 I/a 单字母要扣分
    public static double Score(string? value)
    {
        var words = Regex.Matches(value ?? "", "[A-Za-z]+").Select(match => match.Value.ToLowerInvariant()).ToList();
        if (words.Count == 0) return 0;
        var known = words.Count(word => word is "i" or "a" || (word.Length > 1 && (App.Dictionary.Lookup(word) is not null || (word.Length > 3 && App.Dictionary.Lookup(word.TrimEnd('s')) is not null))));
        var broken = Regex.Matches(value ?? "", @"\b[A-Za-z]*\d+[A-Za-z]+\b|\b[A-Za-z]+\d+[A-Za-z]*\b|(?<![A-Za-z])[b-hj-zB-HJ-Z](?![A-Za-z'])|[|¦\\/]|[\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]").Count;
        return (known - broken * 1.5) / words.Count;
    }

    // StartEnglishReview 启动英文复核；调用方仍按原规则选结果，超时或提前退出时记录后台识别异常
    public static Task<OcrLayoutResult?> StartEnglishReview(byte[] bgra, int width, int height)
    {
        var review = TesseractStructured(bgra, width, height);
        _ = review.ContinueWith(task => App.Log(task.Exception), TaskContinuationOptions.OnlyOnFaulted);
        return review;
    }

    // TesseractStructured 返回随包英文识别的版面切块结果，深底白字字幕先反相留白边
    private static async Task<OcrLayoutResult?> TesseractStructured(byte[] bgra, int width, int height)
    {
        var (prepared, outW, outH) = await Task.Run(() => PrepareEnglishImage(bgra, width, height));
        using var rawBitmap = SoftwareBitmap.CreateCopyFromBuffer(prepared.AsBuffer(), BitmapPixelFormat.Bgra8, outW, outH, BitmapAlphaMode.Premultiplied);
        using var scaled = height < 120 ? await Scale(rawBitmap, 2) : null;
        using var stream = new Windows.Storage.Streams.InMemoryRandomAccessStream();
        var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream); encoder.SetSoftwareBitmap(scaled ?? rawBitmap); await encoder.FlushAsync();
        var bytes = new byte[stream.Size]; stream.Seek(0); await stream.ReadAsync(bytes.AsBuffer(), (uint)stream.Size, Windows.Storage.Streams.InputStreamOptions.None);
        var response = await App.Engine.Send(new JsonObject { ["type"] = "DESKTOP_OCR", ["image"] = "data:image/png;base64," + Convert.ToBase64String(bytes) });
        return ParseLayout(response);
    }

    // PrepareEnglishImage 生成与复核识别一致的 BGRA 像素；只读原图，可在后台完成
    private static (byte[] Pixels, int Width, int Height) PrepareEnglishImage(byte[] bgra, int width, int height)
    {
        long lumaSum = 0;
        var samples = 0;
        for (var y = 0; y < height; y += 2)
            for (var x = 0; x < width; x += 2)
            {
                var i = (y * width + x) * 4;
                lumaSum += (bgra[i + 2] * 299 + bgra[i + 1] * 587 + bgra[i] * 114) / 1000;
                samples++;
            }
        var invert = samples > 0 && lumaSum / samples < 118;
        const int pad = 16;
        var outW = width + pad * 2;
        var outH = height + pad * 2;
        var prepared = new byte[outW * outH * 4];
        byte bg = invert ? (byte)255 : (byte)245;
        for (var i = 0; i < prepared.Length; i += 4) { prepared[i] = bg; prepared[i + 1] = bg; prepared[i + 2] = bg; prepared[i + 3] = 255; }
        for (var y = 0; y < height; y++)
        {
            var srcRow = y * width * 4;
            var dstRow = (y + pad) * outW * 4 + pad * 4;
            for (var x = 0; x < width; x++)
            {
                var si = srcRow + x * 4;
                var di = dstRow + x * 4;
                prepared[di] = invert ? (byte)(255 - bgra[si]) : bgra[si];
                prepared[di + 1] = invert ? (byte)(255 - bgra[si + 1]) : bgra[si + 1];
                prepared[di + 2] = invert ? (byte)(255 - bgra[si + 2]) : bgra[si + 2];
                prepared[di + 3] = 255;
            }
        }
        return (prepared, outW, outH);
    }

    public static string LastReviewDebug { get; private set; } = "";

    // RepairEnglishArtifacts 修正无衬线英文字体中 Tesseract 把单独的大写 I 误认成 | / ¦ / l 的常见错误
    public static string RepairEnglishArtifacts(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return text;
        var value = Regex.Replace(text, @"(?<=^|\s)[|¦l](?=['’](?:m|ve|ll|d)\b)", "I");
        value = Regex.Replace(value, @"(?<=[A-Za-z,.;:!?]\s+)[|¦l](?=\s+[A-Za-z])", "I");
        return value;
    }

    // Best 缺少 Windows 英文识别器时并行复核；有英文识别器时仅在没有可用文字时复核
    public static async Task<string> Best(byte[] bgra, int width, int height, int timeout = 6000, bool keepLines = false)
    {
        var hasEnglish = HasEnglish;
        var windows = ReadWindows();
        var english = hasEnglish ? null : StartEnglishReview(bgra, width, height);
        var first = await windows;
        var usable = Regex.IsMatch(first, "[A-Za-z]{2}");
        if (usable && hasEnglish) { LastReviewDebug = $"win-en:{first}"; return first; }
        english ??= StartEnglishReview(bgra, width, height);
        var done = await Task.WhenAny(english, Task.Delay(timeout)) == english;
        var rawCandidate = done ? (await english)?.Text : null;
        var candidate = rawCandidate is { Length: > 0 } ? RepairEnglishArtifacts(rawCandidate.Trim()) : null;
        var firstScore = Score(first);
        var candidateScore = Score(candidate);
        LastReviewDebug = $"hasEn={hasEnglish} first=[{first}]({firstScore:0.00}) tessDone={done} tess=[{candidate ?? "<null>"}]({candidateScore:0.00})";
        if (candidate is { Length: > 0 } && (!usable || candidateScore > firstScore + 0.04)) return usable ? KeepCase(candidate, first) : candidate;
        return first;

        async Task<string> ReadWindows() => keepLines
            ? string.Join('\n', (await RecognizeLines(bgra, width, height)).Select(line => line.Text))
            : (await Recognize(bgra, width, height))?.Trim() ?? "";
    }

    // KeepCase 复核结果的字母更准，但大小写不如 Windows 识别可靠：同一个词只是大小写不同时，按 Windows 的写法（忽略中文识别把普通短词全大写的噪声）
    public static string KeepCase(string candidate, string reference)
    {
        var allUpperRef = Regex.Matches(reference, "[A-Za-z]").Count is > 3 and var total && Regex.Matches(reference, "[A-Z]").Count == total;
        var known = Regex.Matches(reference, "[A-Za-z]+").Select(match => match.Value).GroupBy(word => word.ToLowerInvariant()).ToDictionary(group => group.Key, group => group.First());
        var fixedText = Regex.Replace(candidate, "[A-Za-z]+", match =>
        {
            if (!known.TryGetValue(match.Value.ToLowerInvariant(), out var original)) return match.Value;
            if (!original.Any(char.IsUpper) || match.Value.Any(char.IsUpper)) return match.Value;
            if (!allUpperRef && original.Length <= 3 && original.All(char.IsUpper) && original is not ("AI" or "US" or "UK" or "TV" or "OK" or "API" or "CPU" or "GPU" or "PDF" or "OCR" or "URL" or "ID"))
                return char.ToUpperInvariant(match.Value[0]) + match.Value[1..];
            return original;
        });
        return fixedText.Length > 0 && char.IsLower(fixedText[0]) && Regex.Match(reference, "[A-Za-z]") is { Success: true } head && char.IsUpper(head.Value[0]) ? char.ToUpperInvariant(fixedText[0]) + fixedText[1..] : fixedText;
    }

    // Scale 用高质量插值缩放 bitmap，factor 为倍数
    private static async Task<SoftwareBitmap> Scale(SoftwareBitmap bitmap, double factor)
    {
        using var stream = new Windows.Storage.Streams.InMemoryRandomAccessStream();
        var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.BmpEncoderId, stream);
        encoder.SetSoftwareBitmap(bitmap);
        encoder.BitmapTransform.ScaledWidth = (uint)Math.Max(1, Math.Round(bitmap.PixelWidth * factor));
        encoder.BitmapTransform.ScaledHeight = (uint)Math.Max(1, Math.Round(bitmap.PixelHeight * factor));
        encoder.BitmapTransform.InterpolationMode = BitmapInterpolationMode.Fant;
        await encoder.FlushAsync();
        stream.Seek(0);
        var decoder = await BitmapDecoder.CreateAsync(stream);
        return await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);
    }

    // Layout 把识别出的行按位置排成文字：拉丁单词之间补空格，行距明显变大处分段，再合并同段的折行
    private static string Layout(OcrResult result)
    {
        var lines = result.Lines.Select(line => (Text: JoinWords(line), Top: line.Words.Min(word => word.BoundingRect.Top), Bottom: line.Words.Max(word => word.BoundingRect.Bottom))).Where(line => line.Text.Length > 0).ToList();
        if (lines.Count == 0) return "";
        var builder = new StringBuilder(lines[0].Text);
        var typical = lines.Select(line => line.Bottom - line.Top).OrderBy(value => value).ElementAt(lines.Count / 2);
        for (var i = 1; i < lines.Count; i++)
        {
            var gap = lines[i].Top - lines[i - 1].Bottom;
            builder.Append(gap > typical * 0.9 ? "\n\n" : "\n").Append(lines[i].Text);
        }
        return OcrText.Merge(builder.ToString());
    }

    // JoinWords 拼接一行里的单词，两边都是拉丁字母或数字时加空格，中文之间不加
    private static string JoinWords(OcrLine line)
    {
        var builder = new StringBuilder();
        foreach (var word in line.Words)
        {
            var text = word.Text.Trim(); if (text.Length == 0) continue;
            if (builder.Length > 0 && IsLatin(builder[^1]) && (IsLatin(text[0]) || "([\"'“‘".Contains(text[0]))) builder.Append(' ');
            else if (builder.Length > 0 && ",.;:!?)]\"'”’%".Contains(builder[^1]) && IsLatin(text[0])) builder.Append(' ');
            builder.Append(text);
        }
        return builder.ToString();
    }

    private static bool IsLatin(char c) => c < 0x2E80 && (char.IsLetterOrDigit(c) || c is '-' or '\'' or '’');
}

internal sealed record OcrWord(string Text, Rect Box);
internal sealed record OcrLineBox(string Text, Rect Box, List<OcrWord> Words);

// OcrText 与扩展 src/core/ocr-text.ts 相同的段落合并规则：空行分段、拼回行尾断词、保留标题与列表换行
internal static class OcrText
{
    public static string Merge(string raw)
    {
        var paragraphs = Regex.Split(raw.Replace("\r\n", "\n").Replace('\r', '\n'), "\n[ \t]*\n+");
        return string.Join("\n\n", paragraphs.Select(paragraph =>
        {
            var lines = paragraph.Split('\n').Select(line => Regex.Replace(line, "[ \t]+", " ").Trim()).Where(line => line.Length > 0).ToList();
            var widest = lines.Skip(1).Select(line => line.Length).DefaultIfEmpty(0).Max();
            var heading = lines.Count > 1 && Regex.IsMatch(lines[0], "^[A-Z][^.!?,;:]*$") && lines[0].Split(' ').Length <= 6 && lines[0].Length < widest * .6;
            var merged = "";
            for (var index = 0; index < lines.Count; index++)
            {
                var line = lines[index];
                if (merged.Length == 0) { merged = line; continue; }
                var previous = merged[(merged.LastIndexOf('\n') + 1)..];
                if (Regex.IsMatch(previous, "[A-Za-z]-$") && Regex.IsMatch(line, "^[a-z]")) merged = merged[..^1] + line;
                else if ((index == 1 && heading) || Regex.IsMatch(line, @"^(?:[-•*·▪●]|\d{1,3}[.)])\s")) merged += "\n" + line;
                else merged += " " + line;
            }
            return merged;
        }).Where(paragraph => paragraph.Length > 0));
    }
}
