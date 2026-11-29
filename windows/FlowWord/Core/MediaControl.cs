using Windows.Media.Control;

namespace FlowWord.Core;

internal enum PlaybackState { Unknown, Playing, Paused }

// MediaControl 通过 Windows 系统媒体控制操作已与目标窗口匹配的本地媒体会话
internal static class MediaControl
{
    private static GlobalSystemMediaTransportControlsSessionManager? manager;

    private static async Task<GlobalSystemMediaTransportControlsSessionManager?> Manager()
    {
        try { return manager ??= await GlobalSystemMediaTransportControlsSessionManager.RequestAsync(); } catch (Exception error) { App.Log(error); return null; }
    }

    public static PlaybackState State(GlobalSystemMediaTransportControlsSession? session)
    {
        if (session is null) return PlaybackState.Unknown;
        try
        {
            return session.GetPlaybackInfo().PlaybackStatus switch
            {
                GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing => PlaybackState.Playing,
                GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused => PlaybackState.Paused,
                _ => PlaybackState.Unknown,
            };
        }
        catch { return PlaybackState.Unknown; }
    }

    public static bool Playing(GlobalSystemMediaTransportControlsSession session) => State(session) == PlaybackState.Playing;

    // Matches 判断媒体会话是否来自 process 这个程序（例如 msedge、chrome、PotPlayerMini64）
    private static bool Matches(GlobalSystemMediaTransportControlsSession session, string process)
    {
        if (process.Length == 0) return false;
        var id = session.SourceAppUserModelId ?? "";
        return id.Contains(process, StringComparison.OrdinalIgnoreCase) || process.Contains(id.Split('.', '!')[0], StringComparison.OrdinalIgnoreCase) && id.Length > 2;
    }

    // Pause 暂停正在播放的视频，返回被暂停的会话（之后用 Resume 继续）；没有正在播放的媒体时返回 null
    public static async Task<GlobalSystemMediaTransportControlsSession?> Pause(GlobalSystemMediaTransportControlsSession? session)
    {
        try
        {
            if (session is null || !Playing(session)) return null;
            return await session.TryPauseAsync() ? session : null;
        }
        catch (Exception error) { App.Log(error); return null; }
    }

    public static async Task<bool> Resume(GlobalSystemMediaTransportControlsSession? session)
    {
        try { return session is not null && await session.TryPlayAsync(); } catch { return false; }
    }

    // Toggle 暂停或继续匹配到的媒体会话
    public static async Task<bool> Toggle(GlobalSystemMediaTransportControlsSession? session)
    {
        try { return session is not null && await session.TryTogglePlayPauseAsync(); } catch { return false; }
    }

    // Rewind 把视频往回退 seconds 秒并继续播放，用于「重听这一句」；播放器不支持跳转时返回 false
    public static async Task<bool> Rewind(GlobalSystemMediaTransportControlsSession? session, double seconds)
    {
        try
        {
            if (session is null) return false;
            if (!session.GetPlaybackInfo().Controls.IsPlaybackPositionEnabled) return false;
            var timeline = session.GetTimelineProperties();
            var position = timeline.Position;
            if (Playing(session)) position += DateTimeOffset.Now - timeline.LastUpdatedTime;
            var target = position - TimeSpan.FromSeconds(seconds); if (target < timeline.StartTime) target = timeline.StartTime;
            if (!await session.TryChangePlaybackPositionAsync(target.Ticks)) return false;
            if (!Playing(session)) await session.TryPlayAsync();
            return true;
        }
        catch (Exception error) { App.Log(error); return false; }
    }

    // Title 返回会话正在播放的标题，用于字幕卡来源说明；取不到时返回空字符串
    public static async Task<string> Title(GlobalSystemMediaTransportControlsSession? session)
    {
        if (session is null) return "";
        try { var read = session.TryGetMediaPropertiesAsync().AsTask(); return await Task.WhenAny(read, Task.Delay(400)) == read ? read.Result?.Title ?? "" : ""; } catch { return ""; }
    }

    // ForWindow 按目标窗口的程序和标题定位，多个会话得分相同时不控制任一会话
    public static async Task<GlobalSystemMediaTransportControlsSession?> ForWindow(IntPtr hwnd, string expectedTitle = "")
    {
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return null;
        try
        {
            var process = Win32.ProcessName(hwnd);
            var windowTitle = DesktopLearningSource.WindowTitle(hwnd);
            var manager = await Manager();
            if (manager is null || process.Length == 0) return null;
            var sessions = manager.GetSessions().Where(item => Matches(item, process)).ToArray();
            var titles = await Task.WhenAll(sessions.Select(Title));
            var index = MatchTitle(windowTitle, titles, expectedTitle);
            return index < 0 ? null : sessions[index];
        }
        catch (Exception error) { App.Log(error); }
        return null;
    }

    // MatchTitle 优先匹配完整标题，其次匹配带窗口后缀的标题；唯一会话可覆盖播放器只显示应用名的情况
    internal static int MatchTitle(string windowTitle, IReadOnlyList<string> titles, string expectedTitle = "")
    {
        var window = CleanTitle(windowTitle);
        var expected = CleanTitle(expectedTitle);
        var winner = -1;
        var best = 0;
        for (var index = 0; index < titles.Count; index++)
        {
            var title = CleanTitle(titles[index]);
            if (expected.Length > 0 && !string.Equals(expected, title, StringComparison.OrdinalIgnoreCase) && !string.Equals(expected, window, StringComparison.OrdinalIgnoreCase)) continue;
            var complete = string.Equals(window, title, StringComparison.OrdinalIgnoreCase);
            var withSuffix = new[] { " - ", " – ", " — ", " | ", " · " }.Any(separator => window.StartsWith(title + separator, StringComparison.OrdinalIgnoreCase) || window.EndsWith(separator + title, StringComparison.OrdinalIgnoreCase));
            var score = title.Length == 0 ? 0 : complete ? 3 : withSuffix ? 2 : 0;
            if (score == 0 && titles.Count == 1 && expected.Length == 0) score = 1;
            if (score == 0 || score < best) continue;
            winner = score == best ? -1 : index;
            best = score;
        }
        return winner;
    }

    // CleanTitle 去掉网页标题开头的未读数，例如 YouTube 的「(6) 视频名」，媒体会话标题里没有这一段
    private static string CleanTitle(string value) => System.Text.RegularExpressions.Regex.Replace(value.Trim(), @"^\(\d+\+?\)\s+", "");

    public static double? Position(GlobalSystemMediaTransportControlsSession? session)
    {
        if (session is null) return null;
        try
        {
            var timeline = session.GetTimelineProperties();
            var state = session.GetPlaybackInfo();
            var offset = state.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing
                ? Math.Clamp((DateTimeOffset.UtcNow - timeline.LastUpdatedTime).TotalSeconds, 0, 30) * (state.PlaybackRate ?? 1) : 0;
            return Math.Max(0, timeline.Position.TotalSeconds + offset);
        }
        catch { return null; }
    }

    public static bool CanSeek(GlobalSystemMediaTransportControlsSession? session)
    {
        try { return session?.GetPlaybackInfo().Controls.IsPlaybackPositionEnabled == true; } catch { return false; }
    }

    public static bool CanSetRate(GlobalSystemMediaTransportControlsSession? session)
    {
        try { return session?.GetPlaybackInfo().Controls.IsPlaybackRateEnabled == true; } catch { return false; }
    }

    public static async Task<bool> AnyPlayingAsync()
    {
        try
        {
            var sessions = await Manager();
            return sessions is not null && sessions.GetSessions().Any(Playing);
        }
        catch { return false; }
    }

    public static async Task<double?> ActivePositionAsync()
    {
        try
        {
            var sessions = await Manager();
            var playing = sessions?.GetSessions().FirstOrDefault(Playing);
            return Position(playing);
        }
        catch { return null; }
    }

    public static async Task<bool> Seek(GlobalSystemMediaTransportControlsSession? session, double seconds)
    {
        if (session is null || !CanSeek(session) || !double.IsFinite(seconds)) return false;
        try
        {
            var timeline = session.GetTimelineProperties();
            var maximum = timeline.EndTime > timeline.StartTime ? timeline.EndTime.TotalSeconds : TimeSpan.MaxValue.TotalSeconds - 1;
            return await session.TryChangePlaybackPositionAsync(TimeSpan.FromSeconds(Math.Clamp(seconds, timeline.StartTime.TotalSeconds, maximum)).Ticks);
        }
        catch { return false; }
    }
}
