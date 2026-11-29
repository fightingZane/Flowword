using System.Runtime.InteropServices.WindowsRuntime;
using System.Text.Json.Nodes;
using FlowWord.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Graphics.Imaging;
using Windows.Storage.Pickers;

namespace FlowWord.UI;

// SubtitleController 统一悬浮球左键「停一下，看懂这一句」的四档字幕来源：
// 1. 浏览器里的视频 → 通过原生消息交给 FloWord 扩展（与插件整句/重读/上下句/精听完全一致）
// 2. 本地视频文件 → 读同名 .srt / .ass / .vtt 或 MKV / MP4 内嵌文字轨道 + 播放器进度，复用扩展同一份组句规则
// 3. 没有字幕数据 → Windows 实时辅助字幕（听写模式或后台自动听写），按记录的媒体时间重读本句
// 4. 以上都不可用 → 截屏识别兜底，并在卡片标明来源及「选择字幕文件 / 改用实时辅助字幕」入口
internal sealed class SubtitleController
{
    private FloatingCard? card;
    private SentenceView? view;
    private PlayerLink.Session? player;
    private IntPtr target;
    private string process = "";
    private bool busy, full;
    private Win32.RECT frame;
    private Win32.RECT? band;
    private ScreenShot? clickFrame;
    private double? clickTime;
    private string title = "";

    // 当前字幕卡的来源模式："extension" | "file" | "mpv" | "live" | "ocr"
    private string sourceMode = "ocr";
    private string sourceLabel = "画面识别";
    private string fallbackNotice = "";

    // 扩展接管状态（浏览器页面内面板打开时同步悬浮球状态）
    private bool extensionControlled;
    private int extensionClientId;
    private int? extensionTabId;
    private BrowserBridge.CommandResult? siteGrant;
    private (BrowserBridge.CommandResult Request, string Process, DateTimeOffset Expires)? pendingSiteGrant;

    // 本地字幕文件模式状态
    private SubtitleFiles.Track? loadedTrack;
    private int fileCueIndex = -1;
    private int? filePrevIndex, fileNextIndex;
    private double fileOffset;
    private JsonArray fileNeighbors = new();

    private readonly List<Line> timeline = new();
    private int active;
    private CancellationTokenSource? following, looping;
    private TaskCompletionSource? loopFinished;

    private sealed class Line(string text, double? start, double? end, SubtitleLocator.Found? found = null, bool exact = false)
    {
        public string Text { get; } = text;
        public double? Start { get; } = start;
        public double? End { get; set; } = end;
        public SubtitleLocator.Found? Found { get; } = found;
        public bool Exact { get; } = exact;
        public string? PreviewTranslation { get; set; }
    }

    public SubtitleController()
    {
        BrowserBridge.PanelStateChanged += OnExtensionPanelState;
        BrowserBridge.StatusChanged += OnBridgeStatusChanged;
        BrowserBridge.SiteAuthorized += grant => _ = RetryAuthorizedSite(grant);
    }

    public bool CardOpen => card?.IsOpen == true;
    public bool IsActive => CardOpen || extensionControlled;
    public string LastMethod { get; private set; } = "";
    public string LastSource => sourceMode;
    public string LastSourceLabel => sourceLabel;
    public string LastFallbackNotice => fallbackNotice;
    public string LastText => view?.Text ?? lastExtensionText;
    private string lastExtensionText = "";

    public JsonObject TestTimeline()
    {
        var current = timeline.Count > active && active >= 0 ? timeline[active] : null;
        return new JsonObject
        {
            ["following"] = following is not null,
            ["looping"] = looping is not null,
            ["active"] = active,
            ["source"] = sourceMode,
            ["sourceLabel"] = sourceLabel,
            ["fallbackNotice"] = fallbackNotice,
            ["extensionControlled"] = extensionControlled,
            ["start"] = current?.Start,
            ["end"] = current?.End,
            ["exact"] = current?.Exact == true,
            ["offset"] = fileOffset,
            ["hasPrev"] = sourceMode == "file" ? filePrevIndex.HasValue : active > 0,
            ["hasNext"] = sourceMode == "file" ? fileNextIndex.HasValue : active + 1 < timeline.Count,
            ["lines"] = new JsonArray(timeline.Select(line => (JsonNode?)JsonValue.Create(line.Text)).ToArray()),
            ["canSeek"] = player?.CanSeek == true,
            ["position"] = MediaControl.Position(player?.Smtc),
        };
    }

    internal Task TestFollow() => Follow();
    internal Task TestStopFollow(bool pause = true) => StopFollowing(pause);
    internal Task TestPrevious() => Previous();
    internal Task TestNext() => Next();
    internal Task TestRegrab(double? back) => Regrab(back);
    internal Task TestShiftOffset(double delta) => ShiftFileOffset(delta);
    internal Task TestLoop(int count, double rate) => Loop(count, rate);

    internal async Task<bool> TestLoadSubtitleFile(string path, double positionSeconds, string processName = "PotPlayerMini64")
    {
        await StopFollowing(pause: false);
        await StopLoop();
        var track = SubtitleFiles.LoadFile(path) ?? SubtitleFiles.LoadForVideo(path);
        if (track is null) return false;
        var session = new PlayerLink.Session { Kind = "none", Title = Path.GetFileNameWithoutExtension(path) };
        target = IntPtr.Zero;
        process = processName;
        title = session.Title;
        return await OpenFileSubtitleAsync(session, track, positionSeconds, "");
    }

    internal async Task<bool> TestCaptureFrame(ScreenShot shot, Win32.RECT area, string processName)
    {
        await StopFollowing(pause: false);
        await StopLoop();
        ResetCardData();
        sourceMode = "ocr";
        sourceLabel = "画面识别";
        target = IntPtr.Zero;
        frame = area;
        full = true;
        process = processName;
        clickFrame = shot;
        player = new PlayerLink.Session { Kind = "none" };
        clickTime = null;
        title = player.Title;
        OpenCard();
        ApplySourceCaption();
        card!.Present(sourceLabel, title, BallAnchor(), true, 450);
        view!.Recognizing();
        var found = await SubtitleLocator.Locate(shot, frame, null, null);
        LastMethod = found?.Method ?? "none";
        if (found is null) return false;
        var pad = Math.Max(8, found.Box.Height / 3);
        band = new Win32.RECT { Left = frame.Left, Right = frame.Right, Top = Math.Max(frame.Top, found.Box.Top - pad), Bottom = Math.Min(frame.Bottom, found.Box.Bottom + pad) };
        await AddOcrLine(found, clickTime);
        return true;
    }

    internal async Task TestAppendLine(ScreenShot shot, Win32.RECT area)
    {
        var found = await SubtitleLocator.Locate(shot, area, null, null);
        if (found is not null) await AddOcrLine(found, await GetPlayerPositionAsync(), observed: true);
    }

    // 设置：native.subtitle = { rewind, browserBridge, localFiles, autoLiveCaptions, noVideoAction, pausedAction, regions, files, offsets, players }
    private static JsonObject Options => App.Settings.Get("native.subtitle") as JsonObject ?? new JsonObject();
    public static double RewindSeconds => Options["rewind"]?.GetValue<double>() is double value and > 0 ? value : 3;
    public static string NoVideoAction => Options["noVideoAction"]?.ToString() is "menu" or "hint" ? Options["noVideoAction"]!.ToString() : "capture";
    public static string PausedAction => Options["pausedAction"]?.ToString() == "translate" ? "translate" : "play";

    internal enum ClickAction { Translate, Play, Capture }

    private void OnExtensionPanelState(BrowserBridge.PanelState state)
    {
        if (extensionControlled && (extensionClientId == 0 || state.ClientId == extensionClientId))
        {
            if (!state.Paused || state.Phase is "IDLE" or "RESUME")
            {
                extensionControlled = false;
                extensionTabId = null;
                if (!CardOpen) App.Ball?.SetState("idle");
            }
            else
            {
                App.Ball?.SetState("paused");
            }
        }
    }

    private void OnBridgeStatusChanged()
    {
        if (extensionControlled && !BrowserBridge.HasConnectedClient)
        {
            extensionControlled = false;
            extensionTabId = null;
            if (!CardOpen) App.Ball?.SetState("idle");
        }
    }

    // Toggle 悬浮球左键：播着就暂停并翻译这一句；停着默认继续播放（右键菜单可指定 forceTranslate 强制翻译）
    public async Task Toggle(bool captureWithoutVideo = false, bool forceTranslate = false)
    {
        if (busy) return;
        if (extensionControlled && !forceTranslate)
        {
            busy = true;
            try
            {
                var res = await BrowserBridge.TryCommandAsync(process, title, "play-pause", extensionClientId, extensionTabId);
                if (!res.Handled && res.Reason == "play-blocked" && res.Error.Length > 0) App.Host.Balloon(Brand.Name, res.Error);
                extensionControlled = res.Handled && res.Paused;
                if (!extensionControlled) extensionTabId = null;
            }
            catch (Exception error) { App.Log(error); extensionControlled = false; }
            finally { busy = false; App.Ball?.SetState(IsActive ? "paused" : "idle"); }
            return;
        }
        if (CardOpen && following is not null) { await StopFollowing(pause: true); return; }
        if (CardOpen && looping is not null) { await StopLoop(); return; }
        if (CardOpen && !forceTranslate) { await Resume(); return; }

        busy = true; App.Ball?.SetState("busy");
        try
        {
            await DispatchAsync(captureWithoutVideo, forceTranslate);
        }
        catch (Exception error) { App.Log(error); App.Host.Balloon("字幕翻译失败", error.Message); }
        finally { busy = false; App.Ball?.SetState(IsActive ? "paused" : "idle"); }
    }

    // DispatchAsync 先看当前视频是否已暂停（暂停默认直接继续播放），否则按「扩展 → 本地字幕文件 → 实时辅助字幕 → 画面识别」分派
    private async Task DispatchAsync(bool captureWithoutVideo, bool forceTranslate)
    {
        var hwnd = PickTarget();
        var proc = Win32.ProcessName(hwnd);
        var winTitle = hwnd != IntPtr.Zero ? DesktopLearningSource.WindowTitle(hwnd) : "";
        var reasonNote = "";
        var alreadyPaused = false;
        var playWhenPaused = !forceTranslate && PausedAction == "play";
        BrowserBridge.CommandResult? authorization = null;
        if (captureWithoutVideo)
        {
            var noVideo = await CaptureActionForWindow(hwnd);
            if (hwnd != PickTarget()) return;
            if (noVideo)
            {
                switch (NoVideoAction)
                {
                    case "menu": App.Ball?.ShowQuickMenu(); return;
                    case "hint": App.Host.Balloon(Brand.Name, "当前窗口没有检测到视频；可按快捷键框选，或打开视频后再试。"); return;
                    default: if (App.Ball is { } ball) await ball.Capture(); else await App.Capture.Start(); return;
                }
            }
        }

        // 档位 1：浏览器里的视频交给 FlowWord 扩展（整句、重读、上下句、精听与插件逐项一致）
        if (BrowserBridge.IsBrowserProcess(proc))
        {
            if (BrowserBridge.HasConnectedClient)
            {
                var command = playWhenPaused ? "play-pause" : "toggle-playback";
                var result = await BrowserBridge.TryCommandAsync(proc, winTitle, command);
                if (result.Handled)
                {
                    if (result.Resumed)
                    {
                        extensionControlled = false;
                        extensionTabId = null;
                        return;
                    }
                    target = hwnd;
                    process = proc;
                    title = result.Title.Length > 0 ? result.Title : winTitle;
                    sourceMode = "extension";
                    sourceLabel = "浏览器扩展";
                    LastMethod = "extension";
                    fallbackNotice = "";
                    lastExtensionText = result.Text;
                    extensionControlled = result.Paused;
                    extensionClientId = result.ClientId;
                    extensionTabId = result.TabId;
                    RecordBrowserSource(proc, result);
                    return;
                }
                if (result.Reason == "play-blocked" && result.Error.Length > 0)
                {
                    App.Host.Balloon(Brand.Name, result.Error);
                    return;
                }
                alreadyPaused = result.AlreadyPaused;
                reasonNote = DescribeBridgeFallback(result.Reason);
                if (result.Reason == "not-authorized" && result.TabId.HasValue && Uri.TryCreate(result.Url, UriKind.Absolute, out var url) && url.Scheme is "http" or "https") authorization = result;
            }
            else if (BrowserBridge.Enabled)
            {
                reasonNote = "没连上浏览器里的 FloWord 扩展。安装并启用扩展后会自动连接";
            }
            else
            {
                reasonNote = "在设置开启「连接浏览器扩展」后，浏览器视频可直接读取完整字幕";
            }
        }

        // 其余窗口（本地播放器、未连扩展的浏览器、听写模式）：视频已暂停且设置为继续播放时直接恢复播放，不弹卡片
        PlayerLink.Session? prefetchedSession = null;
        if (playWhenPaused)
        {
            if (BrowserBridge.IsBrowserProcess(proc))
            {
                var smtcTask = MediaControl.ForWindow(hwnd, winTitle);
                var smtc = await Task.WhenAny(smtcTask, Task.Delay(300)) == smtcTask ? await smtcTask : null;
                if (MediaControl.State(smtc) == PlaybackState.Paused && await MediaControl.Resume(smtc)) return;
            }
            else
            {
                var connectTask = PlayerLink.ConnectAsync(hwnd, proc);
                prefetchedSession = await Task.WhenAny(connectTask, Task.Delay(300)) == connectTask ? await connectTask : null;
                if (prefetchedSession is { Connected: true })
                {
                    var stateTask = prefetchedSession.PlaybackAsync();
                    var state = await Task.WhenAny(stateTask, Task.Delay(300)) == stateTask ? await stateTask : PlaybackState.Unknown;
                    if (state == PlaybackState.Paused && await prefetchedSession.PlayAsync()) return;
                }
            }
        }

        // 若用户显式开启了「听写模式」字幕条，直接走听写模式
        if (LiveCaptionMode.ManualActive && await LiveCaptionMode.OpenSentence(this)) return;

        // 档位 2：本地视频读同名字幕文件或内嵌文字轨道 + 播放器接口
        if (!BrowserBridge.IsBrowserProcess(proc) || SubtitleFiles.SavedFile(proc, winTitle) is not null)
        {
            var session = prefetchedSession ?? await PlayerLink.ConnectAsync(hwnd, proc);
            var mediaTitle = session.Title.Length > 0 ? session.Title : winTitle;
            var track = SubtitleFiles.ResolveForWindow(hwnd, proc, mediaTitle, session.FilePath);
            if (track is not null)
            {
                var position = await session.GetPositionAsync() ?? 0;
                if (!alreadyPaused && await session.IsPlayingAsync()) await session.PauseAsync();
                target = hwnd;
                process = proc;
                title = mediaTitle;
                if (hwnd != IntPtr.Zero) frame = Win32.FrameBounds(hwnd);
                if (await OpenFileSubtitleAsync(session, track, position, reasonNote)) return;
            }
            else if (session.Kind == "mpv" && session.Direct is { } direct && SubtitleLocator.English(direct.Text))
            {
                if (!alreadyPaused && await session.IsPlayingAsync()) await session.PauseAsync();
                target = hwnd;
                process = proc;
                title = mediaTitle;
                if (hwnd != IntPtr.Zero) frame = Win32.FrameBounds(hwnd);
                OpenMpvDirect(session, direct, reasonNote);
                return;
            }
        }

        // 档位 3：后台自动实时辅助字幕（已开启且有近期英文语音定稿）
        if (LiveCaptionMode.Active)
        {
            var session = await PlayerLink.ConnectAsync(hwnd, proc);
            var pos = await session.GetPositionAsync();
            if (LiveCaptionMode.TrySnapshot(pos, requireFresh: true) is { } liveData)
            {
                if (!alreadyPaused && await session.IsPlayingAsync()) await session.PauseAsync();
                await PresentLive(liveData.Entries, liveData.ActiveIndex, session, reasonNote);
                return;
            }
        }

        // 档位 4：截屏识别兜底
        await Capture(hwnd, pause: !alreadyPaused, forcedRegion: null, note: reasonNote, authorization: authorization);
    }

    // RetryAuthorizedSite 只重试发起授权的窗口和原标签页，避免授权后误操作另一个视频
    private async Task RetryAuthorizedSite(BrowserBridge.SiteGrant grant)
    {
        if (pendingSiteGrant is not { } pending || pending.Expires <= DateTimeOffset.UtcNow) return;
        var authorization = pending.Request;
        if (authorization.ClientId != grant.ClientId || authorization.TabId != grant.TabId ||
            !Uri.TryCreate(authorization.Url, UriKind.Absolute, out var url) || url.GetLeftPart(UriPartial.Authority) != grant.Origin) return;
        pendingSiteGrant = null;
        var sourceProcess = pending.Process;
        var result = await BrowserBridge.TryCommandAsync(sourceProcess, authorization.Title, "toggle-playback", grant.ClientId, grant.TabId);
        if (!result.Handled) return;
        await StopFollowing(false);
        await StopLoop();
        card?.Hide();
        ResetCardData();
        process = sourceProcess;
        title = result.Title;
        extensionControlled = result.Paused; extensionTabId = result.TabId; extensionClientId = result.ClientId;
        RecordBrowserSource(sourceProcess, result);
        App.Ball?.SetState(IsActive ? "paused" : "idle");
    }

    // PreviewClickAction 给悬浮球悬停提示与右键菜单预告点击动作：继续播放 / 暂停并翻译 / 框选
    internal static async Task<ClickAction> PreviewClickAction()
    {
        var hwnd = PickTarget();
        if (hwnd == IntPtr.Zero) return LiveCaptionMode.ManualActive ? ClickAction.Translate : ClickAction.Capture;
        var process = Win32.ProcessName(hwnd);
        var title = DesktopLearningSource.WindowTitle(hwnd);
        var browser = BrowserBridge.IsBrowserProcess(process);
        var playWhenPaused = PausedAction == "play";

        if (browser)
        {
            var probe = await BrowserBridge.ProbeStateAsync(process, title);
            if (probe.HasVideo == true)
                return playWhenPaused && probe.Paused == true ? ClickAction.Play : ClickAction.Translate;
            if (probe.HasVideo == false)
                return HasManualVideoHint(process, title) ? ClickAction.Translate : ClickAction.Capture;
            var smtc = await MediaControl.ForWindow(hwnd, title);
            if (smtc is not null)
                return playWhenPaused && MediaControl.State(smtc) == PlaybackState.Paused ? ClickAction.Play : ClickAction.Translate;
            return HasManualVideoHint(process, title) ? ClickAction.Translate : ClickAction.Capture;
        }

        var connectTask = PlayerLink.ConnectAsync(hwnd, process);
        var session = await Task.WhenAny(connectTask, Task.Delay(300)) == connectTask ? await connectTask : null;
        if (session is { Connected: true })
        {
            if (playWhenPaused)
            {
                var stateTask = session.PlaybackAsync();
                var state = await Task.WhenAny(stateTask, Task.Delay(300)) == stateTask ? await stateTask : PlaybackState.Unknown;
                if (state == PlaybackState.Paused) return ClickAction.Play;
            }
            return ClickAction.Translate;
        }
        if (PlayerLink.IsKnownPlayer(process) || HasManualVideoHint(process, title)) return ClickAction.Translate;
        return ClickAction.Capture;
    }

    private static bool HasManualVideoHint(string process, string title) =>
        LiveCaptionMode.ManualActive
        || SubtitleFiles.SavedFile(process, title) is not null
        || Options["regions"]?[$"{process}|full"] is not null
        || Options["regions"]?[$"{process}|window"] is not null;

    // UseCaptureAction 给悬浮球显示当前点击动作；字幕卡打开时仍保留继续播放等原动作
    internal static Task<bool> UseCaptureAction() => CaptureActionForWindow(PickTarget());

    // CaptureActionForWindow 识别有视频、正在听写或已指定字幕区域的窗口，其余窗口走框选
    private static async Task<bool> CaptureActionForWindow(IntPtr hwnd)
    {
        if (LiveCaptionMode.ManualActive) return false;
        if (hwnd == IntPtr.Zero) return true;
        var process = Win32.ProcessName(hwnd);
        var title = DesktopLearningSource.WindowTitle(hwnd);
        if (SubtitleFiles.SavedFile(process, title) is not null ||
            Options["regions"]?[$"{process}|full"] is not null || Options["regions"]?[$"{process}|window"] is not null) return false;
        var browser = BrowserBridge.IsBrowserProcess(process);
        if (browser && await BrowserBridge.ProbeVideoAsync(process, title) is { } video) return !video;
        if (PlayerLink.IsKnownPlayer(process)) return false;
        return await MediaControl.ForWindow(hwnd, browser ? title : "") is null;
    }

    // DiagnoseClick 调试用：逐步列出左键「有没有视频」的判断依据（目标窗口、扩展探测、媒体会话匹配）
    internal static async Task<JsonObject> DiagnoseClick(IntPtr hwnd)
    {
        var result = new JsonObject { ["lastExternal"] = Win32.ClassOf(InputWatcher.LastExternal), ["target"] = hwnd.ToInt64() };
        if (hwnd == IntPtr.Zero) return result;
        var process = Win32.ProcessName(hwnd);
        var title = DesktopLearningSource.WindowTitle(hwnd);
        result["process"] = process; result["class"] = Win32.ClassOf(hwnd); result["title"] = title;
        result["browser"] = BrowserBridge.IsBrowserProcess(process);
        result["connected"] = BrowserBridge.HasConnectedClient;
        var probe = await BrowserBridge.ProbeStateAsync(process, title);
        result["probeHasVideo"] = probe.HasVideo; result["probePaused"] = probe.Paused;
        result["probeRaw"] = await BrowserBridge.ProbeRawAsync(process, title);
        result["knownPlayer"] = PlayerLink.IsKnownPlayer(process);
        var smtc = await MediaControl.ForWindow(hwnd, BrowserBridge.IsBrowserProcess(process) ? title : "");
        result["smtc"] = smtc?.SourceAppUserModelId; result["smtcTitle"] = await MediaControl.Title(smtc);
        result["noVideo"] = await CaptureActionForWindow(hwnd);
        result["preview"] = (await PreviewClickAction()).ToString();
        return result;
    }

    internal static IntPtr TestPickTarget() => PickTarget();

    private static string DescribeBridgeFallback(string reason) => reason switch
    {
        "not-connected" => "没连上浏览器里的 FloWord 扩展。安装并启用扩展后会自动连接",
        "no-tab" => "没有找到与当前窗口唯一匹配的标签页",
        "not-authorized" => "这个网站还没授权给 FloWord 扩展，授权后可直接读取完整字幕",
        "disabled" => "FloWord 扩展在这个网页已关闭，开启后可直接读取完整字幕",
        "no-subtitles" => "该网页视频没有可读的英文字幕轨道，已改用其他方式",
        "no-video" => "扩展未在当前标签页检测到支持的视频，已改用其他方式",
        _ => "扩展暂未接管当前视频，已自动退回其他识别方式",
    };

    // RecordBrowserSource 把扩展确认的视频地址和整句起点写入桌面最近学习
    private static void RecordBrowserSource(string process, BrowserBridge.CommandResult result)
    {
        if (result.Paused && result.Start is { } time && result.Url.Length > 0 && result.Text.Length > 0)
            _ = new DesktopLearningSource(process, result.Title, "subtitle", time, result.Url, result.VideoKey).Record(result.Text);
    }

    // OpenFileSubtitleAsync 使用引擎的 FLOWWORD_ASSEMBLE（与扩展共用 src/core/sentence.ts 组句规则）展示本地字幕
    private async Task<bool> OpenFileSubtitleAsync(PlayerLink.Session session, SubtitleFiles.Track track, double position, string note, int? explicitIndex = null)
    {
        var offset = SubtitleFiles.GetOffset(track.SourcePath);
        var segments = new JsonArray();
        foreach (var cue in track.Cues)
            segments.Add(new JsonObject { ["text"] = cue.Text, ["start"] = cue.Start, ["end"] = cue.End, ["language"] = "en" });
        var request = new JsonObject
        {
            ["type"] = "FLOWWORD_ASSEMBLE",
            ["segments"] = segments,
            ["time"] = position,
            ["offset"] = offset,
            ["videoKey"] = track.SourcePath,
            ["title"] = title,
        };
        if (explicitIndex is { } idx) request["selectedIndex"] = idx;
        var assembled = await App.Engine.Send(request);
        if (assembled["ok"]?.GetValue<bool>() != true || assembled["text"]?.ToString() is not { Length: > 0 } sentence)
            return false;

        ResetCardData();
        player = session;
        loadedTrack = track;
        fileOffset = offset;
        fileCueIndex = assembled["selectedIndex"] is JsonValue si && si.TryGetValue<int>(out var i) ? i : 0;
        filePrevIndex = assembled["previousIndex"] is JsonValue pi && pi.TryGetValue<int>(out var prev) ? prev : null;
        fileNextIndex = assembled["nextIndex"] is JsonValue ni && ni.TryGetValue<int>(out var next) ? next : null;
        fileNeighbors = assembled["timeline"] as JsonArray ?? new JsonArray();
        sourceMode = "file";
        sourceLabel = track.DisplayName;
        LastMethod = "subtitle-file";
        fallbackNotice = note;

        double? start = assembled["start"] is JsonValue sv && sv.TryGetValue<double>(out var s) ? Math.Max(0, s - offset) : null;
        double? end = assembled["end"] is JsonValue ev && ev.TryGetValue<double>(out var e) ? Math.Max(0, e - offset) : null;

        timeline.Add(new Line(sentence, start, end, found: null, exact: true));
        active = 0;

        OpenCard();
        ApplySourceCaption();
        card!.Present(sourceLabel, title, BallAnchor(), true, 460);
        card.SetImage(null);
        ShowCurrentNonOcrLine("subtitle");
        return true;
    }

    private void OpenMpvDirect(PlayerLink.Session session, PlayerLink.DirectSubtitle direct, string note)
    {
        ResetCardData();
        player = session;
        sourceMode = "mpv";
        sourceLabel = "mpv 字幕";
        LastMethod = "mpv-ipc";
        fallbackNotice = note;
        timeline.Add(new Line(direct.Text, direct.Start, direct.End, found: null, exact: direct.Start.HasValue && direct.End.HasValue));
        active = 0;
        OpenCard();
        ApplySourceCaption();
        card!.Present(sourceLabel, title, BallAnchor(), true, 460);
        card.SetImage(null);
        ShowCurrentNonOcrLine("subtitle");
    }

    private void ShowCurrentNonOcrLine(string recordMethod)
    {
        if (active < 0 || active >= timeline.Count || !CardOpen) return;
        var line = timeline[active];
        var source = process.Length == 0 ? null : new DesktopLearningSource(process, title.Length > 0 ? title : DesktopLearningSource.WindowTitle(target), recordMethod, line.Start);
        view!.Source = source;
        view.SavePicture = null;
        view.SetText(line.Text, true);
        if (source is not null) _ = source.Record(line.Text);
    }

    private void ResetCardData()
    {
        siteGrant = null;
        timeline.Clear();
        active = 0;
        band = null;
        clickFrame = null;
        loadedTrack = null;
        fileCueIndex = -1;
        filePrevIndex = null;
        fileNextIndex = null;
        fileNeighbors = new JsonArray();
        fileOffset = 0;
    }

    private void ApplySourceCaption()
    {
        if (view is null) return;
        var baseCaption = sourceMode switch
        {
            "file" => fileOffset == 0 ? "读取本地字幕数据 · 不靠截屏" : $"读取本地字幕数据 · 偏移 {fileOffset:+0.0;-0.0;0} 秒",
            "mpv" => "读取 mpv 播放器字幕数据",
            "live" => "语音识别（实时辅助字幕）· 可能有少量误差",
            _ => "画面识别，可能有错字 · 截图不上传",
        };
        view.Caption = fallbackNotice.Length > 0 ? $"{baseCaption} · {fallbackNotice}" : baseCaption;
    }

    // PickTarget 找到正在看的视频窗口：最近一次在前台的其他程序窗口；不可用时取悬浮球所在屏幕中央的窗口
    private static IntPtr PickTarget()
    {
        var hwnd = InputWatcher.LastExternal;
        if (hwnd != IntPtr.Zero && Win32.GetAncestor(hwnd, 3) is var owner && owner != IntPtr.Zero && Usable(owner)) hwnd = owner;
        if (Usable(hwnd)) return hwnd;
        var ball = App.Ball?.Center ?? new Win32.POINT();
        var (_, work, _) = Win32.MonitorAt(ball);
        hwnd = Win32.RootAt(new Win32.POINT { X = work.Left + work.Width / 2, Y = work.Top + work.Height / 2 });
        return Usable(hwnd) ? hwnd : IntPtr.Zero;
    }

    private static bool Usable(IntPtr hwnd) => hwnd != IntPtr.Zero && Win32.IsWindow(hwnd) && Win32.IsWindowVisible(hwnd) && !Win32.IsIconic(hwnd) && !Win32.IsOwn(hwnd) && Win32.ClassOf(hwnd) is not ("Progman" or "WorkerW" or "Shell_TrayWnd");

    // Capture 截屏识别兜底：截下点击时刻画面 → 暂停 → 定位字幕并显示字幕卡
    public async Task Capture(IntPtr hwnd, bool pause, Win32.RECT? forcedRegion = null, string note = "", BrowserBridge.CommandResult? authorization = null)
    {
        await StopFollowing(pause: false);
        await StopLoop();
        ResetCardData();
        siteGrant = authorization;
        sourceMode = "ocr";
        sourceLabel = "画面识别";
        fallbackNotice = note;
        target = hwnd;
        var center = App.Ball?.Center ?? new Win32.POINT();
        if (hwnd != IntPtr.Zero) { frame = Win32.FrameBounds(hwnd); center = new Win32.POINT { X = frame.Left + frame.Width / 2, Y = frame.Top + frame.Height / 2 }; }
        var (bounds, _, scale) = Win32.MonitorAt(center);
        if (hwnd == IntPtr.Zero) frame = bounds;
        full = frame.Left <= bounds.Left + 2 && frame.Top <= bounds.Top + 2 && frame.Right >= bounds.Right - 2 && frame.Bottom >= bounds.Bottom - 2;
        process = Win32.ProcessName(hwnd);
        var first = ScreenCapture.CaptureMonitor(bounds, scale);
        clickFrame = first;
        var session = await PlayerLink.ConnectAsync(hwnd, process);
        clickTime = await session.GetPositionAsync();
        var region = forcedRegion ?? SavedRegion();
        ScreenShot? second = null;
        if (pause && !full && region is null) { await Task.Delay(140); second = ScreenCapture.CaptureMonitor(bounds, scale); }
        if (pause && await session.IsPlayingAsync()) await session.PauseAsync();
        player = session;
        title = session.Title.Length > 0 ? session.Title : DesktopLearningSource.WindowTitle(hwnd);
        OpenCard();
        ApplySourceCaption();
        card!.Present(sourceLabel, title, BallAnchor(), true, 450);
        view!.Recognizing();
        var found = await SubtitleLocator.Locate(first, frame, second, region);
        LastMethod = found?.Method ?? "none";
        if (found is null)
        {
            view.SetEmpty(region is null ? "没有在画面里认出英文字幕。可以选本地字幕文件、改用实时辅助字幕，或框一次字幕位置。" : "框选的位置里没有认出英文字幕，可以重新框一次或选择字幕文件。");
            return;
        }
        var pad = Math.Max(8, found.Box.Height / 3);
        band = region ?? new Win32.RECT { Left = Math.Max(bounds.Left, frame.Left), Right = Math.Min(bounds.Right, frame.Right), Top = Math.Max(bounds.Top, found.Box.Top - pad), Bottom = Math.Min(bounds.Bottom, found.Box.Bottom + pad) };
        await AddOcrLine(found, clickTime);
    }

    private Win32.RECT BallAnchor() => App.Ball?.Visible == true ? App.Ball.Bounds : new Win32.RECT { Left = frame.Right - 40, Top = frame.Top + frame.Height / 3, Right = frame.Right - 20, Bottom = frame.Top + frame.Height / 3 + 20 };

    private void OpenCard()
    {
        if (card is not null) return;
        view = new SentenceView { Tag = "视频字幕", Caption = "画面识别，可能有错字 · 截图不上传", RecognizingCaption = "正在识别字幕…", FontSize = 18 };
        view.Extra = Transport;
        view.Neighbors = Neighbors;
        view.EmptyAction = () => sourceMode == "live" ? null : Ui.Row(6,
            Ui.Button("选择字幕文件", "\uE8E5", () => _ = PickSubtitleFile(), accent: true),
            Ui.Button("改用实时辅助字幕", "\uE90A", () => _ = SwitchToLiveCaptions()),
            Ui.Button("框选字幕位置", "\uE7A8", () => _ = PickRegion()));
        card = new FloatingCard(view, false);
        card.Dismissed += async () => { await StopFollowing(false); await StopLoop(); ResetCardData(); App.Ball?.SetState(IsActive ? "paused" : "idle"); };
    }

    // Transport 字幕卡底部：按当前来源能力显示按钮，不可用项置灰并说明原因
    private FrameworkElement Transport()
    {
        var row = new Grid { ColumnSpacing = 6 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var canSeek = player?.CanSeek == true;
        var hasLine = timeline.Count > active && active >= 0;
        var exactRange = hasLine && timeline[active].Exact && timeline[active].Start.HasValue && timeline[active].End.HasValue;

        var repeatTip = !canSeek ? "当前播放器不支持从外部跳转进度"
            : exactRange ? "从句首播到句尾后自动暂停"
            : $"画面识别模式下按约 {RewindSeconds:0} 秒回退估算重播";
        var repeatBtn = Ui.Button("重读本句", "\uE8EE", () => _ = Repeat(), tooltip: repeatTip);
        repeatBtn.IsEnabled = canSeek && hasLine;

        var left = Ui.Row(4, repeatBtn);
        if (sourceMode == "ocr") left.Children.Add(Ui.IconButton("\uE7A8", "框选字幕位置（烧录字幕或识别不准时用）", () => _ = PickRegion(), 14));
        row.Children.Add(left);

        var statusLabel = following is not null ? "跟随播放" : looping is not null ? "循环精听" : player?.Connected == true ? (player.Kind is "mpv" or "mpc" or "vlc" or "potplayer" ? $"已连接 {player.Kind.ToUpperInvariant()}" : "已连接媒体") : "未连接媒体控制";
        var state = Ui.Caption(statusLabel); state.VerticalAlignment = VerticalAlignment.Center; Grid.SetColumn(state, 1); row.Children.Add(state);

        var resume = Ui.Button(player?.Connected == true ? "继续观看" : "完成", player?.Connected == true ? "\uE768" : "\uE73E", () => _ = Resume(), accent: true);
        Grid.SetColumn(resume, 2); row.Children.Add(resume);

        var more = new WrapPanel { LineSpacing = 5 };
        if (siteGrant is { TabId: int tabId } pending)
            more.Children.Add(Ui.Button("授权这个网站", null, () => _ = OpenSiteGrant(pending, tabId)));
        var canFollow = sourceMode == "file" ? loadedTrack is not null && player?.Connected == true : band.HasValue;
        var follow = Ui.Button(following is null ? "跟随" : "停止跟随", null, () => _ = Follow(),
            tooltip: sourceMode == "file" ? "按播放器进度直接跟踪字幕文件（不截屏）" : canFollow ? "持续读取字幕所在区域" : "当前来源不支持画面跟随");
        follow.IsEnabled = canFollow;

        var canPrev = sourceMode == "file" ? filePrevIndex.HasValue : active > 0 || (band.HasValue && canSeek);
        var previous = Ui.Button("上一句", null, () => _ = Previous(), tooltip: canPrev ? "查看上一句字幕" : "已经是第一句或无法回跳");
        previous.IsEnabled = canPrev;

        Button? nextBtn = null;
        if (sourceMode == "file" || active + 1 < timeline.Count)
        {
            var canNext = sourceMode == "file" ? fileNextIndex.HasValue : active + 1 < timeline.Count;
            nextBtn = Ui.Button("下一句", null, () => _ = Next(), tooltip: canNext ? "查看下一句字幕" : "已经是最后一句");
            nextBtn.IsEnabled = canNext;
        }

        var intensive = Ui.Button(looping is null ? "精听" : "停止精听", null, () => { if (looping is not null) _ = StopLoop(); },
            tooltip: canSeek ? "按本句起止时间循环播放" : "当前播放器不支持进度控制，无法循环精听");
        intensive.IsEnabled = canSeek && hasLine;
        if (looping is null)
        {
            var options = new MenuFlyout();
            foreach (var count in new[] { 1, 3, 5 })
            {
                var item = new MenuFlyoutSubItem { Text = $"循环 {count} 次" };
                foreach (var rate in player?.CanSetRate == true ? new[] { 0.5, 0.65, 0.8, 1, 1.25 } : [1.0])
                {
                    var speed = new MenuFlyoutItem { Text = $"{rate:0.##} 倍速" };
                    speed.Click += (_, _) => _ = Loop(count, rate); item.Items.Add(speed);
                }
                options.Items.Add(item);
            }
            intensive.Flyout = options;
        }

        var fine = Ui.Button("时间微调", null, () => { });
        var fineMenu = new MenuFlyout();
        if (sourceMode == "file" && loadedTrack is not null)
        {
            var earlier = new MenuFlyoutItem { Text = "字幕提前 0.5 秒" }; earlier.Click += (_, _) => _ = ShiftFileOffset(0.5); fineMenu.Items.Add(earlier);
            var later = new MenuFlyoutItem { Text = "字幕推后 0.5 秒" }; later.Click += (_, _) => _ = ShiftFileOffset(-0.5); fineMenu.Items.Add(later);
            var resetOffset = new MenuFlyoutItem { Text = fileOffset == 0 ? "重置字幕偏移" : $"重置字幕偏移（当前 {fileOffset:+0.0;-0.0;0} 秒）", IsEnabled = Math.Abs(fileOffset) >= 0.01 };
            resetOffset.Click += (_, _) => _ = ShiftFileOffset(-fileOffset); fineMenu.Items.Add(resetOffset);
            ToolTipService.SetToolTip(fine, "字幕和画面不同步时整体微调，按字幕文件记住");
        }
        else
        {
            var ocrSeek = band.HasValue && canSeek;
            foreach (var seconds in new[] { 0.5, 1.0, 2.0 })
            {
                var item = new MenuFlyoutItem { Text = $"往前 {seconds:0.0} 秒", IsEnabled = ocrSeek };
                item.Click += (_, _) => _ = Regrab(seconds);
                fineMenu.Items.Add(item);
            }
            var reset = new MenuFlyoutItem { Text = "回到点击时刻", IsEnabled = clickFrame is not null && band.HasValue };
            reset.Click += (_, _) => _ = Regrab(null); fineMenu.Items.Add(reset);
            fine.IsEnabled = ocrSeek || (clickFrame is not null && band.HasValue);
            ToolTipService.SetToolTip(fine, ocrSeek ? "按媒体时间重新抓取字幕" : "当前来源不支持按画面重抓");
        }
        fine.Flyout = fineMenu;

        var buttons = new List<Button> { follow, previous };
        if (nextBtn is not null) buttons.Add(nextBtn);
        buttons.Add(intensive);
        buttons.Add(fine);
        foreach (var button in buttons) { button.Margin = new Thickness(0, 0, 5, 0); more.Children.Add(button); }

        var stack = Ui.Stack(6, row, more);
        // 截屏兜底模式下提供更准来源的快捷入口（方案第 6 节）
        if (sourceMode == "ocr")
        {
            var upgrade = Ui.Row(6,
                Ui.Link("选择字幕文件", () => _ = PickSubtitleFile()),
                Ui.Link("改用实时辅助字幕", () => _ = SwitchToLiveCaptions()));
            stack.Children.Add(upgrade);
        }
        return stack;
    }

    // OpenSiteGrant 请求浏览器显示权限确认页，连接失效时保留当前字幕卡
    private async Task OpenSiteGrant(BrowserBridge.CommandResult pending, int tabId)
    {
        pendingSiteGrant = (pending, process, DateTimeOffset.UtcNow.AddMinutes(5));
        if (!await BrowserBridge.RequestSiteGrantAsync(pending.ClientId, tabId, pending.Url))
        {
            pendingSiteGrant = null;
            App.Host.Balloon("无法打开授权页", "请切回原视频标签页，再发起授权。");
        }
    }

    private async Task PickSubtitleFile()
    {
        try
        {
            var picker = new FileOpenPicker();
            picker.FileTypeFilter.Add(".srt");
            picker.FileTypeFilter.Add(".vtt");
            picker.FileTypeFilter.Add(".ass");
            picker.FileTypeFilter.Add(".ssa");
            var owner = App.ShellHandle != IntPtr.Zero ? App.ShellHandle : App.Host.Handle;
            WinRT.Interop.InitializeWithWindow.Initialize(picker, owner);
            var file = await picker.PickSingleFileAsync();
            if (file is null) return;
            var track = SubtitleFiles.LoadFile(file.Path);
            if (track is null) { App.Host.Balloon("字幕文件", "未能从该文件解析出英文字幕。"); return; }
            if (process.Length > 0) await SubtitleFiles.RememberFileAsync(process, title, file.Path);
            var session = player ?? await PlayerLink.ConnectAsync(target, process);
            var pos = await session.GetPositionAsync() ?? clickTime ?? 0;
            if (!await OpenFileSubtitleAsync(session, track, pos, ""))
                App.Host.Balloon("字幕文件", "已加载字幕文件，但当前播放位置附近没有匹配句子。");
        }
        catch (Exception error) { App.Log(error); App.Host.Balloon("选择字幕文件失败", error.Message); }
    }

    private async Task SwitchToLiveCaptions()
    {
        if (!LiveCaptionMode.Active) _ = LiveCaptionMode.Toggle();
        App.Host.Balloon("实时辅助字幕", "已切换至听写模式，播放英文声音后再点悬浮球即可直接获取整句。");
        await Task.CompletedTask;
    }

    private async Task ShiftFileOffset(double delta)
    {
        if (loadedTrack is null || player is null) return;
        var next = Math.Round(Math.Clamp(fileOffset + delta, -30, 30), 2);
        await SubtitleFiles.SetOffsetAsync(loadedTrack.SourcePath, next);
        var pos = await player.GetPositionAsync() ?? (timeline.Count > active ? timeline[active].Start : null) ?? 0;
        await OpenFileSubtitleAsync(player, loadedTrack, pos, fallbackNotice);
    }

    private async Task AddOcrLine(SubtitleLocator.Found found, double? seconds, bool observed = false)
    {
        if (timeline.Count > 0) timeline[^1].End = seconds;
        timeline.Add(new Line(found.Text, seconds, null, found, exact: observed));
        if (timeline.Count > 64) timeline.RemoveAt(0);
        await ShowOcrLine(timeline.Count - 1);
    }

    private async Task ShowOcrLine(int index)
    {
        if (index < 0 || index >= timeline.Count || !CardOpen) return;
        var line = timeline[index];
        active = index;
        if (line.Found is { } found)
        {
            var image = await Bitmap(found.Pixels, found.Width, found.Height);
            if (!CardOpen || index != active || index >= timeline.Count || timeline[index] != line) return;
            card!.SetImage(image);
            view!.SavePicture = () => AnkiExport.EncodePicture(found.Pixels, found.Width, found.Height);
        }
        else
        {
            card!.SetImage(null);
            view!.SavePicture = null;
        }
        var source = process.Length == 0 ? null : new DesktopLearningSource(process, title.Length > 0 ? title : DesktopLearningSource.WindowTitle(target), sourceMode == "live" ? "live-captions" : "subtitle", title.Length > 0 ? line.Start : null);
        view!.Source = source;
        view.SetText(line.Text, true);
        if (source is not null) _ = source.Record(line.Text);
    }

    // Neighbors 显示当前句附近的上下句，中文只在展开时按需翻译
    private FrameworkElement? Neighbors()
    {
        if (sourceMode == "file" && fileNeighbors.Count >= 2 && timeline.Count > active)
        {
            var currentText = timeline[active].Text;
            var panel = Ui.Stack(4);
            foreach (var node in fileNeighbors.OfType<JsonObject>())
            {
                var lineText = node["text"]?.ToString() ?? "";
                if (lineText.Length == 0 || string.Equals(lineText, currentText, StringComparison.OrdinalIgnoreCase)) continue;
                panel.Children.Add(BuildNeighborExpander(lineText));
            }
            return panel.Children.Count > 0 ? panel : null;
        }
        if (timeline.Count < 2) return null;
        var list = Ui.Stack(4);
        for (var index = Math.Max(0, active - 2); index <= Math.Min(timeline.Count - 1, active + 1); index++)
        {
            if (index == active) continue;
            var line = timeline[index];
            list.Children.Add(BuildNeighborExpander(line.Text, line.PreviewTranslation, translated => line.PreviewTranslation = translated));
        }
        return list.Children.Count > 0 ? list : null;
    }

    private static Expander BuildNeighborExpander(string sentenceText, string? cached = null, Action<string>? onTranslated = null)
    {
        var content = Ui.Caption(cached ?? "");
        var expander = new Expander { Header = Ui.Text(sentenceText, 12, null, Ui.Secondary), Content = content, HorizontalAlignment = HorizontalAlignment.Stretch };
        expander.Expanding += async (_, _) =>
        {
            if (content.Text.Length > 0 && content.Text != "联网翻译未开启") return;
            if (!App.Settings.Flag("flowword.onlineTranslation.v1")) { content.Text = "联网翻译未开启"; return; }
            content.Text = "翻译中…";
            var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_TRANSLATE", ["sentence"] = sentenceText, ["context"] = new JsonArray() });
            content.Text = result["translation"]?.ToString() ?? result["error"]?.ToString() ?? "译文暂不可用";
            if (result["translation"]?.ToString() is { Length: > 0 } okText) onTranslated?.Invoke(okText);
        };
        return expander;
    }

    private async Task Follow()
    {
        if (following is not null) { await StopFollowing(pause: true); return; }
        if (busy) return;
        if (sourceMode == "file") { await FollowSubtitleFile(); return; }
        if (band is not { } area) return;
        var session = player;
        await StopLoop();
        var run = following = new CancellationTokenSource();
        view?.Render(); App.Ball?.SetState("idle");
        try
        {
            if (session is not null && !await session.PlayAsync()) App.Host.Balloon("字幕跟随", "当前播放器未接受播放命令，请手动继续播放。");
            var last = Environment.TickCount64;
            while (!run.IsCancellationRequested && CardOpen && Environment.TickCount64 - last < 300_000)
            {
                await Task.Delay(600, run.Token);
                if (target != IntPtr.Zero && (!Usable(target) || !frame.Equals(Win32.FrameBounds(target)))) break;
                var foreground = Win32.GetForegroundWindow();
                if (foreground != target && !Win32.IsOwn(foreground)) continue;
                var (_, _, scale) = Win32.MonitorAt(new Win32.POINT { X = area.Left, Y = area.Top });
                var found = await SubtitleLocator.ReadBand(area, scale);
                if (run.IsCancellationRequested || !CardOpen) break;
                if (found is null || timeline.Count > 0 && SubtitleLocator.SameLine(timeline[^1].Text, found.Text)) continue;
                last = Environment.TickCount64;
                var pos = await GetPlayerPositionAsync();
                await AddOcrLine(found, pos is { } p ? Math.Max(0, p - 0.3) : null, observed: true);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception error) { App.Log(error); }
        finally
        {
            if (following == run) { following = null; if (CardOpen) { view?.Render(); App.Ball?.SetState("paused"); } }
            run.Dispose();
        }
    }

    // FollowSubtitleFile 本地字幕文件跟随：按播放进度查字幕表，完全不截屏
    private async Task FollowSubtitleFile()
    {
        if (loadedTrack is null || player is null) return;
        await StopLoop();
        var run = following = new CancellationTokenSource();
        var session = player;
        var track = loadedTrack;
        view?.Render(); App.Ball?.SetState("idle");
        try
        {
            if (!await session.PlayAsync()) App.Host.Balloon("字幕跟随", "当前播放器未接受播放命令，请手动继续播放。");
            var lastIndex = fileCueIndex;
            while (!run.IsCancellationRequested && CardOpen)
            {
                await Task.Delay(350, run.Token);
                var pos = await session.GetPositionAsync();
                if (pos is null || run.IsCancellationRequested || !CardOpen) continue;
                var idx = track.Cues.FindLastIndex(c => c.Start <= pos.Value + fileOffset + 0.08 && c.End >= pos.Value + fileOffset - 0.08);
                if (idx < 0 || idx == lastIndex) continue;
                lastIndex = idx;
                await OpenFileSubtitleAsync(session, track, pos.Value, fallbackNotice, idx);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception error) { App.Log(error); }
        finally
        {
            if (following == run) { following = null; if (CardOpen) { view?.Render(); App.Ball?.SetState("paused"); } }
            run.Dispose();
        }
    }

    private async Task StopFollowing(bool pause)
    {
        var run = following;
        if (run is null) return;
        following = null; run.Cancel();
        if (pause && player is not null) { try { await player.PauseAsync(); } catch (Exception error) { App.Log(error); } }
        if (CardOpen) { view?.Render(); App.Ball?.SetState("paused"); }
    }

    private async Task Previous()
    {
        await StopFollowing(true);
        if (sourceMode == "file" && loadedTrack is not null && player is not null && filePrevIndex is { } prev)
        {
            await OpenFileSubtitleAsync(player, loadedTrack, 0, fallbackNotice, prev);
            return;
        }
        if (active > 0) await ShowOcrLine(active - 1);
        else await Regrab(3);
    }

    private async Task Next()
    {
        await StopFollowing(true);
        if (sourceMode == "file" && loadedTrack is not null && player is not null && fileNextIndex is { } next)
        {
            await OpenFileSubtitleAsync(player, loadedTrack, 0, fallbackNotice, next);
            return;
        }
        if (active + 1 < timeline.Count) await ShowOcrLine(active + 1);
    }

    // Regrab 画面识别模式下重认点击瞬间，或跳到指定偏移后再抓取画面
    private async Task Regrab(double? back)
    {
        if (busy || band is not { } area || !CardOpen) return;
        busy = true;
        try
        {
            await StopFollowing(true); await StopLoop();
            SubtitleLocator.Found? found;
            var seconds = clickTime;
            if (back is null && clickFrame is { } shot) found = await SubtitleLocator.Locate(shot, frame, null, area);
            else
            {
                var session = player;
                if (back is not { } offset || session is null || await session.GetPositionAsync() is not { } current) return;
                var baseline = offset == 3 && timeline.Count > active ? timeline[active].Start : clickTime;
                seconds = Math.Max(0, (baseline ?? current) - offset);
                if (!await session.SeekAsync(seconds.Value)) { App.Host.Balloon("字幕时间微调", "播放器未接受跳转命令。"); return; }
                if (offset == 3 && await session.PlayAsync()) await Task.Delay(400);
                await session.PauseAsync();
                await Task.Delay(300);
                var (_, _, scale) = Win32.MonitorAt(new Win32.POINT { X = area.Left, Y = area.Top });
                found = await SubtitleLocator.ReadBand(area, scale);
            }
            if (!CardOpen) return;
            if (found is null) App.Host.Balloon("字幕时间微调", "这帧没有识别到英文字幕。");
            else
            {
                var index = timeline.FindLastIndex(line => SubtitleLocator.SameLine(line.Text, found.Text) && Math.Abs((line.Start ?? 0) - (seconds ?? 0)) < 0.7);
                if (index >= 0) await ShowOcrLine(index);
                else { timeline.Insert(active, new Line(found.Text, seconds, null, found)); await ShowOcrLine(active); }
            }
        }
        catch (Exception error) { App.Log(error); App.Host.Balloon("字幕时间微调", "重抓失败，请重试。"); }
        finally { busy = false; }
    }

    // Loop 重读本句 / 精听循环：有精确句子起止时间时从句首播到句尾自动停，无精确时间时按回退秒数估算
    private async Task Loop(int count, double rate, double? rewind = null)
    {
        if (busy || looping is not null || player is not { } session || !session.CanSeek || timeline.Count <= active) return;
        await StopFollowing(true);
        var line = timeline[active];
        var estimate = Math.Max(1.5, line.Text.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length * 0.35);
        double start, end;
        bool useExact = false;
        if (line.Exact && line.Start is { } exactStart && line.End is { } exactEnd && exactEnd > exactStart + 0.08)
        {
            useExact = true;
            start = Math.Max(0, exactStart - 0.05);
            end = exactEnd;
        }
        else
        {
            var position = line.Start ?? await session.GetPositionAsync() ?? 0;
            start = Math.Max(0, position - (rewind ?? (line.Exact ? 0 : estimate * 0.65)));
            var dur = rewind is { } seconds ? seconds + 1.2 : line.Exact && line.End is { } e && e > start ? Math.Clamp(e - start, 0.6, 20) : estimate;
            end = start + dur;
        }
        var duration = Math.Clamp(end - start, 0.4, 26);

        var run = looping = new CancellationTokenSource();
        var done = loopFinished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        double? previous = null;
        var changedRate = false;
        view?.Render();
        try
        {
            if (session.CanSetRate)
            {
                previous = await session.GetRateAsync();
                if (previous != rate) changedRate = await session.SetRateAsync(rate);
            }
            var actual = Math.Max(0.1, changedRate ? rate : previous ?? 1);
            var exactPlayer = session.Kind is "mpv" or "mpc" or "vlc" or "potplayer";
            for (var i = 0; i < count && !run.IsCancellationRequested; i++)
            {
                if (!await session.SeekAsync(start) || !await session.PlayAsync()) { App.Host.Balloon("重读本句", "当前播放器未接受跳转或播放命令。"); break; }
                if (useExact && exactPlayer)
                {
                    var deadline = Environment.TickCount64 + (long)((duration / actual + 2.5) * 1000);
                    while (!run.IsCancellationRequested && Environment.TickCount64 < deadline)
                    {
                        await Task.Delay(60, run.Token);
                        var nowPos = await session.GetPositionAsync();
                        if (nowPos is { } p && p >= end - 0.04) break;
                    }
                }
                else
                {
                    await Task.Delay(TimeSpan.FromSeconds(duration / actual), run.Token);
                }
                await session.PauseAsync();
                if (i + 1 < count) await Task.Delay(180, run.Token);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception error) { App.Log(error); }
        finally
        {
            try { await session.PauseAsync(); if (changedRate) await session.SetRateAsync(previous ?? 1); } catch (Exception error) { App.Log(error); }
            looping = null; loopFinished = null; run.Dispose(); done.TrySetResult();
            if (CardOpen) view?.Render();
        }
    }

    private async Task StopLoop()
    {
        var finished = loopFinished;
        looping?.Cancel();
        if (finished is not null) await finished.Task;
    }

    // PresentLive 从实时辅助字幕（单句或带时间范围的历史列表）打开字幕卡
    public Task PresentLive(string? sentence)
    {
        var entries = sentence is null ? new List<LiveCaptionMode.Entry>() : new List<LiveCaptionMode.Entry> { new(sentence, null, null, DateTimeOffset.UtcNow) };
        return PresentLive(entries, entries.Count - 1);
    }

    public async Task PresentLive(List<LiveCaptionMode.Entry> entries, int activeIndex, PlayerLink.Session? existingPlayer = null, string note = "")
    {
        await StopFollowing(false);
        await StopLoop();
        ResetCardData();
        sourceMode = "live";
        sourceLabel = "实时辅助字幕";
        LastMethod = "live-captions";
        fallbackNotice = note;
        target = PickTarget();
        process = Win32.ProcessName(target);
        if (target != IntPtr.Zero) frame = Win32.FrameBounds(target);
        if (existingPlayer is not null) player = existingPlayer;
        else
        {
            var session = entries.Count > 0 && !BrowserBridge.IsBrowserProcess(process) ? await MediaControl.ForWindow(target) : null;
            var pausedSmtc = await MediaControl.Pause(session);
            player = new PlayerLink.Session { Kind = pausedSmtc is not null ? "smtc" : "none", Smtc = pausedSmtc, Title = await MediaControl.Title(pausedSmtc) };
        }
        title = player.Title.Length > 0 ? player.Title : "实时辅助字幕";

        OpenCard();
        ApplySourceCaption();
        card!.Present(sourceLabel, title, BallAnchor(), true, 450);
        card.SetImage(null);
        view!.SavePicture = null;
        if (entries.Count == 0 || activeIndex < 0 || activeIndex >= entries.Count)
        {
            view.Source = null;
            view.SetEmpty("还没有完整的英文实时字幕。播放一段英文声音后再试。");
            return;
        }
        foreach (var entry in entries)
            timeline.Add(new Line(entry.Text, entry.Start, entry.End, found: null, exact: entry.Start.HasValue && entry.End.HasValue));
        active = Math.Clamp(activeIndex, 0, timeline.Count - 1);
        ShowCurrentNonOcrLine("live-captions");
    }

    // Resume 收起字幕卡并继续播放之前暂停的视频
    public async Task Resume()
    {
        await StopFollowing(false);
        await StopLoop();
        var session = player; player = null;
        card?.Hide(); ResetCardData(); App.Ball?.SetState(IsActive ? "paused" : "idle");
        if (session is not null) await session.PlayAsync();
    }

    // Repeat 重读本句：有精确范围时从句首播到句尾停，画面识别兜底时按回退秒数重播
    public async Task Repeat()
    {
        if (extensionControlled)
        {
            await BrowserBridge.TryCommandAsync(process, title, "repeat-sentence", extensionClientId, extensionTabId);
            return;
        }
        if (player?.CanSeek == true && timeline.Count > active && active >= 0)
        {
            var exact = timeline[active].Exact && timeline[active].Start.HasValue && timeline[active].End.HasValue;
            await Loop(1, 1, exact ? null : RewindSeconds);
            return;
        }
        App.Host.Balloon("无法重读本句", "这个播放器不支持从外部跳转进度，可以在播放器里往回跳。");
    }

    // PickRegionFromMenu 悬浮球菜单「框选字幕位置」：先认准正在看的窗口，框好后暂停并按新位置识别
    public async Task PickRegionFromMenu()
    {
        if (busy) return;
        target = PickTarget();
        var (bounds, _, _) = Win32.MonitorAt(App.Ball?.Center ?? new Win32.POINT());
        frame = target != IntPtr.Zero ? Win32.FrameBounds(target) : bounds;
        var (monitor, _, _) = Win32.MonitorAt(new Win32.POINT { X = frame.Left + frame.Width / 2, Y = frame.Top + frame.Height / 2 });
        full = frame.Left <= monitor.Left + 2 && frame.Top <= monitor.Top + 2 && frame.Right >= monitor.Right - 2 && frame.Bottom >= monitor.Bottom - 2;
        process = Win32.ProcessName(target);
        await PickRegion(pauseAfter: true);
    }

    private async Task PickRegion(bool pauseAfter = false)
    {
        card?.Hide();
        await Task.Delay(120);
        var picked = await App.Capture.PickRegion("框住视频里字幕出现的那一条区域（左右留宽一点），松手保存 · Esc 取消", new Win32.POINT { X = frame.Left + frame.Width / 2, Y = frame.Top + frame.Height / 2 });
        if (picked is not { } rect) { if (view is not null) card?.Present(sourceLabel, title, BallAnchor(), true, 400); return; }
        if (frame.Width > 0 && frame.Height > 0 && process.Length > 0)
        {
            var regions = (Options["regions"] as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
            regions[$"{process}|{(full ? "full" : "window")}"] = new JsonObject { ["x"] = (rect.Left - frame.Left) / (double)frame.Width, ["y"] = (rect.Top - frame.Top) / (double)frame.Height, ["w"] = rect.Width / (double)frame.Width, ["h"] = rect.Height / (double)frame.Height };
            var options = (JsonObject)Options.DeepClone(); options["regions"] = regions; await App.Settings.Set("native.subtitle", options);
        }
        busy = true; App.Ball?.SetState("busy");
        try { await Capture(target, pauseAfter && player is null, rect); } finally { busy = false; App.Ball?.SetState(IsActive ? "paused" : "idle"); }
    }

    private Win32.RECT? SavedRegion()
    {
        if (process.Length == 0 || (Options["regions"] as JsonObject)?[$"{process}|{(full ? "full" : "window")}"] is not JsonObject saved) return null;
        double x = saved["x"]?.GetValue<double>() ?? 0, y = saved["y"]?.GetValue<double>() ?? 0, w = saved["w"]?.GetValue<double>() ?? 0, h = saved["h"]?.GetValue<double>() ?? 0;
        if (w <= 0 || h <= 0) return null;
        return new Win32.RECT { Left = frame.Left + (int)(x * frame.Width), Top = frame.Top + (int)(y * frame.Height), Right = frame.Left + (int)((x + w) * frame.Width), Bottom = frame.Top + (int)((y + h) * frame.Height) };
    }

    public static async Task ClearRegions() { var options = (JsonObject)Options.DeepClone(); options.Remove("regions"); await App.Settings.Set("native.subtitle", options); }
    public static int RegionCount => (Options["regions"] as JsonObject)?.Count ?? 0;

    // TogglePlayback / RepeatSentence 全局快捷键：优先转给已接管的扩展或打开中的字幕卡
    public async Task TogglePlayback()
    {
        if (extensionControlled) { await Toggle(); return; }
        if (CardOpen) { await Resume(); return; }
        var hwnd = PickTarget();
        var proc = Win32.ProcessName(hwnd);
        if (BrowserBridge.IsBrowserProcess(proc))
        {
            var res = await BrowserBridge.TryCommandAsync(proc, DesktopLearningSource.WindowTitle(hwnd), "play-pause");
            if (res.Handled)
            {
                if (res.Resumed)
                {
                    extensionControlled = false;
                    extensionTabId = null;
                    App.Ball?.SetState("idle");
                    return;
                }
                process = proc; title = res.Title;
                extensionControlled = res.Paused; extensionClientId = res.ClientId; extensionTabId = res.TabId;
                App.Ball?.SetState(res.Paused ? "paused" : "idle");
                RecordBrowserSource(proc, res);
            }
            else if (res.Reason == "play-blocked" && res.Error.Length > 0) App.Host.Balloon(Brand.Name, res.Error);
            else App.Host.Balloon("无法控制浏览器视频", DescribeBridgeFallback(res.Reason));
            return;
        }
        if (!await MediaControl.Toggle(await MediaControl.ForWindow(hwnd))) App.Host.Balloon("无法控制媒体", "没有找到与当前窗口匹配的媒体会话。");
    }

    public async Task RepeatSentence()
    {
        if (extensionControlled) { await Repeat(); return; }
        if (CardOpen) { await Repeat(); return; }
        var hwnd = PickTarget();
        var proc = Win32.ProcessName(hwnd);
        if (BrowserBridge.IsBrowserProcess(proc))
        {
            var res = await BrowserBridge.TryCommandAsync(proc, DesktopLearningSource.WindowTitle(hwnd), "repeat-sentence");
            if (!res.Handled) App.Host.Balloon("无法重读本句", DescribeBridgeFallback(res.Reason));
            return;
        }
        if (!await MediaControl.Rewind(await MediaControl.ForWindow(hwnd), RewindSeconds)) App.Host.Balloon("无法重读本句", "没有找到与当前窗口匹配且支持跳转的媒体会话。");
    }

    private Task<double?> GetPlayerPositionAsync() => player is not null ? player.GetPositionAsync() : Task.FromResult<double?>(null);

    private static async Task<SoftwareBitmapSource> Bitmap(byte[] pixels, int width, int height)
    {
        using var bitmap = SoftwareBitmap.CreateCopyFromBuffer(pixels.AsBuffer(), BitmapPixelFormat.Bgra8, width, height, BitmapAlphaMode.Premultiplied);
        var source = new SoftwareBitmapSource(); await source.SetBitmapAsync(bitmap); return source;
    }
}
