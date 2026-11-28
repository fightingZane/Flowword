using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;

namespace FlowWord.Core;

// DesktopLearningSource 记录程序名称、标题和可用的媒体位置，回跳时重新确认程序和媒体标题
internal sealed record DesktopLearningSource(string Process, string Title, string Method, double? Seconds = null, string VideoUrl = "", string VideoKey = "")
{
    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr parameter);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder title, int limit);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hwnd, int command);

    public static string WindowTitle(IntPtr hwnd)
    {
        var title = new StringBuilder(301);
        return GetWindowText(hwnd, title, title.Capacity) > 0 ? title.ToString() : "";
    }

    public static DesktopLearningSource? FromWindow(IntPtr hwnd, string method)
    {
        var process = Win32.ProcessName(hwnd);
        return process.Length > 0 && !Win32.IsOwn(hwnd) ? new DesktopLearningSource(process, WindowTitle(hwnd), method) : null;
    }

    public JsonObject Context(string sentence, string translation = "")
    {
        var desktop = new JsonObject { ["process"] = Process, ["method"] = Method };
        if (Method == "subtitle" && SafeVideoUrl(VideoUrl))
        {
            desktop["videoUrl"] = VideoUrl;
            if (VideoKey.Length is > 0 and <= 2000) desktop["videoKey"] = VideoKey;
        }
        var context = new JsonObject
        {
            ["source"] = new JsonObject { ["kind"] = "desktop", ["desktop"] = desktop },
            ["sentence"] = sentence,
        };
        if (Title.Length > 0) context["title"] = Title.Length > 300 ? Title[..300] : Title;
        if (Seconds is { } time && double.IsFinite(time) && time >= 0) context["time"] = time;
        if (translation.Length > 0 && translation.Length <= 6000) context["translation"] = translation;
        return context;
    }

    public async Task Record(string sentence, string translation = "")
    {
        if (sentence.Length is 0 or > 2000) return;
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_HISTORY_APPEND", ["context"] = Context(sentence, translation) });
        if (result["ok"]?.GetValue<bool>() == true) App.Engine.Broadcast(new JsonObject { ["message"] = new JsonObject { ["type"] = "FLOWWORD_DESKTOP_HISTORY_CHANGED" } }, App.Settings);
    }

    public static async Task<JsonObject> Open(JsonObject context)
    {
        var desktop = context["source"]?["desktop"];
        var process = desktop?["process"]?.ToString() ?? "";
        var title = context["title"]?.ToString() ?? "";
        if (process.Length == 0) return Failure("桌面来源缺少程序名称");
        var timed = context["time"] is JsonValue value && value.TryGetValue<double>(out var seconds) && double.IsFinite(seconds) && seconds >= 0;
        var time = timed ? context["time"]!.GetValue<double>() : 0;
        var browser = BrowserBridge.IsBrowserProcess(process);
        if (browser && desktop?["videoUrl"]?.ToString() is { Length: > 0 } url)
        {
            if (!SafeVideoUrl(url) || !timed) return Failure("浏览器视频的来源地址或时间无效。");
            var result = await BrowserBridge.ContinueSourceAsync(process, new JsonObject {
                ["url"] = url, ["time"] = time, ["sentence"] = context["sentence"]?.ToString() ?? "",
                ["videoKey"] = desktop["videoKey"]?.ToString(),
            });
            return result;
        }

        var candidates = new List<IntPtr>();
        EnumWindows((hwnd, _) =>
        {
            if (!Win32.IsWindowVisible(hwnd) || !string.Equals(Win32.ProcessName(hwnd), process, StringComparison.OrdinalIgnoreCase)) return true;
            if (WindowTitle(hwnd).Length > 0) candidates.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        var index = MediaControl.MatchTitle(title, candidates.Select(WindowTitle).ToArray());
        if (index < 0)
        {
            var exact = candidates.Where(hwnd => WindowTitle(hwnd).Contains(title, StringComparison.OrdinalIgnoreCase)).ToArray();
            if (title.Length == 0 || exact.Length != 1) return Failure($"未找到唯一匹配的 {process} 窗口，请先打开对应内容。");
            index = candidates.IndexOf(exact[0]);
        }
        var match = candidates[index];
        var session = timed && !browser ? await MediaControl.ForWindow(match, title) : null;
        if (timed && browser && !WindowTitle(match).Contains(title, StringComparison.OrdinalIgnoreCase)) return Failure("旧记录缺少视频地址，请先打开原视频。");
        if (Win32.IsIconic(match)) ShowWindowAsync(match, 9);
        if (!Win32.SetForegroundWindow(match) && Win32.GetForegroundWindow() != match) return Failure($"Windows 未允许切回 {process}，请手动切换。");
        if (timed)
        {
            if (browser) return Failure("已切回原浏览器窗口。旧记录缺少视频地址，无法自动恢复进度。");
            if (!await MediaControl.Seek(session, time)) return Failure("已切回原程序，媒体会话或跳转位置当前不可用。");
        }
        return new JsonObject { ["ok"] = true };
    }

    // SafeVideoUrl 只允许带主机名且无凭据的 HTTP(S) 地址
    private static bool SafeVideoUrl(string url) => url.Length <= 2000 && Uri.TryCreate(url, UriKind.Absolute, out var parsed) &&
        parsed.Scheme is "http" or "https" && parsed.Host.Length > 0 && parsed.UserInfo.Length == 0;

    private static JsonObject Failure(string error) => new() { ["ok"] = false, ["error"] = error };
}
