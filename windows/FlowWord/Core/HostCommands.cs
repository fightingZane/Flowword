using System.Diagnostics;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;

namespace FlowWord.Core;

// HostCommands 实现可信页面（学习引擎、PDF）通过 window.flowwordDesktop.invoke 调用的系统能力，
// 以及学习浏览器网页经令牌校验后发来的请求；命令与 Electron 版主进程一一对应，外部网页只能用白名单消息
internal static class HostCommands
{
    private static readonly HashSet<string> ContentAllowed = ["FLOWWORD_DICTIONARY", "FLOWWORD_LOOKUP_LOCAL", "FLOWWORD_LOOKUP", "FLOWWORD_LOOKUP_CANCEL", "FLOWWORD_TRANSLATE", "FLOWWORD_CONTEXT", "FLOWWORD_PREFETCH", "FLOWWORD_CANCEL", "FLOWWORD_PROVIDER_PUBLIC", "FLOWWORD_BOOK_SAVE", "FLOWWORD_BOOK_LIST", "FLOWWORD_BOOK_QUERY", "FLOWWORD_BOOK_STATUS", "FLOWWORD_REVIEW_DUE", "FLOWWORD_REVIEW_GRADE", "FLOWWORD_KNOWLEDGE_GET", "FLOWWORD_KNOWLEDGE_SET", "FLOWWORD_HISTORY_APPEND", "FLOWWORD_HISTORY_LIST", "FLOWWORD_HISTORY_CLEAR", "FLOWWORD_ANALYZE", "FLOWWORD_ANALYZE_CANCEL", "FLOWWORD_REPLAY_SOURCE", "FLOWWORD_CONTINUE_SOURCE"];
    private static readonly HashSet<string> PublishAllowed = ["FLOWWORD_BOOK_CHANGED", "FLOWWORD_KNOWLEDGE_CHANGED", "FLOWWORD_PROVIDER_CHANGED"];
    public static string LastRecognition = "";

    // Trusted 处理自有页面 page 的 command，value 为参数；返回值原样交还页面
    public static async Task<JsonNode?> Trusted(CoreWebView2 page, string command, JsonNode? value)
    {
        var settings = App.Settings;
        switch (command)
        {
            case "service:result": App.Engine.Resolve(value); return null;
            case "storage:get": return settings.Snapshot();
            case "storage:set":
                if (value is not JsonObject patch || patch.ToJsonString().Length > 100000) throw new InvalidOperationException("配置无效");
                await settings.Merge(patch); App.Engine.Broadcast(new JsonObject { ["storage"] = patch.DeepClone() }, settings); return null;
            case "storage:remove":
            {
                var keys = value is JsonArray list ? list.Select(item => item?.ToString() ?? "").ToList() : [value?.ToString() ?? ""];
                if (keys.Count > 20 || keys.Any(key => !System.Text.RegularExpressions.Regex.IsMatch(key, "^flowword\\.[a-zA-Z0-9._-]+$"))) throw new InvalidOperationException("删除的配置键无效");
                var removal = new JsonObject(); foreach (var key in keys) removal[key] = null;
                await settings.Merge(removal); App.Engine.Broadcast(new JsonObject { ["storage"] = removal }, settings); return null;
            }
            case "publish":
            {
                var type = value?["type"]?.ToString() ?? "";
                if (!PublishAllowed.Contains(type)) throw new InvalidOperationException("无效的数据事件");
                var message = type == "FLOWWORD_PROVIDER_CHANGED"
                    ? new JsonObject { ["type"] = type, ["mode"] = value?["mode"]?.DeepClone(), ["model"] = value?["model"]?.DeepClone(), ["prefetch"] = value?["prefetch"]?.GetValue<bool>() == true, ["prefetchExpressions"] = value?["prefetchExpressions"]?.GetValue<bool>() == true, ["configured"] = value?["configured"]?.GetValue<bool>() == true }
                    : new JsonObject { ["type"] = type };
                App.Engine.Broadcast(new JsonObject { ["message"] = message }, settings); return new JsonObject { ["ok"] = true };
            }
            case "dictionary": return App.Dictionary.Lookup(value?.ToString() ?? "");
            case "anki:request": return await AnkiExport.Request(value?["action"]?.ToString() ?? "", value?["params"]);
            case "network:authorize": return await NetworkProxy.Authorize(value, settings);
            case "network:fetch": return await App.Network.Fetch(value as JsonObject ?? throw new InvalidOperationException("请求无效"), page.GetHashCode().ToString(), settings,
                payload => App.Engine.Post(page, new JsonObject { ["channel"] = "flowword-trusted", ["kind"] = "event", ["value"] = payload }));
            case "network:cancel": App.Network.Cancel(page.GetHashCode().ToString(), value?.ToString() ?? ""); return null;
            case "explain:delta":
                if (value is not JsonObject delta || delta["requestId"]?.ToString() is not { } requestId ||
                    !System.Text.RegularExpressions.Regex.IsMatch(requestId, @"\A[a-zA-Z0-9-]{1,100}\z") ||
                    delta["text"] is not JsonValue textValue || !textValue.TryGetValue<string>(out var answerText) || answerText.Length > 12000)
                    throw new InvalidOperationException("讲解增量无效");
                App.Engine.Broadcast(new JsonObject { ["explainDelta"] = new JsonObject { ["requestId"] = requestId, ["text"] = answerText } }, settings);
                return null;
            case "appearance": return new JsonObject { ["accent"] = Theme.AccentHex(), ["dark"] = Theme.IsDark(), ["mica"] = true };
            case "titlebar": return null;
            case "open":
            {
                var mode = value is JsonObject options ? options["mode"]?.ToString() : value?.ToString();
                var review = value is JsonObject flags && flags["review"]?.GetValue<bool>() == true;
                App.Shell?.Open(review ? "review" : mode switch { "wordbook" => "wordbook", "settings" => "settings", "pdf" => "pdf", _ => "home" });
                return null;
            }
            case "close": App.Shell?.Open("home"); return null;
            case "browse":
            {
                var url = value is JsonObject source ? source["url"]?.ToString() : value?.ToString();
                App.Shell?.OpenBrowser(url ?? "", value as JsonObject);
                return new JsonObject { ["ok"] = true, ["id"] = 1, ["url"] = url };
            }
            case "sites":
            {
                var current = App.Shell?.BrowserUrl;
                return current is { Length: > 0 } && Uri.TryCreate(current, UriKind.Absolute, out var uri) ? new JsonArray(new JsonObject { ["id"] = 1, ["origin"] = NetworkProxy.Origin(uri), ["url"] = current, ["title"] = App.Shell?.BrowserTitle ?? "" }) : new JsonArray();
            }
            case "sites:focus": App.Shell?.Open("browser"); return new JsonObject { ["ok"] = true };
            case "shortcut":
            {
                var action = value is JsonObject request ? request["action"]?.ToString() ?? "capture" : "capture";
                var shortcut = value is JsonObject request2 ? request2["shortcut"]?.ToString() ?? "" : value?.ToString() ?? "";
                return new JsonObject { ["shortcut"] = await App.Hotkeys.Change(action, shortcut) };
            }
            case "capture": _ = App.Capture.Start(); return null;
            case "capture:last": return LastRecognition;
            case "capture:consume": return new JsonObject { ["text"] = LastRecognition, ["fresh"] = false };
            case "ocr":
            {
                var text = await OcrFromDataUrl(value?.ToString() ?? "");
                LastRecognition = text; return text;
            }
            case "cli:start": return await CodexBridge.Start();
            default: throw new InvalidOperationException("不支持的桌面命令");
        }
    }

    // Content 处理学习浏览器 page 中网页 url 发来的 message，只放行与 Electron 版相同的白名单
    public static async Task<JsonNode?> Content(CoreWebView2 page, JsonObject message, string url)
    {
        var settings = App.Settings;
        var type = message["type"]?.ToString() ?? "";
        switch (type)
        {
            case "DESKTOP_NOTICE": App.Shell?.Notice(message["error"]?.ToString()?[..Math.Min(250, message["error"]?.ToString()?.Length ?? 0)] ?? "操作失败", true); return null;
            case "DESKTOP_ASSET":
                if (message["path"]?.ToString() != "content-scripts/flowword.css") throw new InvalidOperationException("资源不可用");
                return await File.ReadAllTextAsync(Path.Combine(AppPaths.WebDir, "content-scripts", "flowword.css"));
            case "DESKTOP_STORAGE_GET": return settings.Pick(SettingsStore.ContentReadKeys);
            case "DESKTOP_STORAGE_SET":
            {
                if (message["value"] is not JsonObject patch || patch.Any(item => !SettingsStore.ContentWriteKeys.Contains(item.Key)) || patch.ToJsonString().Length > 10000) throw new InvalidOperationException("网页设置字段无效");
                await settings.Merge(patch); App.Engine.Broadcast(new JsonObject { ["storage"] = patch.DeepClone() }, settings); return null;
            }
            case "FLOWWORD_BOOK_OPEN": App.Shell?.Open("wordbook"); return new JsonObject { ["ok"] = true };
            case "FLOWWORD_PDF_OPEN": App.Shell?.Open("pdf"); return new JsonObject { ["ok"] = true };
            case "FLOWWORD_SHORTCUTS_OPEN": App.Shell?.Open("settings"); return new JsonObject { ["ok"] = true };
            case "FLOWWORD_SETTINGS_EMBED_CREATE": App.Shell?.Open("settings"); return new JsonObject { ["ok"] = false, ["error"] = "已在主窗口打开设置" };
            case "FLOWWORD_SETTINGS_EMBED_REVOKE": return new JsonObject { ["ok"] = true };
            case "FLOWWORD_COMMANDS_PUBLIC": return new JsonObject { ["ok"] = true, ["commands"] = new JsonArray(App.Hotkeys.Current.Select(item => (JsonNode)new JsonObject { ["name"] = item.Key == "capture" ? "flowword-image" : item.Key, ["shortcut"] = item.Value }).ToArray()) };
            case "FLOWWORD_SOURCE_READY":
            {
                var replay = App.Shell?.TakeReplay();
                if (replay is not null) App.Engine.SendToContent(page, new JsonObject { ["type"] = replay["continue"]?.GetValue<bool>() == true ? "FLOWWORD_SOURCE_CONTINUE" : "FLOWWORD_SOURCE_REPLAY", ["source"] = replay.DeepClone() });
                return new JsonObject { ["ok"] = true };
            }
        }
        if (!ContentAllowed.Contains(type)) return new JsonObject { ["ok"] = false, ["error"] = "此网页操作未授权" };
        return await App.Engine.Send(message, new JsonObject { ["id"] = "flowword-desktop", ["url"] = url, ["tab"] = new JsonObject { ["id"] = 1 } });
    }

    // OcrFromDataUrl 识别 PNG / JPEG 数据地址中的图片，用于网页端请求本机 OCR
    public static async Task<string> OcrFromDataUrl(string dataUrl)
    {
        var comma = dataUrl.IndexOf(','); if (!dataUrl.StartsWith("data:image/") || comma < 0 || dataUrl.Length > 30_000_000) throw new InvalidOperationException("截图数据无效");
        var bytes = Convert.FromBase64String(dataUrl[(comma + 1)..]);
        using var stream = new Windows.Storage.Streams.InMemoryRandomAccessStream();
        await stream.WriteAsync(System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions.AsBuffer(bytes)); stream.Seek(0);
        var decoder = await Windows.Graphics.Imaging.BitmapDecoder.CreateAsync(stream);
        using var bitmap = await decoder.GetSoftwareBitmapAsync(Windows.Graphics.Imaging.BitmapPixelFormat.Bgra8, Windows.Graphics.Imaging.BitmapAlphaMode.Premultiplied);
        var buffer = new byte[bitmap.PixelWidth * bitmap.PixelHeight * 4];
        bitmap.CopyToBuffer(System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions.AsBuffer(buffer));
        return await OcrService.Recognize(buffer, bitmap.PixelWidth, bitmap.PixelHeight) ?? "";
    }
}

// CodexBridge 在本机启动 Codex CLI 桥接：需要已安装 Node.js 与官方 Codex CLI，令牌与工作目录都在本应用数据目录
internal static class CodexBridge
{
    private static Process? process;
    private static JsonObject? connection;

    // Start 启动桥接并返回连接地址与令牌，已在运行时直接返回
    public static async Task<JsonObject> Start()
    {
        if (process is { HasExited: false } && connection is not null) return connection;
        var script = Path.Combine(AppPaths.AppDir, "bridge", "codex-bridge.mjs");
        if (!File.Exists(script)) throw new InvalidOperationException("找不到随附的 Codex 桥接脚本");
        var loader = "import(process.argv[1]).then(async (m) => { const b = await m.createBridge({ projectRoot: process.argv[2] }); await b.verify(); await new Promise((r, j) => { b.server.once('error', j); b.server.listen(m.BRIDGE_PORT, '127.0.0.1', r); }); console.log(JSON.stringify(b.local)); }).catch((e) => { console.error(e.message); process.exit(1); });";
        var start = new ProcessStartInfo("node") { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
        start.ArgumentList.Add("-e"); start.ArgumentList.Add(loader); start.ArgumentList.Add(new Uri(script).AbsoluteUri); start.ArgumentList.Add(AppPaths.DataDir);
        try { process = Process.Start(start); }
        catch { throw new InvalidOperationException("没有找到 Node.js，请先安装 Node.js 与 Codex CLI"); }
        var line = await process!.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(30));
        if (string.IsNullOrWhiteSpace(line) || JsonNode.Parse(line) is not JsonObject local) { var error = await process.StandardError.ReadToEndAsync(); throw new InvalidOperationException(string.IsNullOrWhiteSpace(error) ? "Codex 桥接启动失败" : error.Trim()); }
        await App.Settings.Merge(new JsonObject { ["authorizedOrigins"] = new JsonArray(((App.Settings.Get("authorizedOrigins") as JsonArray)?.Select(item => item?.ToString()).Append(NetworkProxy.BridgeOrigin).Distinct().Select(item => (JsonNode)JsonValue.Create(item)!) ?? [JsonValue.Create(NetworkProxy.BridgeOrigin)!]).ToArray()) });
        connection = new JsonObject { ["endpoint"] = local["endpoint"]?.DeepClone(), ["token"] = local["token"]?.DeepClone() };
        return connection;
    }

    public static void Stop() { try { if (process is { HasExited: false }) process.Kill(true); } catch { } }
}
