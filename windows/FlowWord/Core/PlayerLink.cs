using System.Globalization;
using System.IO.Pipes;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Windows.Media.Control;

namespace FlowWord.Core;

// PlayerLink 统一本地播放器控制与进度读取：优先对接 mpv / MPC-HC / MPC-BE / VLC / PotPlayer 本机接口，
// 未开启或不支持时回退到 Windows 系统媒体控制（MediaControl / SMTC）。所有网络请求仅限 127.0.0.1 回环地址
internal static class PlayerLink
{
    // IsKnownPlayer 识别可直接对接的播放器，保留暂停或未发布系统会话时的字幕入口
    internal static bool IsKnownPlayer(string process)
    {
        var name = process.ToLowerInvariant();
        return name is "vlc" or "wmplayer" or "microsoft.media.player" || name.StartsWith("mpv") || name.StartsWith("mpc") || name.StartsWith("potplayer");
    }

    public sealed record DirectSubtitle(string Text, double? Start, double? End);

    internal sealed class Session
    {
        public string Kind { get; init; } = "none";
        public string? FilePath { get; init; }
        public string Title { get; set; } = "";
        public IntPtr Window { get; init; }
        public GlobalSystemMediaTransportControlsSession? Smtc { get; init; }
        public DirectSubtitle? Direct { get; init; }
        public string MpvPipe { get; init; } = "";
        public int Port { get; init; }
        public string Password { get; init; } = "";

        public bool Connected => Kind != "none" || Smtc is not null;
        public bool CanSeek => Kind is "mpv" or "mpc" or "vlc" or "potplayer" || MediaControl.CanSeek(Smtc);
        public bool CanSetRate => Kind is "mpv" or "vlc" || MediaControl.CanSetRate(Smtc);

        public async Task<double?> GetPositionAsync()
        {
            switch (Kind)
            {
                case "mpv":
                    return (await MpvCommandAsync(MpvPipe, new JsonArray("get_property", "time-pos")))?["data"] is JsonValue mv && mv.TryGetValue<double>(out var mp) ? mp : MediaControl.Position(Smtc);
                case "mpc":
                {
                    var vars = await MpcVariablesAsync(Port);
                    if (vars is not null && vars.TryGetValue("position", out var msText) && double.TryParse(msText, NumberStyles.Float, CultureInfo.InvariantCulture, out var ms))
                        return Math.Max(0, ms / 1000.0);
                    return MediaControl.Position(Smtc);
                }
                case "vlc":
                {
                    var status = await VlcStatusAsync(Port, Password);
                    if (status?["time"] is JsonValue vt && vt.TryGetValue<double>(out var sec)) return Math.Max(0, sec);
                    return MediaControl.Position(Smtc);
                }
                case "potplayer":
                    return PotGetMs(Window) is { } pms ? pms / 1000.0 : MediaControl.Position(Smtc);
                default:
                    return MediaControl.Position(Smtc);
            }
        }

        public async Task<PlaybackState> PlaybackAsync()
        {
            switch (Kind)
            {
                case "mpv":
                    return (await MpvCommandAsync(MpvPipe, new JsonArray("get_property", "pause")))?["data"] is JsonValue mv && mv.TryGetValue<bool>(out var mpPaused)
                        ? (mpPaused ? PlaybackState.Paused : PlaybackState.Playing)
                        : PlaybackState.Unknown;
                case "mpc":
                    if ((await MpcVariablesAsync(Port))?.TryGetValue("state", out var state) == true)
                        return state == "2" ? PlaybackState.Playing : state == "1" ? PlaybackState.Paused : PlaybackState.Unknown;
                    return PlaybackState.Unknown;
                case "vlc":
                {
                    var vlcState = (await VlcStatusAsync(Port, Password))?["state"]?.ToString();
                    if (string.Equals(vlcState, "playing", StringComparison.OrdinalIgnoreCase)) return PlaybackState.Playing;
                    if (string.Equals(vlcState, "paused", StringComparison.OrdinalIgnoreCase)) return PlaybackState.Paused;
                    return PlaybackState.Unknown;
                }
                case "potplayer":
                    return PotGetState(Window) is int ps
                        ? (ps == 2 ? PlaybackState.Playing : ps == 1 ? PlaybackState.Paused : PlaybackState.Unknown)
                        : MediaControl.State(Smtc);
                default:
                    return MediaControl.State(Smtc);
            }
        }

        public async Task<bool> IsPlayingAsync() => await PlaybackAsync() == PlaybackState.Playing;

        public async Task<bool> PauseAsync()
        {
            switch (Kind)
            {
                case "mpv":
                    return (await MpvCommandAsync(MpvPipe, new JsonArray("set_property", "pause", true))) is not null;
                case "mpc":
                    return await MpcCommandAsync(Port, "888");
                case "vlc":
                    return await VlcCommandAsync(Port, Password, "command=pl_forcepause");
                case "potplayer":
                    if (PotSetState(Window, 1)) return true;
                    return Smtc is not null && await Smtc.TryPauseAsync();
                default:
                    return Smtc is not null && await Smtc.TryPauseAsync();
            }
        }

        public async Task<bool> PlayAsync()
        {
            switch (Kind)
            {
                case "mpv":
                    return (await MpvCommandAsync(MpvPipe, new JsonArray("set_property", "pause", false))) is not null;
                case "mpc":
                    return await MpcCommandAsync(Port, "887");
                case "vlc":
                    return await VlcCommandAsync(Port, Password, "command=pl_forceresume");
                case "potplayer":
                    if (PotSetState(Window, 2)) return true;
                    return await MediaControl.Resume(Smtc);
                default:
                    return await MediaControl.Resume(Smtc);
            }
        }

        public async Task<bool> SeekAsync(double seconds)
        {
            if (!double.IsFinite(seconds)) return false;
            seconds = Math.Max(0, seconds);
            switch (Kind)
            {
                case "mpv":
                    return (await MpvCommandAsync(MpvPipe, new JsonArray("set_property", "time-pos", seconds))) is not null;
                case "mpc":
                {
                    var ts = TimeSpan.FromSeconds(seconds);
                    var formatted = $"{(int)ts.TotalHours:00}:{ts.Minutes:00}:{ts.Seconds:00}";
                    return await MpcCommandAsync(Port, "-1&position=" + Uri.EscapeDataString(formatted));
                }
                case "vlc":
                    return await VlcCommandAsync(Port, Password, "command=seek&val=" + Math.Round(seconds).ToString(CultureInfo.InvariantCulture));
                case "potplayer":
                    if (PotSeekMs(Window, (long)Math.Round(seconds * 1000))) return true;
                    return await MediaControl.Seek(Smtc, seconds);
                default:
                    return await MediaControl.Seek(Smtc, seconds);
            }
        }

        public async Task<double?> GetRateAsync()
        {
            switch (Kind)
            {
                case "mpv":
                    return (await MpvCommandAsync(MpvPipe, new JsonArray("get_property", "speed")))?["data"] is JsonValue v && v.TryGetValue<double>(out var r) ? r : null;
                case "vlc":
                    return (await VlcStatusAsync(Port, Password))?["rate"] is JsonValue vr && vr.TryGetValue<double>(out var rate) ? rate : null;
                default:
                    try { return Smtc?.GetPlaybackInfo().PlaybackRate; } catch { return null; }
            }
        }

        public async Task<bool> SetRateAsync(double rate)
        {
            if (!double.IsFinite(rate) || rate <= 0) return false;
            switch (Kind)
            {
                case "mpv":
                    return (await MpvCommandAsync(MpvPipe, new JsonArray("set_property", "speed", rate))) is not null;
                case "vlc":
                    return await VlcCommandAsync(Port, Password, "command=rate&val=" + rate.ToString("0.##", CultureInfo.InvariantCulture));
                default:
                    try { return Smtc is not null && MediaControl.CanSetRate(Smtc) && await Smtc.TryChangePlaybackRateAsync(rate); } catch { return false; }
            }
        }
    }

    private static readonly HttpClient LocalHttp = new(new SocketsHttpHandler { UseProxy = false }) { Timeout = TimeSpan.FromMilliseconds(350) };

    public static JsonObject Config => (App.Settings.Get("native.subtitle") as JsonObject)?["players"] as JsonObject ?? new JsonObject();
    public static string MpvPipeName => Config["mpvPipe"]?.ToString() is { Length: > 0 } p ? p : "mpv-pipe";
    public static int MpcPort => Config["mpcPort"] is JsonValue v && v.TryGetValue<int>(out var port) && port is > 0 and < 65536 ? port : 13579;
    public static int VlcPort => Config["vlcPort"] is JsonValue v && v.TryGetValue<int>(out var port) && port is > 0 and < 65536 ? port : 8080;
    public static string VlcPassword => Config["vlcPassword"]?.ToString() ?? "";

    // ConnectAsync 尝试按目标进程连接专属播放器接口，并附带 SMTC 会话作为兜底
    public static async Task<Session> ConnectAsync(IntPtr hwnd, string process)
    {
        var smtc = BrowserBridge.IsBrowserProcess(process) ? null : await MediaControl.ForWindow(hwnd);
        var title = await MediaControl.Title(smtc);
        var lower = (process ?? "").ToLowerInvariant();

        if (lower.Contains("mpv"))
        {
            foreach (var pipeName in new[] { MpvPipeName, "mpv-pipe", "mpv", "mpvsocket" }.Distinct(StringComparer.OrdinalIgnoreCase))
            {
                var pathNode = await MpvCommandAsync(pipeName, new JsonArray("get_property", "path"));
                if (pathNode is null) continue;
                var filePath = pathNode["data"]?.ToString();
                var subText = (await MpvCommandAsync(pipeName, new JsonArray("get_property", "sub-text")))?["data"]?.ToString()?.Trim();
                DirectSubtitle? direct = null;
                if (!string.IsNullOrWhiteSpace(subText))
                {
                    var sNode = await MpvCommandAsync(pipeName, new JsonArray("get_property", "sub-start"));
                    var eNode = await MpvCommandAsync(pipeName, new JsonArray("get_property", "sub-end"));
                    double? s = sNode?["data"] is JsonValue sv && sv.TryGetValue<double>(out var sd) ? sd : null;
                    double? e = eNode?["data"] is JsonValue ev && ev.TryGetValue<double>(out var ed) ? ed : null;
                    direct = new DirectSubtitle(subText, s, e);
                }
                return new Session
                {
                    Kind = "mpv",
                    FilePath = filePath,
                    Title = title.Length > 0 ? title : Path.GetFileNameWithoutExtension(filePath ?? ""),
                    Window = hwnd,
                    Smtc = smtc,
                    MpvPipe = pipeName,
                    Direct = direct,
                };
            }
        }

        if (lower.StartsWith("mpc-hc") || lower.StartsWith("mpc-be") || lower == "mpc")
        {
            var vars = await MpcVariablesAsync(MpcPort);
            if (vars is not null)
            {
                vars.TryGetValue("filepath", out var filePath);
                return new Session
                {
                    Kind = "mpc",
                    FilePath = filePath,
                    Title = title.Length > 0 ? title : Path.GetFileNameWithoutExtension(filePath ?? ""),
                    Window = hwnd,
                    Smtc = smtc,
                    Port = MpcPort,
                };
            }
        }

        if (lower == "vlc" && VlcPassword.Length > 0)
        {
            var status = await VlcStatusAsync(VlcPort, VlcPassword);
            if (status is not null)
            {
                var filePath = await VlcCurrentFileAsync(VlcPort, VlcPassword);
                return new Session
                {
                    Kind = "vlc",
                    FilePath = filePath,
                    Title = title.Length > 0 ? title : Path.GetFileNameWithoutExtension(filePath ?? ""),
                    Window = hwnd,
                    Smtc = smtc,
                    Port = VlcPort,
                    Password = VlcPassword,
                };
            }
        }

        if (lower.Contains("potplayer") && hwnd != IntPtr.Zero && PotGetState(hwnd) is not null)
        {
            return new Session
            {
                Kind = "potplayer",
                Title = title,
                Window = hwnd,
                Smtc = smtc,
            };
        }

        return new Session
        {
            Kind = smtc is not null ? "smtc" : "none",
            Title = title,
            Window = hwnd,
            Smtc = smtc,
        };
    }

    // —— mpv JSON IPC（本机命名管道）——
    private static async Task<JsonObject?> MpvCommandAsync(string pipeName, JsonArray command)
    {
        if (string.IsNullOrWhiteSpace(pipeName)) return null;
        var clean = pipeName.StartsWith(@"\\.\pipe\", StringComparison.OrdinalIgnoreCase) ? pipeName[9..] : pipeName;
        try
        {
            using var pipe = new NamedPipeClientStream(".", clean, PipeDirection.InOut, PipeOptions.Asynchronous);
            using var cts = new CancellationTokenSource(250);
            await pipe.ConnectAsync(cts.Token);
            var line = new JsonObject { ["command"] = command }.ToJsonString() + "\n";
            var bytes = Encoding.UTF8.GetBytes(line);
            await pipe.WriteAsync(bytes, cts.Token);
            await pipe.FlushAsync(cts.Token);
            using var reader = new StreamReader(pipe, Encoding.UTF8, false, 1024, leaveOpen: true);
            for (var i = 0; i < 6; i++)
            {
                var response = await reader.ReadLineAsync(cts.Token);
                if (response is null) return null;
                if (JsonNode.Parse(response) is JsonObject obj && obj["event"] is null)
                    return obj["error"]?.ToString() == "success" ? obj : null;
            }
        }
        catch { }
        return null;
    }

    // —— MPC-HC / MPC-BE 本机网页接口（127.0.0.1）——
    private static async Task<Dictionary<string, string>?> MpcVariablesAsync(int port)
    {
        try
        {
            var html = await LocalHttp.GetStringAsync($"http://127.0.0.1:{port}/variables.html");
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (Match match in Regex.Matches(html, @"<p\s+id=""([^""]+)"">(.*?)</p>", RegexOptions.IgnoreCase | RegexOptions.Singleline))
                map[match.Groups[1].Value] = System.Net.WebUtility.HtmlDecode(match.Groups[2].Value).Trim();
            return map.Count > 0 ? map : null;
        }
        catch { return null; }
    }

    private static async Task<bool> MpcCommandAsync(int port, string query)
    {
        try
        {
            using var response = await LocalHttp.GetAsync($"http://127.0.0.1:{port}/command.html?wm_command={query}");
            return response.IsSuccessStatusCode;
        }
        catch { return false; }
    }

    // —— VLC 本机网页接口（127.0.0.1）——
    private static HttpRequestMessage VlcRequest(int port, string password, string path)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{port}{path}");
        var credentials = Convert.ToBase64String(Encoding.UTF8.GetBytes(":" + password));
        request.Headers.Authorization = new AuthenticationHeaderValue("Basic", credentials);
        return request;
    }

    private static async Task<JsonObject?> VlcStatusAsync(int port, string password)
    {
        try
        {
            using var request = VlcRequest(port, password, "/requests/status.json");
            using var response = await LocalHttp.SendAsync(request);
            if (!response.IsSuccessStatusCode) return null;
            return JsonNode.Parse(await response.Content.ReadAsStringAsync()) as JsonObject;
        }
        catch { return null; }
    }

    private static async Task<bool> VlcCommandAsync(int port, string password, string query)
    {
        try
        {
            using var request = VlcRequest(port, password, "/requests/status.json?" + query);
            using var response = await LocalHttp.SendAsync(request);
            return response.IsSuccessStatusCode;
        }
        catch { return false; }
    }

    private static async Task<string?> VlcCurrentFileAsync(int port, string password)
    {
        try
        {
            using var request = VlcRequest(port, password, "/requests/playlist.json");
            using var response = await LocalHttp.SendAsync(request);
            if (!response.IsSuccessStatusCode) return null;
            var root = JsonNode.Parse(await response.Content.ReadAsStringAsync()) as JsonObject;
            var uri = FindVlcCurrentUri(root);
            if (uri is not null && Uri.TryCreate(uri, UriKind.Absolute, out var parsed) && parsed.IsFile)
                return parsed.LocalPath;
        }
        catch { }
        return null;
    }

    private static string? FindVlcCurrentUri(JsonNode? node)
    {
        if (node is JsonObject obj)
        {
            if (obj["current"]?.ToString() == "current" && obj["uri"]?.ToString() is { Length: > 0 } uri) return uri;
            if (obj["children"] is JsonArray children)
                foreach (var child in children) if (FindVlcCurrentUri(child) is { } found) return found;
        }
        return null;
    }

    // —— PotPlayer 窗口消息（WM_USER = 0x0400）——
    private const uint SmtoAbortIfHung = 0x0002;
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);

    private static IntPtr? PotSend(IntPtr hwnd, int wParam, long lParam = 0)
    {
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return null;
        return SendMessageTimeout(hwnd, Win32.WM_USER, new IntPtr(wParam), new IntPtr(lParam), SmtoAbortIfHung, 200, out var result) != IntPtr.Zero ? result : null;
    }

    private static int? PotGetState(IntPtr hwnd) => PotSend(hwnd, 0x5006) is { } r && r.ToInt64() is 1 or 2 or -1 ? (int)r.ToInt64() : null;
    private static long? PotGetMs(IntPtr hwnd) => PotSend(hwnd, 0x5004) is { } r && r.ToInt64() >= 0 ? r.ToInt64() : null;
    private static bool PotSeekMs(IntPtr hwnd, long ms) => PotSend(hwnd, 0x5005, Math.Max(0, ms)) is not null;
    private static bool PotSetState(IntPtr hwnd, int state) => PotSend(hwnd, 0x5007, state) is not null;
}
