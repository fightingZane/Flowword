using System.Text.RegularExpressions;
using Windows.Foundation;

namespace FlowWord.Core;

// SubtitleLocator 从点击时刻的屏幕画面里找出视频字幕：
// 1. 用户为这个程序框过字幕位置时直接用；2. 全屏播放时看整块屏幕下半部；3. 窗口播放时比较两帧找出画面在动的区域（视频），看它的下半部；
// 再用本机文字识别读出这一带的所有文字行，挑出居中、靠下、字号大的英文行，最后对这几行单独精读一遍
internal static class SubtitleLocator
{
    public sealed record Found(string Text, Win32.RECT Box, byte[] Pixels, int Width, int Height, string Method);
    public static string LastDebug { get; private set; } = "";

    // ReadBand 快速跟随只识别已定位的字幕带，不触发英文复核
    public static async Task<Found?> ReadBand(Win32.RECT bounds, double scale)
    {
        if (bounds.Width < 20 || bounds.Height < 12) return null;
        var shot = ScreenCapture.Capture(bounds, scale);
        var lines = (await OcrService.RecognizeLines(shot.Pixels, shot.Width, shot.Height)).Where(line => English(line.Text)).ToList();
        var chosen = Pick(lines, shot.Width, shot.Height);
        var text = Clean(string.Join(' ', chosen.Select(line => line.Text)));
        if (!English(text)) return null;
        var box = Union(chosen.Select(line => line.Box));
        var crop = Intersect(new Rect(box.Left - 10, box.Top - 7, box.Width + 20, box.Height + 14), new Rect(0, 0, shot.Width, shot.Height));
        var picture = shot.Crop((int)crop.Left, (int)crop.Top, (int)crop.Width, (int)crop.Height);
        var screen = new Win32.RECT { Left = bounds.Left + (int)crop.Left, Top = bounds.Top + (int)crop.Top, Right = bounds.Left + (int)crop.Right, Bottom = bounds.Top + (int)crop.Bottom };
        return new Found(text, screen, picture.Pixels, picture.Width, picture.Height, "follow");
    }

    public static bool SameLine(string first, string second)
    {
        var left = Regex.Replace(first.ToLowerInvariant(), "[^a-z0-9]", "");
        var right = Regex.Replace(second.ToLowerInvariant(), "[^a-z0-9]", "");
        if (left == right) return true;
        var length = Math.Max(left.Length, right.Length);
        if (length == 0 || Math.Abs(left.Length - right.Length) > length * 0.2) return false;
        var previous = Enumerable.Range(0, right.Length + 1).ToArray();
        var row = new int[right.Length + 1];
        for (var i = 1; i <= left.Length; i++)
        {
            row[0] = i;
            for (var j = 1; j <= right.Length; j++) row[j] = Math.Min(Math.Min(row[j - 1] + 1, previous[j] + 1), previous[j - 1] + (left[i - 1] == right[j - 1] ? 0 : 1));
            (previous, row) = (row, previous);
        }
        return previous[^1] <= length * 0.2;
    }

    // Locate 在 shot（点击时刻的整屏画面）里找字幕；window 为播放窗口边框，second 为稍后的第二帧（用于找动的区域），region 为保存过的字幕位置（屏幕物理像素）
    public static async Task<Found?> Locate(ScreenShot shot, Win32.RECT window, ScreenShot? second, Win32.RECT? region)
    {
        var screen = new Rect(0, 0, shot.Width, shot.Height);
        var win = Intersect(new Rect(window.Left - shot.Bounds.Left, window.Top - shot.Bounds.Top, window.Width, window.Height), screen);
        if (win.Width < 40 || win.Height < 40) win = screen;
        Rect area; string method; Rect? video = null; double? center = null;
        if (region is { } saved) { area = Intersect(new Rect(saved.Left - shot.Bounds.Left, saved.Top - shot.Bounds.Top, saved.Width, saved.Height), screen); method = "saved"; }
        else if (win.Width * win.Height >= screen.Width * screen.Height * 0.9) { area = new Rect(screen.X, screen.Height * 0.45, screen.Width, screen.Height * 0.55); method = "fullscreen"; }
        else if (second is not null && Motion(shot, second, win) is { } moving)
        {
            // 动的区域可能只是画面的一部分（例如只有人物在动），字幕常在它下方、比它宽，所以向下、向两侧多看一些
            var top = moving.Top + moving.Height * 0.4; var bottom = Math.Min(win.Bottom, moving.Bottom + moving.Height * 0.4);
            var left = Math.Max(win.Left, moving.Left - moving.Width * 0.25); var right = Math.Min(win.Right, moving.Right + moving.Width * 0.25);
            area = new Rect(left, top, right - left, Math.Max(20, bottom - top)); method = "motion"; video = moving; center = moving.X + moving.Width / 2 - left;
        }
        else { area = new Rect(win.X, win.Y + win.Height * 0.35, win.Width, win.Height * 0.65); method = "window"; }
        if (area.Width < 20 || area.Height < 12) return null;

        var (pixels, width, height) = shot.Crop((int)area.X, (int)area.Y, (int)area.Width, (int)area.Height);
        var lines = (await OcrService.RecognizeLines(pixels, width, height)).Where(line => English(line.Text)).ToList();
        // 视频区域内的行优先（字幕画在视频上），视频下方的标题、正文降权
        var inside = video is { } box0 ? new Rect(box0.X - area.X, box0.Y - area.Y, box0.Width, box0.Height) : (Rect?)null;
        var cluster = method == "saved" ? lines : Pick(lines, width, height, inside, center);
        LastDebug = $"{method} win={win.X:0},{win.Y:0} {win.Width:0}x{win.Height:0} video={(video is { } v ? $"{v.X:0},{v.Y:0} {v.Width:0}x{v.Height:0}" : "-")} area={area.X:0},{area.Y:0} {area.Width:0}x{area.Height:0} lines=[{string.Join(" | ", lines.Select(line => line.Text))}] picked=[{string.Join(" | ", cluster.Select(line => line.Text))}]";
        if (cluster.Count == 0) return null;
        var box = Union(cluster.Select(line => line.Box));
        var pad = Math.Max(6, cluster.Max(line => line.Box.Height) * 0.45);
        var crop = Intersect(new Rect(area.X + box.X - pad * 1.6, area.Y + box.Y - pad, box.Width + pad * 3.2, box.Height + pad * 2), screen);
        var piece = shot.Crop((int)crop.X, (int)crop.Y, (int)crop.Width, (int)crop.Height);
        var text = Clean(await OcrService.Best(piece.Pixels, piece.Width, piece.Height, 5000));
        LastDebug += $" best=({OcrService.LastReviewDebug})";
        if (!English(text)) text = Clean(string.Join(" ", cluster.Select(line => line.Text)));
        if (!English(text)) return null;
        var screenBox = new Win32.RECT { Left = shot.Bounds.Left + (int)crop.X, Top = shot.Bounds.Top + (int)crop.Y, Right = shot.Bounds.Left + (int)crop.Right, Bottom = shot.Bounds.Top + (int)crop.Bottom };
        return new Found(text, screenBox, piece.Pixels, piece.Width, piece.Height, method);
    }

    // Pick 从识别出的行里挑字幕：越居中、越靠下、字越大分越高；再把上下相邻、同样居中且字号相近的行并进来（两行字幕）
    public static List<OcrLineBox> Pick(List<OcrLineBox> lines, double width, double height, Rect? inside = null, double? centerX = null)
    {
        lines = lines.Where(line => !Regex.IsMatch(line.Text, @"\d{1,2}:\d{2}") && line.Box.Height >= 6).ToList();
        if (lines.Count == 0) return lines;
        var median = lines.Select(line => line.Box.Height).OrderBy(value => value).ElementAt(lines.Count / 2);
        double Score(OcrLineBox line)
        {
            var center = line.Box.X + line.Box.Width / 2;
            var centered = 1 - Math.Min(1, Math.Abs(center - (centerX ?? width / 2)) / width * 3);
            var low = (line.Box.Bottom) / height;
            var size = Math.Min(2, line.Box.Height / median);
            var within = inside is { } video && line.Box.Y + line.Box.Height / 2 >= video.Top && line.Box.Y + line.Box.Height / 2 <= video.Bottom ? 1.5 : 0;
            return centered * 2 + low + size * 0.8 + Math.Min(1, line.Words.Count / 4.0) * 0.4 + within;
        }
        var best = lines.OrderByDescending(Score).First();
        var cluster = new List<OcrLineBox> { best };
        var bestCenter = best.Box.X + best.Box.Width / 2;
        bool Inside(OcrLineBox line) => inside is not { } video || line.Box.Y + line.Box.Height / 2 >= video.Top && line.Box.Y + line.Box.Height / 2 <= video.Bottom;
        bool Fits(OcrLineBox line) => Math.Abs(line.Box.X + line.Box.Width / 2 - bestCenter) < width * 0.2 && line.Box.Height > best.Box.Height * 0.6 && line.Box.Height < best.Box.Height * 1.6 && (Inside(line) || !Inside(best));
        for (var grown = true; grown;)
        {
            grown = false;
            var top = cluster.Min(line => line.Box.Top); var bottom = cluster.Max(line => line.Box.Bottom);
            foreach (var line in lines.Except(cluster).Where(Fits))
                if (line.Box.Bottom <= top + 2 && top - line.Box.Bottom < best.Box.Height * 1.2 || line.Box.Top >= bottom - 2 && line.Box.Top - bottom < best.Box.Height * 1.2) { cluster.Add(line); grown = true; break; }
        }
        return cluster.OrderBy(line => line.Box.Top).ToList();
    }

    // Motion 比较两帧，找出 win 范围内画面在变化的区域（正在播放的视频）；变化太少时返回 null
    public static Rect? Motion(ScreenShot first, ScreenShot second, Rect win)
    {
        if (first.Width != second.Width || first.Height != second.Height) return null;
        const int cell = 16;
        int left = int.MaxValue, top = int.MaxValue, right = -1, bottom = -1, changed = 0;
        for (var y = (int)win.Top; y + cell <= (int)win.Bottom; y += cell)
            for (var x = (int)win.Left; x + cell <= (int)win.Right; x += cell)
            {
                long diff = 0; var samples = 0;
                for (var sy = y + 2; sy < y + cell; sy += 4)
                    for (var sx = x + 2; sx < x + cell; sx += 4)
                    {
                        var index = (sy * first.Width + sx) * 4;
                        diff += Math.Abs(first.Pixels[index] - second.Pixels[index]) + Math.Abs(first.Pixels[index + 1] - second.Pixels[index + 1]) + Math.Abs(first.Pixels[index + 2] - second.Pixels[index + 2]);
                        samples++;
                    }
                if (diff / Math.Max(1, samples) < 24) continue;
                changed++; left = Math.Min(left, x); top = Math.Min(top, y); right = Math.Max(right, x + cell); bottom = Math.Max(bottom, y + cell);
            }
        if (changed < 8 || right < 0) return null;
        var box = new Rect(left, top, right - left, bottom - top);
        return box.Width * box.Height >= win.Width * win.Height * 0.04 && box.Width >= 160 ? box : null;
    }

    // English 至少两个英文字母，且英文字母占字母的多数
    public static bool English(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return false;
        var latin = text.Count(c => c is >= 'A' and <= 'Z' or >= 'a' and <= 'z'); var letters = text.Count(char.IsLetter);
        return latin >= 2 && latin >= letters * 0.6;
    }

    // Clean 把多行字幕拼成一句，去掉行首的说话人破折号、底框边缘杂符，并修正句中把 I 误认成 | / l 的常见错误
    public static string Clean(string? text)
    {
        var value = Regex.Replace(text ?? "", @"\s*\n+\s*", " ");
        value = Regex.Replace(value, @"^\s*[-–—]\s*", "");
        // 句首或句中紧贴缩写/英文词的 | / ¦ / l（如 "So | bought more"、"l'm"）在英文字幕里几乎总是大写 I
        value = Regex.Replace(value, @"(?<=^|\s)[|¦l](?=['’](?:m|ve|ll|d)\b)", "I");
        value = Regex.Replace(value, @"(?<=[A-Za-z,.;:!?]\s+)[|¦l](?=\s+[A-Za-z])", "I");
        value = Regex.Replace(value, @"^(?:[|¦!]\s*|l\s+(?=[A-Za-z]))", "");   // 字幕底框左边缘常被认成 |、l
        value = Regex.Replace(value, @"\s+[l|!¦]$", "");
        return Regex.Replace(value, @"\s{2,}", " ").Trim();
    }

    private static Rect Intersect(Rect a, Rect b) { a.Intersect(b); return a.IsEmpty ? new Rect(0, 0, 0, 0) : a; }
    private static Rect Union(IEnumerable<Rect> rects) { Rect? box = null; foreach (var rect in rects) { if (box is { } current) { current.Union(rect); box = current; } else box = rect; } return box ?? new Rect(); }
}
