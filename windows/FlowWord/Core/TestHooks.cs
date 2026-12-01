using System.Text.Json.Nodes;
using Microsoft.UI.Dispatching;

namespace FlowWord.Core;

// TestHooks 只在环境变量 FLOWWORD_NATIVE_TEST=1 时启用的自动化测试入口：测试脚本把命令写进数据目录的 test-command.json，
// 再触发命名事件；结果写回 test-result.json。用来在不移动真实鼠标的情况下验证框选、结果卡与学习浏览器
internal static class TestHooks
{
    public static bool Enabled => Environment.GetEnvironmentVariable("FLOWWORD_NATIVE_TEST") == "1";
    private static string CommandFile => Path.Combine(AppPaths.DataDir, "test-command.json");
    private static string ResultFile => Path.Combine(AppPaths.DataDir, "test-result.json");

    public static void Start(DispatcherQueue dispatcher)
    {
        if (!Enabled) return;
        var signal = new EventWaitHandle(false, EventResetMode.AutoReset, Environment.GetEnvironmentVariable("FLOWWORD_NATIVE_TEST_SIGNAL") ?? "FlowWord.Native.Test");
        new Thread(() =>
        {
            while (signal.WaitOne())
            {
                var done = new ManualResetEventSlim();
                dispatcher.TryEnqueue(async () =>
                {
                    JsonObject result;
                    try { result = await Run(JsonNode.Parse(File.ReadAllText(CommandFile)) as JsonObject ?? new JsonObject()); }
                    catch (Exception error) { result = new JsonObject { ["ok"] = false, ["error"] = error.ToString() }; }
                    File.WriteAllText(ResultFile + ".tmp", result.ToJsonString()); File.Move(ResultFile + ".tmp", ResultFile, true);
                    done.Set();
                });
                done.Wait();
            }
        }) { IsBackground = true }.Start();
    }

    // FindWindow 按标题找可见的顶层窗口（含其他程序，例如测试用的 Edge 窗口）
    private static IntPtr FindWindow(string title)
    {
        var found = IntPtr.Zero;
        EnumWindows((hwnd, _) => { if (!Win32.IsWindowVisible(hwnd)) return true; var text = new System.Text.StringBuilder(256); GetWindowText(hwnd, text, 256); if (text.ToString() == title || title.StartsWith("FlowWord video") && text.ToString().StartsWith(title)) { found = hwnd; return false; } return true; }, IntPtr.Zero);
        return found;
    }
    private delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder text, int count);

    // Load 读入 PNG 作为一帧「屏幕画面」，用于在没有真实屏幕时检查字幕定位
    private static async Task<ScreenShot> Load(string path)
    {
        using var stream = File.OpenRead(path).AsRandomAccessStream();
        var decoder = await Windows.Graphics.Imaging.BitmapDecoder.CreateAsync(stream);
        using var bitmap = await decoder.GetSoftwareBitmapAsync(Windows.Graphics.Imaging.BitmapPixelFormat.Bgra8, Windows.Graphics.Imaging.BitmapAlphaMode.Premultiplied);
        var pixels = new byte[bitmap.PixelWidth * bitmap.PixelHeight * 4];
        bitmap.CopyToBuffer(System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions.AsBuffer(pixels));
        return new ScreenShot(pixels, bitmap.PixelWidth, bitmap.PixelHeight, new Win32.RECT { Right = bitmap.PixelWidth, Bottom = bitmap.PixelHeight }, 1);
    }

    private static async Task<JsonObject> Run(JsonObject command)
    {
        switch (command["type"]?.ToString())
        {
            case "capture-rect":
                return await App.Capture.TestCapture((int)command["x"]!, (int)command["y"]!, (int)command["width"]!, (int)command["height"]!);
            case "capture-fixture":
            {
                var fixture = await Load(command["image"]!.ToString());
                var (bounds, _, scale) = Win32.CursorMonitor();
                const int margin = 50;
                if (fixture.Width + margin > bounds.Width || fixture.Height + margin > bounds.Height)
                    throw new InvalidOperationException("测试图片超过显示器尺寸");
                var pixels = new byte[checked(bounds.Width * bounds.Height * 4)];
                for (var y = 0; y < fixture.Height; y++)
                    Buffer.BlockCopy(fixture.Pixels, y * fixture.Width * 4, pixels, ((y + margin) * bounds.Width + margin) * 4, fixture.Width * 4);
                var shot = new ScreenShot(pixels, bounds.Width, bounds.Height, bounds, scale);
                return await App.Capture.TestCapture(bounds.Left + margin, bounds.Top + margin, fixture.Width, fixture.Height, shot);
            }
            case "capture-layout":
                return await App.Capture.TestLayout((int)command["x"]!, (int)command["y"]!);
            case "result-pin-close": return new JsonObject { ["ok"] = UI.ResultCard.TestPinAndClose() };
            case "engine":
                return await App.Engine.Send((JsonObject)command["message"]!.DeepClone());
            case "explain-content-denied":
                return await HostCommands.Content(null!, new JsonObject { ["type"] = "FLOWWORD_EXPLAIN" }, "https://example.test/") as JsonObject ?? new JsonObject();
            case "selection-language":
                var selectedLanguage = Uia.SelectionConfigured(command["text"]?.ToString());
                return new JsonObject { ["language"] = selectedLanguage?.Language, ["text"] = selectedLanguage?.Text };
            case "ocr-language":
            {
                var image = await Load(command["image"]!.ToString());
                var recognized = await OcrService.RecognizeConfigured(image.Pixels, image.Width, image.Height);
                return new JsonObject { ["ok"] = true, ["text"] = recognized.Text };
            }
            case "translation-replay":
                return await TranslationReplay(command["mode"]?.ToString() ?? "codex-cli", (bool?)command["blocks"] == true, (bool?)command["cancel"] == true);
            case "open":
                App.Shell?.Open(command["page"]?.ToString() ?? "home", command["parameter"]?.ToString());
                await Task.Delay(300); return new JsonObject { ["ok"] = true };
            case "browser":
            {
                App.Shell?.OpenBrowser(command["url"]!.ToString(), null);
                var page = UI.Pages.BrowserPage.Current!;
                for (var i = 0; i < 100 && (page.Core is null || page.Core.Source != command["url"]!.ToString() && !page.Core.Source.StartsWith(command["url"]!.ToString())); i++) await Task.Delay(100);
                await Task.Delay((int?)command["wait"] ?? 1500);
                await page.Core!.ExecuteScriptAsync("window.__flowwordTest = undefined; Promise.resolve(" + (command["script"]?.ToString() ?? "document.title") + ").then((v) => { window.__flowwordTest = v; })");
                string value = "null";
                for (var i = 0; i < 50 && value == "null"; i++) { await Task.Delay(100); value = await page.Core.ExecuteScriptAsync("window.__flowwordTest === undefined ? null : window.__flowwordTest"); }
                return new JsonObject { ["ok"] = true, ["value"] = JsonNode.Parse(value) };
            }
            case "settings": await App.Settings.Merge((JsonObject)command["patch"]!.DeepClone()); return new JsonObject { ["ok"] = true };
            case "theme": await App.Settings.Set("native.theme", command["value"]?.ToString() ?? "system"); App.ApplyTheme(); await Task.Delay(500); return new JsonObject { ["ok"] = true, ["dark"] = Theme.EffectiveDark };
            case "state":
            {
                var ball = App.Ball?.Bounds ?? new Win32.RECT();
                return new JsonObject
                {
                    ["ok"] = true, ["timing"] = App.Capture.LastTiming, ["cards"] = UI.ResultCard.OpenTexts(), ["browser"] = App.Shell?.BrowserUrl, ["hotkeys"] = string.Join(",", App.Hotkeys.Current.Select(item => item.Key + "=" + item.Value)),
                    ["ball"] = new JsonObject { ["x"] = ball.Left, ["y"] = ball.Top, ["width"] = ball.Width, ["height"] = ball.Height, ["state"] = App.Ball?.State, ["visible"] = App.Ball?.Visible },
                    ["subtitle"] = new JsonObject { ["open"] = App.Subtitles.CardOpen, ["text"] = App.Subtitles.LastText, ["method"] = App.Subtitles.LastMethod, ["debug"] = SubtitleLocator.LastDebug, ["timeline"] = App.Subtitles.TestTimeline() },
                    ["text"] = UI.GlobalText.State(), ["lastExternal"] = Win32.ClassOf(InputWatcher.LastExternal), ["hook"] = InputWatcher.Running,
                };
            }
            case "media":
            {
                var manager = await Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
                var list = new JsonArray();
                var expected = command["title"]?.ToString() ?? "";
                foreach (var session in manager.GetSessions())
                {
                    var title = await MediaControl.Title(session);
                    if (expected.Length > 0 && title != expected) continue;
                    list.Add(new JsonObject { ["app"] = session.SourceAppUserModelId, ["status"] = session.GetPlaybackInfo().PlaybackStatus.ToString(), ["title"] = title });
                }
                return new JsonObject { ["ok"] = true, ["sessions"] = list };
            }
            case "media-match":
            {
                var titles = ((JsonArray)command["titles"]!).Select(title => title?.ToString() ?? "").ToArray();
                return new JsonObject { ["ok"] = true, ["index"] = MediaControl.MatchTitle(command["window"]?.ToString() ?? "", titles, command["expected"]?.ToString() ?? "") };
            }
            case "uia-selection": { var hit = await Uia.SelectedText(2000); return new JsonObject { ["ok"] = true, ["text"] = hit?.Text, ["context"] = hit?.Context }; }
            case "uia-word":
            {
                var point = new Win32.POINT { X = (int)command["x"]!, Y = (int)command["y"]! };
                var hit = await Uia.WordAt(point, 2000); var ocr = await UI.GlobalText.OcrWordAt(point);
                return new JsonObject { ["ok"] = true, ["uia"] = hit?.Text, ["ocr"] = ocr?.Text };
            }
            case "uia-probe":
            {
                var hwnd = FindWindow(command["title"]!.ToString());
                return new JsonObject { ["ok"] = hwnd != IntPtr.Zero, ["result"] = hwnd == IntPtr.Zero ? "window not found" : await Uia.Probe(hwnd, command["part"]?.ToString()) };
            }
            case "uia-locate":
            {
                var hwnd = FindWindow(command["title"]!.ToString());
                return new JsonObject { ["ok"] = hwnd != IntPtr.Zero, ["rect"] = hwnd == IntPtr.Zero ? null : await Uia.Locate(hwnd, command["text"]!.ToString()) };
            }
            case "ball-click": await App.Subtitles.Toggle(); return new JsonObject { ["ok"] = true };
            case "click-diagnose":
            {
                var hwnd = command["title"]?.ToString() is { Length: > 0 } wanted ? FindWindow(wanted) : UI.SubtitleController.TestPickTarget();
                var diag = await UI.SubtitleController.DiagnoseClick(hwnd);
                diag["ok"] = hwnd != IntPtr.Zero;
                return diag;
            }
            case "ball-move":
            {
                await App.Ball!.TestMove((int)command["x"]!, (int)command["y"]!);
                await Task.Delay(250);
                var rect = App.Ball.Bounds;
                return new JsonObject { ["ok"] = true, ["x"] = rect.Left, ["y"] = rect.Top, ["width"] = rect.Width, ["height"] = rect.Height, ["dpi"] = Win32.GetDpiForWindow(App.Ball.Handle) };
            }
            case "ball-hover":
            {
                App.Ball!.TestPointer((double?)command["nx"], (double?)command["ny"]);
                await Task.Delay(80);
                return new JsonObject { ["ok"] = true, ["hovering"] = App.Ball.Hovering, ["motion"] = UI.Motion.Enabled };
            }
            case "subtitle-action":
            {
                var action = command["action"]?.ToString() ?? "";
                bool ok = true;
                switch (action)
                {
                    case "capture-frame":
                    {
                        var shot = await Load(command["image"]!.ToString());
                        var area = new Win32.RECT { Left = (int)command["left"]!, Top = (int)command["top"]!, Right = (int)command["right"]!, Bottom = (int)command["bottom"]! };
                        ok = await App.Subtitles.TestCaptureFrame(shot, area, command["process"]?.ToString() ?? "");
                        break;
                    }
                    case "append-frame":
                    {
                        var shot = await Load(command["image"]!.ToString());
                        var area = new Win32.RECT { Left = (int)command["left"]!, Top = (int)command["top"]!, Right = (int)command["right"]!, Bottom = (int)command["bottom"]! };
                        await App.Subtitles.TestAppendLine(shot, area);
                        break;
                    }
                    case "follow": _ = App.Subtitles.TestFollow(); await Task.Delay(250); break;
                    case "stop-follow": await App.Subtitles.TestStopFollow(pause: true); break;
                    case "previous": await App.Subtitles.TestPrevious(); break;
                    case "next": await App.Subtitles.TestNext(); break;
                    case "regrab": await App.Subtitles.TestRegrab((double?)command["back"]); break;
                    case "shift-offset": await App.Subtitles.TestShiftOffset((double?)command["delta"] ?? 0.5); break;
                    case "load-file": ok = await App.Subtitles.TestLoadSubtitleFile(command["path"]!.ToString(), (double?)command["position"] ?? 0, command["process"]?.ToString() ?? "PotPlayerMini64"); break;
                    case "loop": await App.Subtitles.TestLoop((int?)command["count"] ?? 2, (double?)command["rate"] ?? 1.0); break;
                    case "resume": await App.Subtitles.Resume(); break;
                    case "present-live": await App.Subtitles.PresentLive([new UI.LiveCaptionMode.Entry(command["sentence"]?.ToString() ?? "", null, null, DateTimeOffset.UtcNow)], 0, new PlayerLink.Session { Kind = "none" }); break;
                    case "live-ingest":
                    {
                        UI.LiveCaptionMode.TestSeed([]);
                        UI.LiveCaptionMode.IngestRaw(command["raw"]?.ToString() ?? "", "", (double?)command["position"]);
                        var snap = UI.LiveCaptionMode.TrySnapshot((double?)command["position"], requireFresh: false);
                        if (snap is { } data) await App.Subtitles.PresentLive(data.Entries, data.ActiveIndex, new PlayerLink.Session { Kind = "none" });
                        else ok = false;
                        break;
                    }
                    default: ok = false; break;
                }
                return new JsonObject { ["ok"] = ok, ["open"] = App.Subtitles.CardOpen, ["text"] = App.Subtitles.LastText, ["source"] = App.Subtitles.LastSource, ["sourceLabel"] = App.Subtitles.LastSourceLabel, ["timeline"] = App.Subtitles.TestTimeline() };
            }
            case "bridge-status":
                return await BrowserBridge.TestStatusAsync();
            case "bridge-command":
            {
                var res = await BrowserBridge.TryCommandAsync(command["process"]?.ToString() ?? "msedge", command["windowTitle"]?.ToString() ?? "", command["command"]?.ToString() ?? "toggle-playback");
                return new JsonObject
                {
                    ["ok"] = res.Handled, ["connected"] = res.Connected, ["handled"] = res.Handled, ["reason"] = res.Reason,
                    ["paused"] = res.Paused, ["resumed"] = res.Resumed, ["phase"] = res.Phase, ["text"] = res.Text, ["start"] = res.Start, ["end"] = res.End,
                    ["title"] = res.Title, ["error"] = res.Error, ["clientId"] = res.ClientId, ["tabId"] = res.TabId,
                };
            }
            case "bridge-manifest-test":
            {
                var path = BrowserBridge.RegisterHost(BrowserBridge.ParseExtensionIds(command["extraIds"]?.ToString()), AppPaths.DataDir, writeRegistry: false);
                return new JsonObject { ["ok"] = File.Exists(path), ["path"] = path, ["content"] = JsonNode.Parse(File.ReadAllText(path)) };
            }
            case "bridge-discover-test":
            {
                var ids = BrowserBridge.DiscoverExtensionIds([command["root"]!.ToString()]);
                return new JsonObject { ["ok"] = true, ["ids"] = new JsonArray(ids.Select(id => (JsonNode)id).ToArray()) };
            }
            case "update-state": { var state = UpdateService.TestState(); state["ok"] = true; return state; }
            // quit 与托盘「退出」相同；先写回结果再退出
            case "quit": _ = Task.Delay(300).ContinueWith(_ => App.Shell?.DispatcherQueue.TryEnqueue(App.Quit)); return new JsonObject { ["ok"] = true };
            // update-auto-now 立即跑一次后台自动更新（检查 → 下载），等到有结果
            case "update-auto-now":
            {
                await UpdateService.AutoRun();
                var state = UpdateService.TestState(); state["ok"] = true; return state;
            }
            case "bridge-copy-test":
            {
                var root = Path.GetFullPath(command["root"]?.ToString() ?? Path.Combine(AppPaths.DataDir, "bridge-copy"));
                var exe = BrowserBridge.PrepareBridgeExe(root);
                return new JsonObject { ["ok"] = File.Exists(exe), ["path"] = exe, ["inBridgeRoot"] = Path.GetFullPath(exe).StartsWith(root, StringComparison.OrdinalIgnoreCase) };
            }
            case "resize-main":
            {
                if (App.Shell is null) return new JsonObject { ["ok"] = false };
                var w = (int)command["width"]!;
                var h = (int)command["height"]!;
                var pos = App.Shell.AppWindow.Position;
                UI.Ui.Place(App.Shell.AppWindow, new Windows.Graphics.RectInt32(pos.X, pos.Y, w, h));
                await Task.Delay(250);
                return new JsonObject { ["ok"] = true, ["width"] = App.Shell.AppWindow.Size.Width, ["height"] = App.Shell.AppWindow.Size.Height };
            }
            case "subtitle-parse":
            {
                var track = SubtitleFiles.LoadFile(command["path"]!.ToString()) ?? SubtitleFiles.LoadForVideo(command["path"]!.ToString());
                if (track is null) return new JsonObject { ["ok"] = false, ["error"] = "解析失败" };
                var cues = new JsonArray(track.Cues.Select(c => (JsonNode)new JsonObject { ["start"] = c.Start, ["end"] = c.End, ["text"] = c.Text }).ToArray());
                return new JsonObject { ["ok"] = true, ["displayName"] = track.DisplayName, ["format"] = track.Format, ["count"] = track.Cues.Count, ["cues"] = cues };
            }
            case "ocr-quality":
            {
                var bad = command["bad"]?.ToString() ?? "SO | bought more";
                var good = command["good"]?.ToString() ?? "So I bought more";
                return new JsonObject
                {
                    ["ok"] = true,
                    ["badScore"] = OcrService.Score(bad),
                    ["goodScore"] = OcrService.Score(good),
                    ["cleanedBad"] = SubtitleLocator.Clean(bad),
                    ["keepCase"] = OcrService.KeepCase(good, bad),
                };
            }
            case "selection-menu":
            {
                var hwnd = command["title"] is null ? IntPtr.Zero : FindWindow(command["title"]!.ToString());
                UI.GlobalText.Selection? sel = command["text"] is null ? null : new UI.GlobalText.Selection(command["text"]!.ToString(), command["context"]?.ToString() ?? "", hwnd);
                Win32.POINT? at = command["x"] is null ? null : new Win32.POINT { X = (int)command["x"]!, Y = (int)command["y"]! };
                await UI.GlobalText.TestMenu((int)command["action"]!, sel, at);
                await Task.Delay(350);
                return new JsonObject { ["ok"] = true, ["text"] = UI.GlobalText.State() };
            }
            case "clipboard-translate":
                await UI.ClipboardTools.Translate();
                await Task.Delay(400);
                return new JsonObject { ["ok"] = true, ["text"] = UI.GlobalText.State() };
            case "clipboard-own-write":
                ClipboardGrab.WriteText(command["text"]!.ToString());
                await Task.Delay(350);
                return new JsonObject { ["ok"] = true, ["text"] = UI.GlobalText.State() };
            case "silent-ocr":
            {
                var shot = await Load(command["image"]!.ToString());
                var area = new Win32.RECT { Left = (int)command["left"]!, Top = (int)command["top"]!, Right = (int)command["right"]!, Bottom = (int)command["bottom"]! };
                var recognized = await UI.ClipboardTools.RecognizeArea(shot, area);
                await Task.Delay(300);
                return new JsonObject { ["ok"] = recognized is not null, ["recognized"] = recognized, ["noticeOpen"] = UI.ClipboardTools.NoticeOpen, ["cards"] = UI.ResultCard.OpenTexts() };
            }
            case "anki-export":
            {
                var list = ((JsonArray)command["entries"]!).OfType<JsonObject>().Select(item => (JsonObject)item.DeepClone()).ToList();
                return await AnkiExport.Export(list);
            }
            case "tts-voices":
            {
                var voices = new JsonArray(Windows.Media.SpeechSynthesis.SpeechSynthesizer.AllVoices.Select(v => (JsonNode)new JsonObject { ["lang"] = v.Language, ["name"] = v.DisplayName }).ToArray());
                var sapi = new JsonArray(UI.Speech.SapiLanguages().Select(lang => (JsonNode?)JsonValue.Create(lang)).ToArray());
                return new JsonObject { ["ok"] = true, ["voices"] = voices, ["sapi"] = sapi };
            }
            case "subtitle-frames":
            {
                var first = await Load(command["first"]!.ToString()); var second = command["second"] is null ? null : await Load(command["second"]!.ToString());
                var window = new Win32.RECT { Left = (int)command["left"]!, Top = (int)command["top"]!, Right = (int)command["right"]!, Bottom = (int)command["bottom"]! };
                var found = await SubtitleLocator.Locate(first, window, second, null);
                return new JsonObject { ["ok"] = found is not null, ["text"] = found?.Text, ["method"] = found?.Method, ["box"] = found is null ? null : $"{found.Box.Left},{found.Box.Top},{found.Box.Width}x{found.Box.Height}", ["debug"] = SubtitleLocator.LastDebug };
            }
            case "select": UI.GlobalText.Selected(new UI.GlobalText.Selection(command["text"]!.ToString(), command["context"]?.ToString() ?? ""), new Win32.POINT { X = (int)command["x"]!, Y = (int)command["y"]! }); await Task.Delay(600); return new JsonObject { ["ok"] = true };
            case "bar-translate": UI.GlobalText.TestClick("translate"); await Task.Delay(1500); return new JsonObject { ["ok"] = true };
            // AI 讲解卡：bar-ask 等同在划词工具条点「讲解」；explain-ask 点选项（preset 为选项 id）或输入问题；explain-state 读每轮问答与增量次数
            case "bar-ask": UI.GlobalText.TestAsk(); await Task.Delay(400); return UI.AskCard.TestState();
            case "explain-open": UI.AskCard.TestOpen(command["term"]!.ToString(), command["context"]?.ToString() ?? "", new Win32.POINT { X = (int)command["x"]!, Y = (int)command["y"]! }); await Task.Delay(400); return UI.AskCard.TestState();
            case "explain-ask":
            {
                if (UI.AskCard.Current is not { } view) return new JsonObject { ["ok"] = false, ["error"] = "讲解卡没有打开" };
                var asking = view.TestAsk(command["preset"]?.ToString(), command["question"]?.ToString());
                if (command["wait"]?.GetValue<bool>() != false) await asking;
                await Task.Delay((int?)command["delay"] ?? 300);
                return UI.AskCard.TestState();
            }
            case "explain-stop": UI.AskCard.Current?.Stop(); await Task.Delay(200); return UI.AskCard.TestState();
            case "explain-state": return UI.AskCard.TestState();
            case "explain-close": UI.AskCard.TestClose(); await Task.Delay(200); return UI.AskCard.TestState();
            case "selection-pin": UI.GlobalText.TestPin(); await Task.Delay(250); return new JsonObject { ["ok"] = true };
            case "selection-close": UI.GlobalText.TestDismiss(); return new JsonObject { ["ok"] = true };
            case "program-scope":
            {
                var hwnd = FindWindow(command["title"]!.ToString());
                return new JsonObject { ["ok"] = hwnd != IntPtr.Zero, ["selection"] = UI.GlobalText.TestAllowed(hwnd, "selection"), ["hover"] = UI.GlobalText.TestAllowed(hwnd, "hover") };
            }
            case "parity-data":
            {
                const string phrase = "We should take advantage of this opportunity.";
                var origin = new DesktopLearningSource("msedge", "FlowWord test fixture", "subtitle", 12.5);
                await origin.Record(phrase);
                var history = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_HISTORY_LIST" });
                bool denied = false;
                try { await AnkiExport.Request("version"); } catch (InvalidOperationException error) { denied = error.Message.Contains("先在设置中开启"); }
                await App.Settings.Set(AnkiExport.ConfigKey, new JsonObject { ["enabled"] = true });
                var shot = await Load(command["image"]!.ToString());
                var entry = new JsonObject { ["kind"] = "word", ["text"] = "advantage", ["contexts"] = new JsonArray(origin.Context(phrase)) };
                var saved = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_SAVE", ["entry"] = entry }, picture: () => AnkiExport.EncodePicture(shot.Pixels, shot.Width, shot.Height));
                if (saved["entry"] is not JsonObject word) return saved;
                var csv = await App.Engine.Send(new JsonObject { ["type"] = "DESKTOP_ANKI_CSV", ["entries"] = new JsonArray(word.DeepClone()) });
                var backup = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_EXPORT" });
                var path = Path.Combine(AppPaths.DataDir, "media");
                for (var i = 0; i < 40 && (!Directory.Exists(path) || Directory.GetFiles(path, "*.jpg").Length == 0); i++) await Task.Delay(100);
                var file = Directory.Exists(path) ? Directory.GetFiles(path, "*.jpg").FirstOrDefault() : null;
                await App.Settings.Set(AnkiExport.ConfigKey, null);
                return new JsonObject { ["ok"] = true, ["denied"] = denied, ["history"] = history["items"]?.DeepClone(), ["backup"] = backup["backup"]?.DeepClone(),
                    ["csv"] = csv["csv"]?.DeepClone(), ["jpegBytes"] = file is not null ? new FileInfo(file).Length : 0,
                    ["liveLines"] = new JsonArray(UI.LiveCaptionMode.Finalized("The first sentence is complete. The second is still changing").Select(line => (JsonNode?)JsonValue.Create(line)).ToArray()) };
            }
            case "outside-click": UI.GlobalText.TestDown(new Win32.POINT { X = (int)command["x"]!, Y = (int)command["y"]! }); await Task.Delay(400); return new JsonObject { ["ok"] = true };
            case "hover-show":
            {
                UI.GlobalText.TestHover(command["word"]!.ToString(), new Win32.RECT { Left = (int)command["x"]!, Top = (int)command["y"]!, Right = (int)command["x"]! + 80, Bottom = (int)command["y"]! + 24 });
                await Task.Delay(700); return new JsonObject { ["ok"] = true };
            }
            case "window":
            {
                var hwnd = FindWindow(command["title"]!.ToString()); if (hwnd == IntPtr.Zero) return new JsonObject { ["ok"] = false };
                if (command["resize"] is JsonObject size) { Win32.GetWindowRect(hwnd, out var before); Win32.SetWindowPos(hwnd, IntPtr.Zero, 0, 0, before.Width + (int)size["dx"]!, before.Height + (int)size["dy"]!, Win32.SWP_NOMOVE | Win32.SWP_NOZORDER | Win32.SWP_NOACTIVATE); await Task.Delay(1500); }
                Win32.GetWindowRect(hwnd, out var rect);
                return new JsonObject { ["ok"] = true, ["width"] = rect.Width, ["height"] = rect.Height, ["left"] = rect.Left, ["top"] = rect.Top, ["style"] = Win32.GetWindowLong(hwnd, -16), ["exstyle"] = Win32.GetWindowLong(hwnd, Win32.GWL_EXSTYLE), ["dpi"] = Win32.GetDpiForWindow(hwnd) };
            }
            default: return new JsonObject { ["ok"] = false, ["error"] = "未知测试命令" };
        }
    }

    // TranslationReplay 通过真实卡片提交单句或分块翻译，使用固定答复记录发起顺序、首屏和撤销请求
    private static async Task<JsonObject> TranslationReplay(string mode, bool blocks, bool cancel)
    {
        const string setting = "flowword.onlineTranslation.v1";
        const string meaning = "这是一条测试译文";
        var previous = App.Settings.Get(setting);
        await App.Settings.Set(setting, true);
        try
        {
            var calls = new List<string>();
            var translation = new TaskCompletionSource<JsonObject>(TaskCreationOptions.RunContinuationsAsynchronously);
            JsonArray? units = null;
            var translationId = "";
            var cancelId = "";
            var atContext = "";
            UI.SentenceView? view = null;
            view = new UI.SentenceView(message =>
            {
                var type = message["type"]!.ToString();
                calls.Add(type);
                switch (type)
                {
                    case "FLOWWORD_PROVIDER_PUBLIC":
                        return Task.FromResult(new JsonObject { ["ok"] = true, ["mode"] = mode });
                    case "FLOWWORD_CONTEXT":
                        atContext = view!.Translation;
                        return Task.FromResult(new JsonObject { ["ok"] = true, ["expressions"] = new JsonArray() });
                    case "FLOWWORD_TRANSLATE":
                    case "FLOWWORD_TRANSLATE_BLOCKS":
                        translationId = message["requestId"]?.ToString() ?? "";
                        units = message["units"] as JsonArray;
                        return translation.Task;
                    case "FLOWWORD_CANCEL":
                        cancelId = message["requestId"]?.ToString() ?? "";
                        return Task.FromResult(new JsonObject { ["ok"] = true, ["cancelled"] = true });
                    default:
                        throw new InvalidOperationException(type);
                }
            });
            const string sentence = "This is a fixture.";
            if (blocks)
                view.SetLayout(new OcrLayoutResult(sentence + "\nAnother line.", [
                    new OcrUnit("u1", "b1", "paragraph", sentence, null, 0, true),
                    new OcrUnit("u2", "b2", "paragraph", "Another line.", null, 0, true)
                ], "bilingual"), false);
            else view.SetText(sentence, false);
            var flight = view.Translate();
            var before = calls.ToArray();
            if (cancel) view.Cancel();
            var reply = new JsonObject { ["ok"] = true, ["translation"] = meaning };
            if (blocks && units is not null)
                reply["translations"] = new JsonObject(units.Select(unit => KeyValuePair.Create<string, JsonNode?>(unit!["id"]!.ToString(), JsonValue.Create(meaning))));
            translation.SetResult(reply);
            await flight;
            return new JsonObject
            {
                ["ok"] = true, ["before"] = new JsonArray(before.Select(type => (JsonNode?)JsonValue.Create(type)).ToArray()),
                ["calls"] = new JsonArray(calls.Select(type => (JsonNode?)JsonValue.Create(type)).ToArray()),
                ["atContext"] = atContext, ["translation"] = view.Translation,
                ["cancelledTranslation"] = translationId.Length > 0 && translationId == cancelId,
            };
        }
        finally { await App.Settings.Set(setting, previous); }
    }
}
