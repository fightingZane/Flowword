using System.Collections.Concurrent;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace FlowWord.Core;

// SubtitleFiles 负责本地视频的字幕读取：
// 1. 按顺序定位正在播放的视频（播放器接口 → 进程启动参数 → Windows 最近使用的文件 → 记忆的手动字幕文件）
// 2. 优先加载同目录英文外挂字幕（.srt / .vtt / .ass / .ssa），否则读取 MKV / MP4 内嵌文字字幕轨道（跳过图片字幕）
// 3. 解析时间轴并过滤中英双语里的中文行，按文件记住整体时间偏移，与扩展共用同一份组句规则
internal static class SubtitleFiles
{
    public sealed record Cue(double Start, double End, string Text);
    public sealed record Track(string SourcePath, string DisplayName, string Format, List<Cue> Cues);

    private static readonly HashSet<string> VideoExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp4", ".mkv", ".webm", ".avi", ".mov", ".m4v", ".wmv", ".flv", ".ts", ".m2ts", ".mpg", ".mpeg",
    };
    private static readonly HashSet<string> SubtitleExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".srt", ".vtt", ".ass", ".ssa",
    };
    private static readonly ConcurrentDictionary<string, (DateTime Written, Track Track)> Cache = new(StringComparer.OrdinalIgnoreCase);

    public static bool Enabled => (App.Settings.Get("native.subtitle") as JsonObject)?["localFiles"]?.GetValue<bool>() != false;

    private static JsonObject Options => App.Settings.Get("native.subtitle") as JsonObject ?? new JsonObject();

    // NormalizedKey 为手动选定的字幕文件生成「程序 + 标题」索引键
    public static string MemoryKey(string process, string title)
    {
        var clean = StripPlayerSuffix(title).ToLowerInvariant();
        clean = Regex.Replace(clean, @"\s+", " ").Trim();
        return $"{process.ToLowerInvariant()}|{clean}";
    }

    public static async Task RememberFileAsync(string process, string title, string subtitlePath)
    {
        if (string.IsNullOrWhiteSpace(process) || string.IsNullOrWhiteSpace(subtitlePath)) return;
        var options = (JsonObject)Options.DeepClone();
        var files = (options["files"] as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
        files[MemoryKey(process, title)] = subtitlePath;
        options["files"] = files;
        await App.Settings.Set("native.subtitle", options);
    }

    public static string? SavedFile(string process, string title)
    {
        var path = (Options["files"] as JsonObject)?[MemoryKey(process, title)]?.ToString();
        return !string.IsNullOrEmpty(path) && File.Exists(path) ? path : null;
    }

    public static double GetOffset(string sourcePath)
    {
        if (string.IsNullOrWhiteSpace(sourcePath)) return 0;
        var key = Path.GetFullPath(sourcePath).ToLowerInvariant();
        return (Options["offsets"] as JsonObject)?[key] is JsonValue v && v.TryGetValue<double>(out var value) && double.IsFinite(value) ? value : 0;
    }

    public static async Task SetOffsetAsync(string sourcePath, double seconds)
    {
        if (string.IsNullOrWhiteSpace(sourcePath)) return;
        var key = Path.GetFullPath(sourcePath).ToLowerInvariant();
        var options = (JsonObject)Options.DeepClone();
        var offsets = (options["offsets"] as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
        if (Math.Abs(seconds) < 0.01) offsets.Remove(key);
        else offsets[key] = Math.Round(Math.Clamp(seconds, -30, 30), 2);
        options["offsets"] = offsets;
        await App.Settings.Set("native.subtitle", options);
    }

    // ResolveForWindow 为非浏览器窗口寻找可用字幕轨道（记忆文件 → 播放器路径 → 进程参数 → 最近文件）
    public static Track? ResolveForWindow(IntPtr hwnd, string process, string mediaTitle, string? playerFilePath = null)
    {
        if (!Enabled) return null;
        var windowTitle = hwnd != IntPtr.Zero ? DesktopLearningSource.WindowTitle(hwnd) : "";
        var effectiveTitle = mediaTitle.Length > 0 ? mediaTitle : windowTitle;

        if (SavedFile(process, effectiveTitle) is { } remembered && LoadFile(remembered) is { } rememberedTrack)
            return rememberedTrack;

        var videoPath = FindVideoPath(hwnd, process, effectiveTitle, windowTitle, playerFilePath);
        if (string.IsNullOrEmpty(videoPath) || !File.Exists(videoPath)) return null;
        return LoadForVideo(videoPath);
    }

    // FindVideoPath 按优先级找出本地播放器正在播放的视频文件完整路径
    public static string? FindVideoPath(IntPtr hwnd, string process, string mediaTitle, string windowTitle, string? playerFilePath)
    {
        if (!string.IsNullOrWhiteSpace(playerFilePath) && File.Exists(playerFilePath)) return playerFilePath;

        if (hwnd != IntPtr.Zero)
        {
            Win32.GetWindowThreadProcessId(hwnd, out var pid);
            if (pid != 0 && ReadProcessCommandLine(pid) is { Length: > 0 } cmd)
            {
                foreach (var candidate in ExtractFileArguments(cmd))
                    if (VideoExtensions.Contains(Path.GetExtension(candidate)) && File.Exists(candidate)) return candidate;
            }
        }

        foreach (var rawTitle in new[] { mediaTitle, windowTitle })
        {
            var stem = StripPlayerSuffix(rawTitle);
            if (stem.Length < 2) continue;
            if (File.Exists(stem) && VideoExtensions.Contains(Path.GetExtension(stem))) return stem;
            if (FindInRecentFolder(stem) is { } recentPath) return recentPath;
        }
        return null;
    }

    // LoadForVideo 先找同目录外挂字幕（英文优先），找不到再尝试读取 MKV / MP4 内嵌文字轨道
    public static Track? LoadForVideo(string videoPath)
    {
        if (string.IsNullOrWhiteSpace(videoPath) || !File.Exists(videoPath)) return null;
        var dir = Path.GetDirectoryName(videoPath);
        var stem = Path.GetFileNameWithoutExtension(videoPath);
        if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir) && !string.IsNullOrEmpty(stem))
        {
            var sidecar = FindBestSidecar(dir, stem);
            if (sidecar is not null && LoadFile(sidecar) is { } loaded) return loaded;
        }

        var ext = Path.GetExtension(videoPath).ToLowerInvariant();
        if (ext == ".mkv") return LoadCached(videoPath, () => ReadMkvSubtitles(videoPath));
        if (ext is ".mp4" or ".m4v" or ".mov") return LoadCached(videoPath, () => ReadMp4Subtitles(videoPath));
        return null;
    }

    public static Track? LoadFile(string path)
    {
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return null;
        return LoadCached(path, () =>
        {
            var ext = Path.GetExtension(path).ToLowerInvariant();
            var content = ReadTextSmart(path);
            var cues = ext switch
            {
                ".srt" => ParseSrt(content),
                ".vtt" => ParseVtt(content),
                ".ass" or ".ssa" => ParseAss(content),
                _ => [],
            };
            if (cues.Count == 0) return null;
            return new Track(Path.GetFullPath(path), "字幕文件 " + Path.GetFileName(path), ext.TrimStart('.'), cues);
        });
    }

    private static Track? LoadCached(string path, Func<Track?> loader)
    {
        try
        {
            var full = Path.GetFullPath(path);
            var written = File.GetLastWriteTimeUtc(full);
            if (Cache.TryGetValue(full, out var hit) && hit.Written == written) return hit.Track;
            var track = loader();
            if (track is not null && track.Cues.Count > 0) Cache[full] = (written, track);
            return track;
        }
        catch (Exception error)
        {
            App.Log(error);
            return null;
        }
    }

    // FindBestSidecar 在同目录挑选与 stem 匹配的最佳英文外挂字幕
    public static string? FindBestSidecar(string directory, string stem)
    {
        var candidates = new List<(string Path, int Score)>();
        foreach (var file in Directory.EnumerateFiles(directory))
        {
            var ext = Path.GetExtension(file);
            if (!SubtitleExtensions.Contains(ext)) continue;
            var name = Path.GetFileNameWithoutExtension(file);
            if (!name.StartsWith(stem, StringComparison.OrdinalIgnoreCase)) continue;
            var suffix = name[stem.Length..];
            if (suffix.Length > 0 && suffix[0] is not ('.' or '_' or '-' or ' ')) continue;

            var score = 0;
            var lowerSuffix = suffix.ToLowerInvariant();
            if (Regex.IsMatch(lowerSuffix, @"(?:^|[._\-\s])(en|eng|en-us|en-gb|english)(?:$|[._\-\s])")) score += 100;
            else if (suffix.Length == 0) score += 70;
            else if (Regex.IsMatch(lowerSuffix, @"(?:^|[._\-\s])(zh|chs|cht|cn|sc|tc|ja|jpn|ko|kor|fr|de|es|ru)(?:$|[._\-\s])")) score -= 50;
            else score += 20;

            score += ext.ToLowerInvariant() switch { ".srt" => 12, ".vtt" => 10, ".ass" => 6, _ => 4 };
            candidates.Add((file, score));
        }
        return candidates.OrderByDescending(item => item.Score).Select(item => item.Path).FirstOrDefault();
    }

    private static string ReadTextSmart(string path)
    {
        var bytes = File.ReadAllBytes(path);
        if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) return Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);
        if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE) return Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2);
        if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF) return Encoding.BigEndianUnicode.GetString(bytes, 2, bytes.Length - 2);
        try { return new UTF8Encoding(false, true).GetString(bytes); }
        catch { return Encoding.Default.GetString(bytes); }
    }

    // —— SRT 解析 ——
    public static List<Cue> ParseSrt(string content)
    {
        var cues = new List<Cue>();
        if (string.IsNullOrWhiteSpace(content)) return cues;
        var blocks = Regex.Split(content.Replace("\r\n", "\n").Replace('\r', '\n').Trim(), @"\n\s*\n+");
        foreach (var block in blocks)
        {
            var lines = block.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).ToList();
            if (lines.Count < 2) continue;
            var timeIndex = lines.FindIndex(l => l.Contains("-->"));
            if (timeIndex < 0 || timeIndex + 1 >= lines.Count) continue;
            if (!TryParseTimeRange(lines[timeIndex], out var start, out var end)) continue;
            var text = CleanCueLines(lines.Skip(timeIndex + 1));
            if (text.Length > 0) cues.Add(new Cue(start, Math.Max(start, end), text));
        }
        cues.Sort((a, b) => a.Start.CompareTo(b.Start));
        return cues;
    }

    // —— WebVTT 解析 ——
    public static List<Cue> ParseVtt(string content)
    {
        var cues = new List<Cue>();
        if (string.IsNullOrWhiteSpace(content)) return cues;
        var blocks = Regex.Split(content.Replace("\r\n", "\n").Replace('\r', '\n').Trim(), @"\n\s*\n+");
        foreach (var block in blocks)
        {
            var trimmed = block.TrimStart();
            if (trimmed.StartsWith("WEBVTT", StringComparison.OrdinalIgnoreCase)
                || trimmed.StartsWith("NOTE", StringComparison.OrdinalIgnoreCase)
                || trimmed.StartsWith("STYLE", StringComparison.OrdinalIgnoreCase)
                || trimmed.StartsWith("REGION", StringComparison.OrdinalIgnoreCase)) continue;
            var lines = block.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).ToList();
            var timeIndex = lines.FindIndex(l => l.Contains("-->"));
            if (timeIndex < 0 || timeIndex + 1 >= lines.Count) continue;
            if (!TryParseTimeRange(lines[timeIndex], out var start, out var end)) continue;
            var text = CleanCueLines(lines.Skip(timeIndex + 1));
            if (text.Length > 0) cues.Add(new Cue(start, Math.Max(start, end), text));
        }
        cues.Sort((a, b) => a.Start.CompareTo(b.Start));
        return cues;
    }

    // —— ASS / SSA 解析 ——
    public static List<Cue> ParseAss(string content)
    {
        var cues = new List<Cue>();
        if (string.IsNullOrWhiteSpace(content)) return cues;
        var lines = content.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        int startCol = 1, endCol = 2, textCol = 9, fieldCount = 10;
        var inEvents = false;
        foreach (var raw in lines)
        {
            var line = raw.Trim();
            if (line.Length == 0 || line[0] == ';') continue;
            if (line[0] == '[') { inEvents = line.Equals("[Events]", StringComparison.OrdinalIgnoreCase); continue; }
            if (!inEvents) continue;
            if (line.StartsWith("Format:", StringComparison.OrdinalIgnoreCase))
            {
                var cols = line[7..].Split(',').Select(c => c.Trim().ToLowerInvariant()).ToList();
                fieldCount = cols.Count;
                if (cols.IndexOf("start") is var sc and >= 0) startCol = sc;
                if (cols.IndexOf("end") is var ec and >= 0) endCol = ec;
                if (cols.IndexOf("text") is var tc and >= 0) textCol = tc;
                continue;
            }
            if (!line.StartsWith("Dialogue:", StringComparison.OrdinalIgnoreCase)) continue;
            var payload = line[9..].TrimStart();
            var fields = SplitAssFields(payload, Math.Max(fieldCount, textCol + 1));
            if (fields.Count <= Math.Max(Math.Max(startCol, endCol), textCol)) continue;
            if (!TryParseAssTime(fields[startCol], out var start) || !TryParseAssTime(fields[endCol], out var end)) continue;
            var rawText = fields[textCol];
            var text = CleanAssText(rawText);
            if (text.Length > 0) cues.Add(new Cue(start, Math.Max(start, end), text));
        }
        cues.Sort((a, b) => a.Start.CompareTo(b.Start));
        return cues;
    }

    private static List<string> SplitAssFields(string payload, int totalFields)
    {
        var list = new List<string>(totalFields);
        var pos = 0;
        for (var i = 0; i < totalFields - 1; i++)
        {
            var comma = payload.IndexOf(',', pos);
            if (comma < 0) break;
            list.Add(payload[pos..comma].Trim());
            pos = comma + 1;
        }
        list.Add(payload[pos..]);
        return list;
    }

    private static string CleanAssText(string raw)
    {
        // 去掉 ASS 绘图指令（{\p1}...）和全部花括号样式标签
        if (Regex.IsMatch(raw, @"\{\\p[1-9]")) return "";
        var stripped = Regex.Replace(raw, @"\{[^}]*\}", "");
        stripped = stripped.Replace("\\h", " ");
        var lines = Regex.Split(stripped, @"\\[Nn]").Select(l => l.Trim()).Where(l => l.Length > 0);
        return CleanCueLines(lines);
    }

    // CleanCueLines 清理 HTML/样式标记，并在中英双语字幕中只保留英文行
    public static string CleanCueLines(IEnumerable<string> rawLines)
    {
        var cleaned = new List<string>();
        foreach (var line in rawLines)
        {
            var value = Regex.Replace(line, @"<[^>]+>", "");
            value = Regex.Replace(value, @"\{[^}]*\}", "");
            value = System.Net.WebUtility.HtmlDecode(value);
            value = Regex.Replace(value, @"\s+", " ").Trim();
            if (value.Length > 0) cleaned.Add(value);
        }
        if (cleaned.Count == 0) return "";
        var englishLines = cleaned.Where(SubtitleLocator.English).ToList();
        var chosen = englishLines.Count > 0 ? englishLines : cleaned;
        return Regex.Replace(string.Join(' ', chosen), @"\s{2,}", " ").Trim();
    }

    private static bool TryParseTimeRange(string line, out double start, out double end)
    {
        start = end = 0;
        var match = Regex.Match(line, @"(\d{1,2}:)?(\d{2}):(\d{2})[.,](\d{1,3})\s*-->\s*(\d{1,2}:)?(\d{2}):(\d{2})[.,](\d{1,3})");
        if (!match.Success) return false;
        start = ToSeconds(match.Groups[1].Value, match.Groups[2].Value, match.Groups[3].Value, match.Groups[4].Value);
        end = ToSeconds(match.Groups[5].Value, match.Groups[6].Value, match.Groups[7].Value, match.Groups[8].Value);
        return true;
    }

    private static bool TryParseAssTime(string text, out double seconds)
    {
        seconds = 0;
        var match = Regex.Match(text.Trim(), @"^(\d+):(\d{2}):(\d{2})[.,](\d{1,3})$");
        if (!match.Success) return false;
        var frac = match.Groups[4].Value;
        var ms = frac.Length == 2 ? int.Parse(frac) * 10 : frac.Length == 1 ? int.Parse(frac) * 100 : int.Parse(frac);
        seconds = int.Parse(match.Groups[1].Value) * 3600 + int.Parse(match.Groups[2].Value) * 60 + int.Parse(match.Groups[3].Value) + ms / 1000.0;
        return true;
    }

    private static double ToSeconds(string hourGroup, string min, string sec, string msRaw)
    {
        var hours = string.IsNullOrEmpty(hourGroup) ? 0 : int.Parse(hourGroup.TrimEnd(':'));
        var ms = msRaw.Length == 1 ? int.Parse(msRaw) * 100 : msRaw.Length == 2 ? int.Parse(msRaw) * 10 : int.Parse(msRaw);
        return hours * 3600 + int.Parse(min) * 60 + int.Parse(sec) + ms / 1000.0;
    }

    // —— MKV 内嵌文字字幕读取（轻量 EBML 解析，不解码音视频，跳过图片字幕）——
    private sealed record MkvTrackInfo(ulong Number, string Codec, string Language);

    public static Track? ReadMkvSubtitles(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 65536);
        ulong timecodeScale = 1_000_000;
        var textTracks = new List<MkvTrackInfo>();
        MkvTrackInfo? chosen = null;
        var cues = new List<Cue>();

        bool IsTextCodec(string codec) => codec is "S_TEXT/UTF8" or "S_TEXT/ASS" or "S_TEXT/SSA" or "S_TEXT/WEBVTT";

        while (stream.Position < stream.Length)
        {
            if (!ReadEbmlId(stream, out var id) || !ReadEbmlSize(stream, out var size, out var unknown)) break;
            var contentStart = stream.Position;
            var contentEnd = unknown ? stream.Length : Math.Min(stream.Length, contentStart + (long)size);

            if (id == 0x18538067) // Segment
            {
                while (stream.Position < contentEnd)
                {
                    if (!ReadEbmlId(stream, out var childId) || !ReadEbmlSize(stream, out var childSize, out var childUnknown)) break;
                    var childStart = stream.Position;
                    var childEnd = childUnknown ? contentEnd : Math.Min(contentEnd, childStart + (long)childSize);

                    if (childId == 0x1549A966) // Info
                    {
                        ParseMkvInfo(stream, childEnd, ref timecodeScale);
                    }
                    else if (childId == 0x1654AE6B) // Tracks
                    {
                        ParseMkvTracks(stream, childEnd, textTracks, IsTextCodec);
                        chosen = textTracks
                            .OrderByDescending(t => t.Language is "eng" or "en" ? 3 : t.Language is "" or "und" ? 2 : 1)
                            .ThenByDescending(t => t.Codec is "S_TEXT/UTF8" or "S_TEXT/WEBVTT" ? 2 : 1)
                            .FirstOrDefault();
                        if (chosen is null) return null; // 只有图片字幕或没有字幕轨道，提前结束不扫描整文件
                    }
                    else if (childId == 0x1F43B675 && chosen is not null) // Cluster
                    {
                        ParseMkvCluster(stream, childEnd, timecodeScale, chosen, cues);
                    }
                    stream.Position = childEnd;
                }
                break;
            }
            stream.Position = contentEnd;
        }

        if (chosen is null || cues.Count == 0) return null;
        cues.Sort((a, b) => a.Start.CompareTo(b.Start));
        // 补全没有 BlockDuration 的字幕结束时间
        for (var i = 0; i < cues.Count; i++)
        {
            if (cues[i].End > cues[i].Start + 0.01) continue;
            var fallbackEnd = i + 1 < cues.Count ? Math.Min(cues[i + 1].Start, cues[i].Start + 4.0) : cues[i].Start + 3.0;
            cues[i] = cues[i] with { End = Math.Max(cues[i].Start + 0.4, fallbackEnd) };
        }
        return new Track(Path.GetFullPath(path), "内嵌字幕 " + Path.GetFileName(path), "mkv", cues);
    }

    private static void ParseMkvInfo(Stream stream, long end, ref ulong timecodeScale)
    {
        while (stream.Position < end)
        {
            if (!ReadEbmlId(stream, out var id) || !ReadEbmlSize(stream, out var size, out var unknown)) break;
            var next = unknown ? end : Math.Min(end, stream.Position + (long)size);
            if (id == 0x2AD7B1 && size is > 0 and <= 8) timecodeScale = ReadUIntBigEndian(stream, (int)size);
            stream.Position = next;
        }
    }

    private static void ParseMkvTracks(Stream stream, long end, List<MkvTrackInfo> output, Func<string, bool> isText)
    {
        while (stream.Position < end)
        {
            if (!ReadEbmlId(stream, out var id) || !ReadEbmlSize(stream, out var size, out var unknown)) break;
            var next = unknown ? end : Math.Min(end, stream.Position + (long)size);
            if (id == 0xAE) // TrackEntry
            {
                ulong number = 0, type = 0;
                string codec = "", lang = "";
                while (stream.Position < next)
                {
                    if (!ReadEbmlId(stream, out var fid) || !ReadEbmlSize(stream, out var fsize, out var funk)) break;
                    var fnext = funk ? next : Math.Min(next, stream.Position + (long)fsize);
                    if (fid == 0xD7 && fsize is > 0 and <= 8) number = ReadUIntBigEndian(stream, (int)fsize);
                    else if (fid == 0x83 && fsize is > 0 and <= 8) type = ReadUIntBigEndian(stream, (int)fsize);
                    else if (fid == 0x86 && fsize is > 0 and <= 64) codec = ReadUtf8(stream, (int)fsize);
                    else if (fid == 0x22B59C && fsize is > 0 and <= 32) lang = ReadUtf8(stream, (int)fsize).ToLowerInvariant();
                    stream.Position = fnext;
                }
                if (type == 17 && number > 0 && isText(codec)) output.Add(new MkvTrackInfo(number, codec, lang));
            }
            stream.Position = next;
        }
    }

    private static void ParseMkvCluster(Stream stream, long end, ulong scale, MkvTrackInfo track, List<Cue> cues)
    {
        ulong clusterTimecode = 0;
        var scaleSeconds = scale / 1_000_000_000.0;
        while (stream.Position < end)
        {
            if (!ReadEbmlId(stream, out var id) || !ReadEbmlSize(stream, out var size, out var unknown)) break;
            var next = unknown ? end : Math.Min(end, stream.Position + (long)size);
            if (id == 0xE7 && size is > 0 and <= 8)
            {
                clusterTimecode = ReadUIntBigEndian(stream, (int)size);
            }
            else if (id == 0xA3 && size is > 4 and < 65536) // SimpleBlock
            {
                if (TryReadMkvBlock(stream, next, track, clusterTimecode, scaleSeconds, null) is { } cue) cues.Add(cue);
            }
            else if (id == 0xA0) // BlockGroup
            {
                byte[]? blockBytes = null;
                ulong? durationTicks = null;
                while (stream.Position < next)
                {
                    if (!ReadEbmlId(stream, out var gid) || !ReadEbmlSize(stream, out var gsize, out var gunk)) break;
                    var gnext = gunk ? next : Math.Min(next, stream.Position + (long)gsize);
                    if (gid == 0xA1 && gsize is > 4 and < 65536)
                    {
                        blockBytes = new byte[gsize];
                        if (stream.Read(blockBytes, 0, blockBytes.Length) != blockBytes.Length) blockBytes = null;
                    }
                    else if (gid == 0x9B && gsize is > 0 and <= 8)
                    {
                        durationTicks = ReadUIntBigEndian(stream, (int)gsize);
                    }
                    stream.Position = gnext;
                }
                if (blockBytes is not null)
                {
                    using var ms = new MemoryStream(blockBytes);
                    double? dur = durationTicks is { } d ? d * scaleSeconds : null;
                    if (TryReadMkvBlock(ms, blockBytes.Length, track, clusterTimecode, scaleSeconds, dur) is { } cue) cues.Add(cue);
                }
            }
            stream.Position = next;
        }
    }

    private static Cue? TryReadMkvBlock(Stream stream, long end, MkvTrackInfo track, ulong clusterTimecode, double scaleSeconds, double? durationSeconds)
    {
        if (!ReadEbmlSize(stream, out var trackNum, out _)) return null;
        if (trackNum != track.Number) return null;
        var header = new byte[3];
        if (stream.Read(header, 0, 3) != 3) return null;
        var relTime = (short)((header[0] << 8) | header[1]);
        var payloadLen = (int)(end - stream.Position);
        if (payloadLen <= 0 || payloadLen > 32768) return null;
        var payload = ReadUtf8(stream, payloadLen);
        string text;
        if (track.Codec is "S_TEXT/ASS" or "S_TEXT/SSA")
        {
            // Matroska ASS block 格式：ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text
            var idx = -1;
            var commas = 0;
            for (var i = 0; i < payload.Length && commas < 8; i++)
                if (payload[i] == ',') { commas++; idx = i; }
            var body = commas == 8 && idx + 1 < payload.Length ? payload[(idx + 1)..] : payload;
            text = CleanAssText(body);
        }
        else
        {
            text = CleanCueLines(payload.Replace("\r\n", "\n").Split('\n'));
        }
        if (text.Length == 0) return null;
        var start = Math.Max(0, ((long)clusterTimecode + relTime) * scaleSeconds);
        var endSec = durationSeconds is { } d && d > 0 ? start + d : start;
        return new Cue(start, endSec, text);
    }

    private static bool ReadEbmlId(Stream s, out uint id)
    {
        id = 0;
        var first = s.ReadByte();
        if (first < 0) return false;
        int len = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 : first >= 0x10 ? 4 : 0;
        if (len == 0) return false;
        id = (uint)first;
        for (var i = 1; i < len; i++)
        {
            var b = s.ReadByte();
            if (b < 0) return false;
            id = (id << 8) | (uint)b;
        }
        return true;
    }

    private static bool ReadEbmlSize(Stream s, out ulong size, out bool unknown)
    {
        size = 0; unknown = false;
        var first = s.ReadByte();
        if (first <= 0) return false;
        var len = 1;
        var mask = 0x80;
        while (len <= 8 && (first & mask) == 0) { mask >>= 1; len++; }
        if (len > 8) return false;
        size = (ulong)(first & (mask - 1));
        ulong allOnes = (ulong)(mask - 1);
        for (var i = 1; i < len; i++)
        {
            var b = s.ReadByte();
            if (b < 0) return false;
            size = (size << 8) | (uint)b;
            allOnes = (allOnes << 8) | 0xFF;
        }
        unknown = size == allOnes;
        return true;
    }

    private static ulong ReadUIntBigEndian(Stream s, int count)
    {
        ulong value = 0;
        for (var i = 0; i < count; i++) { var b = s.ReadByte(); if (b < 0) break; value = (value << 8) | (uint)b; }
        return value;
    }

    private static string ReadUtf8(Stream s, int count)
    {
        var bytes = new byte[count];
        var read = s.Read(bytes, 0, count);
        return Encoding.UTF8.GetString(bytes, 0, read).TrimEnd('\0');
    }

    // —— MP4 / M4V 内嵌文字字幕读取（tx3g / text 轨道）——
    public static Track? ReadMp4Subtitles(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 32768);
        List<Cue>? bestCues = null;
        var bestScore = -1;

        while (TryReadBox(stream, stream.Length, out var type, out var bodyStart, out var boxEnd))
        {
            if (type == "moov")
            {
                stream.Position = bodyStart;
                while (TryReadBox(stream, boxEnd, out var child, out var cStart, out var cEnd))
                {
                    if (child == "trak")
                    {
                        var parsed = TryParseMp4TextTrack(stream, cStart, cEnd);
                        if (parsed is { } hit && hit.Score > bestScore && hit.Cues.Count > 0)
                        {
                            bestScore = hit.Score;
                            bestCues = hit.Cues;
                        }
                    }
                    stream.Position = cEnd;
                }
                break;
            }
            stream.Position = boxEnd;
        }

        if (bestCues is null || bestCues.Count == 0) return null;
        return new Track(Path.GetFullPath(path), "内嵌字幕 " + Path.GetFileName(path), "mp4", bestCues);
    }

    private static (int Score, List<Cue> Cues)? TryParseMp4TextTrack(FileStream stream, long trakStart, long trakEnd)
    {
        stream.Position = trakStart;
        long mdiaStart = -1, mdiaEnd = -1;
        while (TryReadBox(stream, trakEnd, out var type, out var s, out var e))
        {
            if (type == "mdia") { mdiaStart = s; mdiaEnd = e; break; }
            stream.Position = e;
        }
        if (mdiaStart < 0) return null;

        uint timescale = 1000;
        var lang = "";
        var handler = "";
        long stblStart = -1, stblEnd = -1;
        stream.Position = mdiaStart;
        while (TryReadBox(stream, mdiaEnd, out var type, out var s, out var e))
        {
            if (type == "mdhd")
            {
                var ver = stream.ReadByte();
                stream.Position += 3;
                if (ver == 1) { stream.Position += 16; timescale = (uint)ReadUIntBigEndian(stream, 4); stream.Position += 8; }
                else { stream.Position += 8; timescale = (uint)ReadUIntBigEndian(stream, 4); stream.Position += 4; }
                var packedLang = (ushort)ReadUIntBigEndian(stream, 2);
                lang = new string([(char)(((packedLang >> 10) & 0x1F) + 0x60), (char)(((packedLang >> 5) & 0x1F) + 0x60), (char)((packedLang & 0x1F) + 0x60)]).ToLowerInvariant();
            }
            else if (type == "hdlr" && e - s >= 12)
            {
                stream.Position = s + 8;
                handler = ReadUtf8(stream, 4);
            }
            else if (type == "minf")
            {
                stream.Position = s;
                while (TryReadBox(stream, e, out var mt, out var ms, out var me))
                {
                    if (mt == "stbl") { stblStart = ms; stblEnd = me; break; }
                    stream.Position = me;
                }
            }
            stream.Position = e;
        }

        if (handler is not ("sbtl" or "text") || stblStart < 0 || timescale == 0) return null;

        var stts = new List<(uint Count, uint Delta)>();
        var stsc = new List<(uint FirstChunk, uint SamplesPerChunk)>();
        var sizes = new List<uint>();
        var offsets = new List<long>();
        var validCodec = false;

        stream.Position = stblStart;
        while (TryReadBox(stream, stblEnd, out var type, out var s, out var e))
        {
            if (type == "stsd" && e - s >= 16)
            {
                stream.Position = s + 12;
                var format = ReadUtf8(stream, 4);
                validCodec = format is "tx3g" or "text";
            }
            else if (type == "stts" && e - s >= 8)
            {
                stream.Position = s + 4;
                var n = (uint)ReadUIntBigEndian(stream, 4);
                for (uint i = 0; i < n && stream.Position + 8 <= e; i++)
                    stts.Add(((uint)ReadUIntBigEndian(stream, 4), (uint)ReadUIntBigEndian(stream, 4)));
            }
            else if (type == "stsc" && e - s >= 8)
            {
                stream.Position = s + 4;
                var n = (uint)ReadUIntBigEndian(stream, 4);
                for (uint i = 0; i < n && stream.Position + 12 <= e; i++)
                {
                    var fc = (uint)ReadUIntBigEndian(stream, 4);
                    var spc = (uint)ReadUIntBigEndian(stream, 4);
                    stream.Position += 4;
                    stsc.Add((fc, spc));
                }
            }
            else if (type == "stsz" && e - s >= 12)
            {
                stream.Position = s + 4;
                var fixedSize = (uint)ReadUIntBigEndian(stream, 4);
                var n = Math.Min(50000u, (uint)ReadUIntBigEndian(stream, 4));
                if (fixedSize > 0) for (uint i = 0; i < n; i++) sizes.Add(fixedSize);
                else for (uint i = 0; i < n && stream.Position + 4 <= e; i++) sizes.Add((uint)ReadUIntBigEndian(stream, 4));
            }
            else if (type == "stco" && e - s >= 8)
            {
                stream.Position = s + 4;
                var n = (uint)ReadUIntBigEndian(stream, 4);
                for (uint i = 0; i < n && stream.Position + 4 <= e; i++) offsets.Add((long)ReadUIntBigEndian(stream, 4));
            }
            else if (type == "co64" && e - s >= 8)
            {
                stream.Position = s + 4;
                var n = (uint)ReadUIntBigEndian(stream, 4);
                for (uint i = 0; i < n && stream.Position + 8 <= e; i++) offsets.Add((long)ReadUIntBigEndian(stream, 8));
            }
            stream.Position = e;
        }

        if (!validCodec || sizes.Count == 0 || offsets.Count == 0 || stsc.Count == 0) return null;

        var durations = new List<uint>(sizes.Count);
        foreach (var (count, delta) in stts)
            for (uint i = 0; i < count && durations.Count < sizes.Count; i++) durations.Add(delta);

        var cues = new List<Cue>();
        long timeTicks = 0;
        var sampleIndex = 0;
        for (var chunk = 0; chunk < offsets.Count && sampleIndex < sizes.Count; chunk++)
        {
            var chunkNo = (uint)(chunk + 1);
            uint spc = stsc[0].SamplesPerChunk;
            for (var i = stsc.Count - 1; i >= 0; i--)
                if (chunkNo >= stsc[i].FirstChunk) { spc = stsc[i].SamplesPerChunk; break; }
            var pos = offsets[chunk];
            for (uint s = 0; s < spc && sampleIndex < sizes.Count; s++, sampleIndex++)
            {
                var sampleSize = sizes[sampleIndex];
                var dur = sampleIndex < durations.Count ? durations[sampleIndex] : 0u;
                if (sampleSize >= 2 && sampleSize < 16384 && pos + sampleSize <= stream.Length)
                {
                    stream.Position = pos;
                    var textLen = (int)ReadUIntBigEndian(stream, 2);
                    if (textLen > 0 && textLen <= sampleSize - 2)
                    {
                        var raw = ReadUtf8(stream, textLen);
                        var text = CleanCueLines(raw.Replace("\r\n", "\n").Split('\n'));
                        if (text.Length > 0)
                            cues.Add(new Cue(timeTicks / (double)timescale, (timeTicks + dur) / (double)timescale, text));
                    }
                }
                pos += sampleSize;
                timeTicks += dur;
            }
        }
        var score = lang is "eng" ? 3 : lang is "" or "und" ? 2 : 1;
        return (score, cues);
    }

    private static bool TryReadBox(Stream s, long limit, out string type, out long bodyStart, out long boxEnd)
    {
        type = ""; bodyStart = 0; boxEnd = 0;
        if (s.Position + 8 > limit) return false;
        var boxStart = s.Position;
        var size = ReadUIntBigEndian(s, 4);
        type = ReadUtf8(s, 4);
        if (size == 1)
        {
            if (s.Position + 8 > limit) return false;
            size = ReadUIntBigEndian(s, 8);
        }
        else if (size == 0) size = (ulong)(limit - boxStart);
        if (size < 8) return false;
        bodyStart = s.Position;
        boxEnd = Math.Min(limit, boxStart + (long)size);
        return boxEnd > boxStart;
    }

    // —— 进程启动参数读取（纯 Win32 NtQueryInformationProcess，无需 WMI/外部依赖）——
    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_BASIC_INFORMATION { public IntPtr Reserved1, PebBaseAddress, Reserved2_0, Reserved2_1, UniqueProcessId, Reserved3; }
    [StructLayout(LayoutKind.Sequential)]
    private struct UNICODE_STRING { public ushort Length, MaximumLength; public IntPtr Buffer; }

    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool ReadProcessMemory(IntPtr handle, IntPtr address, byte[] buffer, int size, out IntPtr read);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("ntdll.dll")] private static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, ref PROCESS_BASIC_INFORMATION info, int length, out int returnLength);

    public static string? ReadProcessCommandLine(uint pid)
    {
        const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, PROCESS_VM_READ = 0x0010;
        var handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, false, pid);
        if (handle == IntPtr.Zero) return null;
        try
        {
            var pbi = new PROCESS_BASIC_INFORMATION();
            if (NtQueryInformationProcess(handle, 0, ref pbi, Marshal.SizeOf<PROCESS_BASIC_INFORMATION>(), out _) != 0 || pbi.PebBaseAddress == IntPtr.Zero)
                return null;
            // x64 PEB: ProcessParameters 位于偏移 0x20，RTL_USER_PROCESS_PARAMETERS.CommandLine 位于偏移 0x70
            var ptrBuf = new byte[8];
            if (!ReadProcessMemory(handle, pbi.PebBaseAddress + 0x20, ptrBuf, 8, out _)) return null;
            var procParams = new IntPtr(BitConverter.ToInt64(ptrBuf, 0));
            if (procParams == IntPtr.Zero) return null;
            var usBuf = new byte[16];
            if (!ReadProcessMemory(handle, procParams + 0x70, usBuf, 16, out _)) return null;
            var byteLen = BitConverter.ToUInt16(usBuf, 0);
            var strPtr = new IntPtr(BitConverter.ToInt64(usBuf, 8));
            if (byteLen == 0 || byteLen > 32768 || strPtr == IntPtr.Zero) return null;
            var textBuf = new byte[byteLen];
            if (!ReadProcessMemory(handle, strPtr, textBuf, byteLen, out _)) return null;
            return Encoding.Unicode.GetString(textBuf);
        }
        catch { return null; }
        finally { CloseHandle(handle); }
    }

    public static List<string> ExtractFileArguments(string commandLine)
    {
        var results = new List<string>();
        foreach (Match match in Regex.Matches(commandLine, "\"([^\"]+)\"|([^\\s\"]+)"))
        {
            var arg = (match.Groups[1].Success ? match.Groups[1].Value : match.Groups[2].Value).Trim();
            if (arg.Length > 3 && !arg.StartsWith('-')) results.Add(arg);
        }
        // 跳过第 0 个（通常是播放器 exe 自身）
        return results.Count > 1 ? results.Skip(1).ToList() : results;
    }

    // —— Windows「最近使用的文件」(.lnk) 查找 ——
    private static string StripPlayerSuffix(string title)
    {
        if (string.IsNullOrWhiteSpace(title)) return "";
        var value = Regex.Replace(title, @"\s*[-–—]\s*(?:PotPlayer.*|VLC media player|媒体播放器|Media Player|Movies & TV|电影和电视|MPC-HC.*|MPC-BE.*|mpv|KMPlayer.*)$", "", RegexOptions.IgnoreCase).Trim();
        return value;
    }

    private static string? FindInRecentFolder(string titleStem)
    {
        try
        {
            var recent = Environment.GetFolderPath(Environment.SpecialFolder.Recent);
            if (!Directory.Exists(recent)) return null;
            var needle = Path.GetFileNameWithoutExtension(titleStem);
            if (needle.Length < 2) return null;
            var files = new DirectoryInfo(recent).EnumerateFiles("*.lnk").OrderByDescending(f => f.LastWriteTimeUtc).Take(80);
            foreach (var lnk in files)
            {
                var baseName = Path.GetFileNameWithoutExtension(lnk.Name);
                var baseStem = Path.GetFileNameWithoutExtension(baseName);
                if (!baseName.Contains(needle, StringComparison.OrdinalIgnoreCase) && !needle.Contains(baseStem, StringComparison.OrdinalIgnoreCase)) continue;
                if (ResolveLnkTarget(lnk.FullName) is { } target && VideoExtensions.Contains(Path.GetExtension(target)) && File.Exists(target))
                    return target;
            }
        }
        catch { }
        return null;
    }

    // ResolveLnkTarget 解析 Windows Shell Link (.lnk) 二进制结构中的本地目标路径，不依赖 COM
    public static string? ResolveLnkTarget(string lnkPath)
    {
        try
        {
            var data = File.ReadAllBytes(lnkPath);
            if (data.Length < 0x4C || BitConverter.ToUInt32(data, 0) != 0x0000004C) return null;
            var flags = BitConverter.ToUInt32(data, 0x14);
            var offset = 0x4C;
            if ((flags & 0x01) != 0) // HasLinkTargetIDList
            {
                if (offset + 2 > data.Length) return null;
                var idListSize = BitConverter.ToUInt16(data, offset);
                offset += 2 + idListSize;
            }
            if ((flags & 0x02) == 0 || offset + 28 > data.Length) return null; // HasLinkInfo
            var infoStart = offset;
            var infoSize = (int)BitConverter.ToUInt32(data, infoStart);
            var headerSize = (int)BitConverter.ToUInt32(data, infoStart + 4);
            var infoFlags = BitConverter.ToUInt32(data, infoStart + 8);
            if ((infoFlags & 0x01) == 0 || infoStart + infoSize > data.Length) return null; // VolumeIDAndLocalBasePath

            if (headerSize >= 0x24 && infoStart + 0x24 <= data.Length)
            {
                var unicodeBaseOffset = (int)BitConverter.ToUInt32(data, infoStart + 0x1C);
                var unicodeSuffixOffset = (int)BitConverter.ToUInt32(data, infoStart + 0x20);
                if (unicodeBaseOffset > 0 && infoStart + unicodeBaseOffset < infoStart + infoSize)
                {
                    var baseStr = ReadNullTerminatedUtf16(data, infoStart + unicodeBaseOffset, infoStart + infoSize);
                    var suffixStr = unicodeSuffixOffset > 0 ? ReadNullTerminatedUtf16(data, infoStart + unicodeSuffixOffset, infoStart + infoSize) : "";
                    return baseStr + suffixStr;
                }
            }
            var ansiBaseOffset = (int)BitConverter.ToUInt32(data, infoStart + 0x10);
            var ansiSuffixOffset = (int)BitConverter.ToUInt32(data, infoStart + 0x18);
            if (ansiBaseOffset > 0 && infoStart + ansiBaseOffset < infoStart + infoSize)
            {
                var baseStr = ReadNullTerminatedAnsi(data, infoStart + ansiBaseOffset, infoStart + infoSize);
                var suffixStr = ansiSuffixOffset > 0 ? ReadNullTerminatedAnsi(data, infoStart + ansiSuffixOffset, infoStart + infoSize) : "";
                return baseStr + suffixStr;
            }
        }
        catch { }
        return null;
    }

    private static string ReadNullTerminatedUtf16(byte[] data, int start, int limit)
    {
        var end = start;
        while (end + 1 < limit && (data[end] != 0 || data[end + 1] != 0)) end += 2;
        return Encoding.Unicode.GetString(data, start, Math.Max(0, end - start));
    }

    private static string ReadNullTerminatedAnsi(byte[] data, int start, int limit)
    {
        var end = start;
        while (end < limit && data[end] != 0) end++;
        return Encoding.Default.GetString(data, start, Math.Max(0, end - start));
    }
}
