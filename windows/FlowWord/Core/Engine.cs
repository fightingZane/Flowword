using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Microsoft.UI.Dispatching;
using Microsoft.Web.WebView2.Core;

namespace FlowWord.Core;

// Engine 承载复用的学习引擎：后台不可见的 WebView2 页面运行原有翻译、词本、复习与查词逻辑
// 原生界面通过 Send 发出与扩展相同的 FLOWWORD_* 消息；所有 WebView2 共用一个环境，所以引擎与 PDF 页读写同一份数据
internal sealed class Engine
{
    public const string TrustedOrigin = "https://app.flowword";
    private readonly DispatcherQueue dispatcher;
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly ConcurrentDictionary<long, TaskCompletionSource<JsonObject>> pending = new();
    private readonly List<CoreWebView2> trusted = new();
    private readonly List<CoreWebView2> content = new();
    private CoreWebView2Controller? controller;
    private CoreWebView2? core;
    private long sequence;
    private string? trustedScript, contentScript;
    public CoreWebView2Environment? Environment { get; private set; }
    public string ContentToken { get; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
    public Task Ready => ready.Task;
    // Event 广播给原生界面：引擎发布的消息（词本变化、模型变化等）与配置变化
    public event Action<JsonObject>? Event;

    public Engine(DispatcherQueue dispatcher) { this.dispatcher = dispatcher; }

    // EnsureEnvironment 创建所有页面共用的 WebView2 环境：数据放在本应用目录，关闭后台节流保证翻译排队不被拖慢
    public async Task<CoreWebView2Environment> EnsureEnvironment()
    {
        if (Environment is not null) return Environment;
        var options = new CoreWebView2EnvironmentOptions { AdditionalBrowserArguments = "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows", Language = "zh-CN" };
        Environment = await CoreWebView2Environment.CreateWithOptionsAsync("", AppPaths.WebViewData, options);
        return Environment;
    }

    // Start 在宿主窗口 hwnd 上创建后台引擎页面并等待它就绪
    public async Task Start(IntPtr hwnd)
    {
        try
        {
            var env = await EnsureEnvironment(); App.Trace("webview2 environment");
            controller = await env.CreateCoreWebView2ControllerAsync(CoreWebView2ControllerWindowReference.CreateFromWindowHandle((ulong)hwnd));
            controller.Bounds = new Windows.Foundation.Rect(0, 0, 1, 1);
            controller.IsVisible = true;
            core = controller.CoreWebView2; App.Trace("engine controller");
            await ConfigureTrusted(core);
            var loaded = new TaskCompletionSource();
            core.NavigationCompleted += (_, args) => { App.Trace("engine navigation " + args.IsSuccess + " " + args.WebErrorStatus); if (args.IsSuccess) loaded.TrySetResult(); else loaded.TrySetException(new InvalidOperationException("学习引擎加载失败：" + args.WebErrorStatus)); };
            core.Navigate(TrustedOrigin + "/index.html?mode=service");
            await loaded.Task;
            ready.TrySetResult();
        }
        catch (Exception error) { ready.TrySetException(error); throw; }
    }

    // ConfigureTrusted 让 page 成为自有可信页面：映射随包网页目录、注入 window.flowwordDesktop 桥接
    public async Task ConfigureTrusted(CoreWebView2 page)
    {
        trustedScript ??= await File.ReadAllTextAsync(Path.Combine(AppPaths.WebDir, "native", "trusted-bridge.js"));
        page.SetVirtualHostNameToFolderMapping("app.flowword", AppPaths.WebDir, CoreWebView2HostResourceAccessKind.DenyCors);
        page.Settings.IsStatusBarEnabled = false;
        page.Settings.AreDevToolsEnabled = System.Diagnostics.Debugger.IsAttached;
        await page.AddScriptToExecuteOnDocumentCreatedAsync(trustedScript);
        page.WebMessageReceived += (sender, args) => { _ = OnTrusted(page, args); };
        trusted.Add(page);
    }

    // ConfigureContent 让学习浏览器的 page 注入原有视频与划词组件，onRequest 处理网页发来的已校验请求
    public async Task ConfigureContent(CoreWebView2 page, Func<CoreWebView2, JsonObject, string, Task<JsonNode?>> onRequest)
    {
        contentScript ??= "(function(){if(window.top!==window||!/^https?:$/.test(location.protocol))return;" + (await File.ReadAllTextAsync(Path.Combine(AppPaths.WebDir, "native", "content.js"))).Replace("__FLOWWORD_CONTENT_TOKEN__", ContentToken) + "})();";
        page.Settings.IsStatusBarEnabled = true;
        page.Settings.AreDevToolsEnabled = System.Diagnostics.Debugger.IsAttached;
        await page.AddScriptToExecuteOnDocumentCreatedAsync(contentScript);
        page.WebMessageReceived += async (_, args) =>
        {
            if (JsonNode.Parse(args.WebMessageAsJson) is not JsonObject data || data["channel"]?.ToString() != "flowword-content") return;
            if (data["token"]?.ToString() != ContentToken || !Uri.TryCreate(args.Source, UriKind.Absolute, out var source) || (source.Scheme != "https" && source.Scheme != "http")) return;
            JsonNode? result;
            try { result = data["message"] is JsonObject message ? await onRequest(page, message, args.Source) : new JsonObject { ["ok"] = false, ["error"] = "请求格式无效" }; }
            catch (Exception error) { result = new JsonObject { ["ok"] = false, ["error"] = error.Message }; }
            Post(page, new JsonObject { ["channel"] = "flowword-content", ["kind"] = "result", ["id"] = data["id"]?.DeepClone(), ["result"] = result?.DeepClone() });
        };
        content.Add(page);
    }

    // Forget 页面关闭后移出广播列表
    public void Forget(CoreWebView2 page) { trusted.Remove(page); content.Remove(page); }

    private async Task OnTrusted(CoreWebView2 page, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (!args.Source.StartsWith(TrustedOrigin + "/", StringComparison.Ordinal)) return;
        if (JsonNode.Parse(args.WebMessageAsJson) is not JsonObject data || data["channel"]?.ToString() != "flowword-trusted") return;
        var reply = new JsonObject { ["channel"] = "flowword-trusted", ["kind"] = "result", ["id"] = data["id"]?.DeepClone() };
        try { reply["value"] = (await HostCommands.Trusted(page, data["command"]?.ToString() ?? "", data["value"]))?.DeepClone(); reply["ok"] = true; }
        catch (Exception error) { reply["ok"] = false; reply["error"] = error.Message; }
        Post(page, reply);
    }

    // Resolve 引擎回传 id 对应请求的结果
    public void Resolve(JsonNode? value)
    {
        if (value is not JsonObject data || !long.TryParse(data["id"]?.ToString(), out var id) || !pending.TryRemove(id, out var source)) return;
        source.TrySetResult(data["result"]?.DeepClone() as JsonObject ?? new JsonObject { ["ok"] = false, ["error"] = "引擎返回为空" });
    }

    // Send 把 message 交给学习引擎处理，sender 默认是原生界面（拥有完整词本权限），超时返回失败
    public async Task<JsonObject> Send(JsonObject message, JsonObject? sender = null, int timeoutSeconds = 95, Func<Task<byte[]?>>? picture = null)
    {
        var type = message["type"]?.ToString();
        if (sender is null && type is "FLOWWORD_CONTINUE_SOURCE" or "FLOWWORD_REPLAY_SOURCE" &&
            message["source"] is JsonObject original && original["source"]?["kind"]?.ToString() == "desktop")
        {
            var result = await DesktopLearningSource.Open(original);
            if (result["ok"]?.GetValue<bool>() != true) App.Host.Balloon("继续桌面学习", result["error"]?.ToString() ?? "无法打开来源");
            return result;
        }
        await ready.Task;
        var id = Interlocked.Increment(ref sequence);
        var source = new TaskCompletionSource<JsonObject>(TaskCreationOptions.RunContinuationsAsynchronously);
        pending[id] = source;
        Post(core!, new JsonObject { ["channel"] = "flowword-trusted", ["kind"] = "event", ["value"] = new JsonObject { ["rpc"] = new JsonObject { ["id"] = id, ["message"] = message.DeepClone(), ["sender"] = sender?.DeepClone() ?? new JsonObject { ["id"] = "flowword-desktop", ["url"] = TrustedOrigin + "/" } } } });
        using var timer = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSeconds));
        using var registration = timer.Token.Register(() => { if (pending.TryRemove(id, out var late)) late.TrySetResult(new JsonObject { ["ok"] = false, ["error"] = "操作超时，请重试" }); });
        var reply = await source.Task;
        if (type == "FLOWWORD_BOOK_SAVE" && message["replaceId"] is null && reply["ok"]?.GetValue<bool>() == true && reply["entry"] is JsonObject saved)
            _ = AnkiExport.AfterSave(saved, picture);
        return reply;
    }

    // Broadcast 把 value 事件发给全部可信页面与原生界面，外部学习网页只收到公开消息与白名单配置
    public void Broadcast(JsonObject value, SettingsStore settings)
    {
        RunOnUi(() =>
        {
            foreach (var page in trusted.ToArray()) Post(page, new JsonObject { ["channel"] = "flowword-trusted", ["kind"] = "event", ["value"] = value.DeepClone() });
            var pageEvent = new JsonObject();
            if (value["message"] is JsonObject message) pageEvent["message"] = message.DeepClone();
            if (value["storage"] is JsonObject storage)
            {
                var filtered = new JsonObject();
                foreach (var (key, item) in storage) if (SettingsStore.ContentReadKeys.Contains(key)) filtered[key] = item?.DeepClone();
                if (filtered.Count > 0) pageEvent["storage"] = filtered;
            }
            if (pageEvent.Count > 0) foreach (var page in content.ToArray()) Post(page, new JsonObject { ["channel"] = "flowword-content", ["kind"] = "event", ["value"] = pageEvent.DeepClone() });
            Event?.Invoke(value);
        });
    }

    // SendToContent 只给学习网页 page 发送 message，例如全局快捷键的暂停与重听
    public void SendToContent(CoreWebView2 page, JsonObject message) => RunOnUi(() => Post(page, new JsonObject { ["channel"] = "flowword-content", ["kind"] = "event", ["value"] = new JsonObject { ["message"] = message } }));

    internal void Post(CoreWebView2 page, JsonObject value) => RunOnUi(() => { try { page.PostWebMessageAsJson(value.ToJsonString()); } catch { } });

    private void RunOnUi(Action action) { if (dispatcher.HasThreadAccess) action(); else dispatcher.TryEnqueue(() => action()); }
}
