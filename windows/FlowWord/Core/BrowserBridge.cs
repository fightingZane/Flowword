using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading.Channels;
using Microsoft.UI.Dispatching;
using Microsoft.Win32;

namespace FlowWord.Core;

// BrowserBridge 实现桌面版与 Edge / Chrome FlowWord 扩展的原生消息连接：
// 1. 浏览器按 HKCU 注册表启动本程序（带 chrome-extension://... 或 --bridge）时，RunHost 在 stdin/stdout 与本机命名管道间转发消息，不弹出窗口；
//    桌面版没开时中转程序留着等，桌面版一启动就接上，退出后继续等，不用手动重连
// 2. 桌面主进程启动命名管道服务端（仅限当前 Windows 用户访问，不开任何网络端口），接收多个浏览器扩展连接并收发暂停/捕获/重读本句命令
// 3. 默认开启：桌面版启动时在本机浏览器资料里找出已安装的 FloWord 扩展 ID，自动写入原生消息登记（只读本机文件，不外传）
internal static class BrowserBridge
{
    public const string HostName = "com.flowword.desktop";
    private const int MaxFrameBytes = 1024 * 1024;
    // 各浏览器读取原生消息登记的位置：Edge 与 Chrome 总是登记，Brave / Chromium 只在本机装了时登记
    private static readonly (string Key, string? DataRoot)[] RegistryTargets =
    [
        (@"Software\Microsoft\Edge\NativeMessagingHosts\" + HostName, null),
        (@"Software\Google\Chrome\NativeMessagingHosts\" + HostName, null),
        (@"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\" + HostName, @"BraveSoftware\Brave-Browser\User Data"),
        (@"Software\Chromium\NativeMessagingHosts\" + HostName, @"Chromium\User Data"),
    ];
    private static IEnumerable<string> RegistryKeys => RegistryTargets.Select(target => target.Key);
    // 查找已安装扩展的浏览器资料目录（%LOCALAPPDATA% 下）
    private static readonly string[] BrowserDataRoots =
    [
        @"Microsoft\Edge\User Data", @"Microsoft\Edge Beta\User Data", @"Microsoft\Edge Dev\User Data",
        @"Google\Chrome\User Data", @"Google\Chrome Beta\User Data",
        @"BraveSoftware\Brave-Browser\User Data", @"Chromium\User Data", @"Vivaldi\User Data",
    ];
    private static string LocalAppData => Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    private static readonly HashSet<string> BrowserProcesses = new(StringComparer.OrdinalIgnoreCase)
    {
        "msedge", "chrome", "brave", "chromium", "vivaldi", "opera", "arc", "firefox",
    };

    public sealed record PanelState(int ClientId, string Phase, bool Paused, int? TabId, string Title, string Url);
    public sealed record SiteGrant(int ClientId, int TabId, string Origin);

    public sealed record CommandResult(
        bool Connected,
        bool Handled,
        string Reason,
        bool AlreadyPaused = false,
        bool Paused = false,
        string Phase = "",
        string Text = "",
        double? Start = null,
        double? End = null,
        string Title = "",
        string Error = "",
        int ClientId = 0,
        int? TabId = null,
        string Url = "",
        string VideoKey = "",
        bool Resumed = false);

    public sealed record VideoProbe(bool? HasVideo, bool? Paused);

    private sealed class ClientSession
    {
        public int Id { get; init; }
        public required NamedPipeServerStream Pipe { get; init; }
        public SemaphoreSlim WriteLock { get; } = new(1, 1);
        public ConcurrentDictionary<long, TaskCompletionSource<JsonObject>> Pending { get; } = new();
        public string Browser { get; set; } = "browser";
        public string ExtensionId { get; set; } = "";
        public string Version { get; set; } = "";
    }

    private static readonly ConcurrentDictionary<int, ClientSession> clients = new();
    private static CancellationTokenSource? serverCts;
    private static DispatcherQueue? ui;
    private static int nextClientId;
    private static long nextRequestId;

    public static event Action? StatusChanged;
    public static event Action<PanelState>? PanelStateChanged;

    public static bool IsBrowserProcess(string? process) => !string.IsNullOrWhiteSpace(process) && BrowserProcesses.Contains(process.Trim());
    public static bool HasConnectedClient => !clients.IsEmpty;
    public static int ConnectedCount => clients.Count;

    public static string ConnectedSummary
    {
        get
        {
            if (clients.IsEmpty) return "";
            var labels = clients.Values.Select(c => c.Browser switch { "msedge" => "Edge", "chrome" => "Chrome", _ => "浏览器" }).Distinct();
            return string.Join(" / ", labels);
        }
    }

    public static string PipeName()
    {
        var custom = Environment.GetEnvironmentVariable("FLOWWORD_NATIVE_DATA");
        if (string.IsNullOrEmpty(custom)) return "FlowWord.BrowserBridge";
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Path.GetFullPath(custom).ToLowerInvariant())))[..12];
        return "FlowWord.BrowserBridge." + hash;
    }

    public static string ManifestPath(string? dir = null) => Path.Combine(dir ?? AppPaths.DataDir, HostName + ".json");

    // IsBridgeInvocation 判断当前进程是否由浏览器原生消息主机或 --bridge 触发
    public static bool IsBridgeInvocation(string[] args) =>
        args.Any(arg => string.Equals(arg, "--bridge", StringComparison.OrdinalIgnoreCase)
            || arg.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase));

    // RunHost 作为原生消息中转运行：浏览器连着就一直运行，在 stdin/stdout 与桌面主进程命名管道之间转发
    public static int RunHost()
    {
        try { RunHostAsync().GetAwaiter().GetResult(); } catch { }
        return 0;
    }

    // RunHostAsync 桌面版没开时每 1.5 秒试连一次命名管道，期间浏览器发来的消息先排队；
    // 连上后补发最近的 hello 和排队消息，桌面版退出后回到等待；浏览器断开（标准输入结束）才退出。
    // 连接变化用 desktop-state 告诉扩展，扩展设置页据此显示「已连接桌面版」
    private static async Task RunHostAsync()
    {
        using var input = Console.OpenStandardInput();
        using var output = Console.OpenStandardOutput();
        var outputLock = new SemaphoreSlim(1, 1);
        var queue = Channel.CreateUnbounded<byte[]>(new UnboundedChannelOptions { SingleReader = true, SingleWriter = true });
        var browserClosed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _ = Task.Run(async () =>
        {
            try { while (await ReadFrameAsync(input, CancellationToken.None) is { } frame) await queue.Writer.WriteAsync(frame); }
            catch { }
            finally { queue.Writer.TryComplete(); browserClosed.TrySetResult(); }
        });
        byte[]? hello = null;
        bool? reported = null;
        async Task Report(bool connected)
        {
            if (reported == connected) return;
            reported = connected;
            var body = Encoding.UTF8.GetBytes(new JsonObject { ["type"] = "desktop-state", ["connected"] = connected }.ToJsonString());
            await WriteFrameAsync(output, body, outputLock, CancellationToken.None);
        }
        while (!browserClosed.Task.IsCompleted)
        {
            using var pipe = new NamedPipeClientStream(".", PipeName(), PipeDirection.InOut, PipeOptions.Asynchronous);
            try { pipe.Connect(0); }
            catch (Exception error) when (error is TimeoutException or IOException or UnauthorizedAccessException)
            {
                await Report(false);
                await Task.WhenAny(Task.Delay(1500), browserClosed.Task);
                continue;
            }
            using var cts = new CancellationTokenSource();
            if (hello is not null) await WriteFrameAsync(pipe, hello, null, cts.Token);
            await Report(true);
            var toDesktop = Task.Run(async () =>
            {
                await foreach (var frame in queue.Reader.ReadAllAsync(cts.Token))
                {
                    if (IsHello(frame)) hello = frame;
                    await WriteFrameAsync(pipe, frame, null, cts.Token);
                }
            });
            var toBrowser = Task.Run(async () =>
            {
                while (await ReadFrameAsync(pipe, cts.Token) is { } frame) await WriteFrameAsync(output, frame, outputLock, cts.Token);
            });
            await Task.WhenAny(toDesktop, toBrowser);
            cts.Cancel();
            try { await Task.WhenAll(toDesktop, toBrowser); } catch { }
        }
    }

    private static bool IsHello(byte[] frame)
    {
        try { return JsonNode.Parse(frame)?["type"]?.ToString() == "hello"; } catch { return false; }
    }

    private static async Task<byte[]?> ReadFrameAsync(Stream source, CancellationToken token)
    {
        var header = new byte[4];
        if (!await ReadExactAsync(source, header, token)) return null;
        var length = BinaryPrimitives.ReadUInt32LittleEndian(header);
        if (length == 0 || length > MaxFrameBytes) return null;
        var body = new byte[length];
        return await ReadExactAsync(source, body, token) ? body : null;
    }

    private static async Task WriteFrameAsync(Stream destination, byte[] body, SemaphoreSlim? gate, CancellationToken token)
    {
        var header = new byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(header, (uint)body.Length);
        if (gate is not null) await gate.WaitAsync(token);
        try
        {
            await destination.WriteAsync(header, token);
            await destination.WriteAsync(body, token);
            await destination.FlushAsync(token);
        }
        finally { gate?.Release(); }
    }

    private static async Task<bool> ReadExactAsync(Stream stream, byte[] buffer, CancellationToken token)
    {
        var offset = 0;
        while (offset < buffer.Length)
        {
            var read = await stream.ReadAsync(buffer.AsMemory(offset, buffer.Length - offset), token);
            if (read <= 0) return false;
            offset += read;
        }
        return true;
    }

    // Enabled 默认开启，只有用户在设置里关掉才是 false
    public static bool Enabled => (App.Settings.Get("native.subtitle") as JsonObject)?["browserBridge"]?.GetValue<bool>() != false;

    public static IReadOnlyList<string> ParseExtensionIds(string? raw)
    {
        var list = new List<string>();
        if (!string.IsNullOrWhiteSpace(raw))
        {
            foreach (var token in Regex.Split(raw, @"[\s,;]+"))
            {
                var id = token.Trim().ToLowerInvariant();
                if (Regex.IsMatch(id, "^[a-p]{32}$") && !list.Contains(id)) list.Add(id);
            }
        }
        return list;
    }

    public static string SavedExtraIds => (App.Settings.Get("native.subtitle") as JsonObject)?["extensionIds"]?.ToString() ?? "";

    // IsRegistered 检查当前用户注册表是否已登记原生消息主机清单
    public static bool IsRegistered
    {
        get
        {
            try
            {
                foreach (var keyPath in RegistryKeys)
                {
                    using var key = Registry.CurrentUser.OpenSubKey(keyPath);
                    if (key?.GetValue("") is string path && File.Exists(path)) return true;
                }
            }
            catch { }
            return false;
        }
    }

    public static string BridgeRoot => Path.Combine(LocalAppData, "FlowWord", "Bridge");

    // PrepareBridgeExe 把中转进程所需的顶层运行时文件复制到版本化目录（%LOCALAPPDATA%\FlowWord\Bridge\<版本>-<哈希>\），
    // 避免 Chrome 常驻中转进程锁住安装/发布目录里的 FlowWord.exe；只保留最近 2 个未占用版本
    public static string PrepareBridgeExe(string? bridgeRoot = null)
    {
        var currentExe = Environment.ProcessPath ?? Path.Combine(AppPaths.AppDir, "FlowWord.exe");
        var sourceDir = Path.GetDirectoryName(currentExe) ?? AppPaths.AppDir;
        var dllPath = Path.Combine(sourceDir, "FlowWord.dll");
        var version = typeof(App).Assembly.GetName().Version?.ToString(3) ?? "0.10.2";
        var stamp = File.Exists(dllPath) ? Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(dllPath)))[..8].ToLowerInvariant() : "bin";
        var root = bridgeRoot ?? BridgeRoot;
        var targetDir = Path.Combine(root, $"{version}-{stamp}");
        var targetExe = Path.Combine(targetDir, "FlowWord.exe");
        Directory.CreateDirectory(targetDir);
        foreach (var file in Directory.EnumerateFiles(sourceDir))
        {
            var ext = Path.GetExtension(file);
            if (!ext.Equals(".exe", StringComparison.OrdinalIgnoreCase) && !ext.Equals(".dll", StringComparison.OrdinalIgnoreCase) && !ext.Equals(".json", StringComparison.OrdinalIgnoreCase)) continue;
            var dest = Path.Combine(targetDir, Path.GetFileName(file));
            var srcInfo = new FileInfo(file);
            if (File.Exists(dest))
            {
                var dstInfo = new FileInfo(dest);
                if (dstInfo.Length == srcInfo.Length && dstInfo.LastWriteTimeUtc == srcInfo.LastWriteTimeUtc) continue;
            }
            try { File.Copy(file, dest, overwrite: true); }
            catch (IOException) { /* 目标副本正被旧中转进程占用时保持现状 */ }
        }
        try
        {
            foreach (var old in Directory.GetDirectories(root).OrderByDescending(Directory.GetLastWriteTimeUtc).Skip(2))
            {
                if (string.Equals(Path.GetFullPath(old), Path.GetFullPath(targetDir), StringComparison.OrdinalIgnoreCase)) continue;
                try { Directory.Delete(old, recursive: true); } catch { /* 仍在运行的旧版本留待下次清理 */ }
            }
        }
        catch { }
        return File.Exists(targetExe) ? targetExe : currentExe;
    }

    // RegisterHost 写入清单文件并登记到 HKCU，只允许列出的 FloWord 扩展 ID 连接；一个 ID 都没有时不写注册表
    public static string RegisterHost(IEnumerable<string> extensionIds, string? manifestDir = null, bool writeRegistry = true)
    {
        var dir = manifestDir ?? AppPaths.DataDir;
        Directory.CreateDirectory(dir);
        string exe;
        if (writeRegistry && !TestHooks.Enabled)
        {
            try { exe = PrepareBridgeExe(); }
            catch { exe = Environment.ProcessPath ?? Path.Combine(AppPaths.AppDir, "FlowWord.exe"); }
        }
        else exe = Environment.ProcessPath ?? Path.Combine(AppPaths.AppDir, "FlowWord.exe");
        var origins = new JsonArray();
        var ids = new List<string>();
        foreach (var raw in extensionIds)
            {
                var id = (raw ?? "").Trim().ToLowerInvariant();
                if (Regex.IsMatch(id, "^[a-p]{32}$") && !ids.Contains(id)) ids.Add(id);
            }
        foreach (var id in ids) origins.Add($"chrome-extension://{id}/");
        var manifest = new JsonObject
        {
            ["name"] = HostName,
            ["description"] = "FloWord 桌面版与浏览器扩展的本机字幕连接",
            ["path"] = exe,
            ["type"] = "stdio",
            ["allowed_origins"] = origins,
        };
        var path = ManifestPath(dir);
        File.WriteAllText(path, manifest.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), new UTF8Encoding(false));
        if (writeRegistry && ids.Count > 0)
        {
            foreach (var (keyPath, dataRoot) in RegistryTargets)
            {
                if (dataRoot is not null && !Directory.Exists(Path.Combine(LocalAppData, dataRoot))) continue;
                using var key = Registry.CurrentUser.CreateSubKey(keyPath);
                key?.SetValue("", path, RegistryValueKind.String);
            }
        }
        return path;
    }

    // DiscoveredIds 最近一次在本机浏览器里找到的 FloWord 扩展 ID
    public static IReadOnlyList<string> DiscoveredIds { get; private set; } = [];
    private static string registeredSignature = "";

    // DiscoverExtensionIds 读本机各浏览器资料里的扩展登记（Secure Preferences / Preferences），
    // 只认目录里有 FloWord 内容脚本且清单名以 FloWord / FlowWord 开头的扩展；只读本机文件，不外传
    public static IReadOnlyList<string> DiscoverExtensionIds(IEnumerable<string>? userDataRoots = null)
        => DiscoverInstallations(userDataRoots).Select(item => item.Id).Distinct().ToArray();

    // DiscoverInstallations 记录真实安装路径及解压标记，避免重写商店或其他目录的扩展
    private static IEnumerable<(string Id, string Directory, bool Unpacked)> DiscoverInstallations(IEnumerable<string>? userDataRoots = null)
    {
        foreach (var root in userDataRoots ?? BrowserDataRoots.Select(relative => Path.Combine(LocalAppData, relative)))
        {
            if (!Directory.Exists(root)) continue;
            string[] profiles;
            try { profiles = Directory.GetDirectories(root); } catch { continue; }
            foreach (var profile in profiles)
                foreach (var file in new[] { "Secure Preferences", "Preferences" })
                    foreach (var (id, path, unpacked) in ExtensionEntries(Path.Combine(profile, file)))
                        if (IsFlowWordExtension(profile, path)) yield return (id, Path.GetFullPath(Path.IsPathRooted(path) ? path : Path.Combine(profile, "Extensions", path)), unpacked);
        }
    }

    private static List<(string Id, string Path, bool Unpacked)> ExtensionEntries(string file)
    {
        var list = new List<(string, string, bool)>();
        try
        {
            if (!File.Exists(file)) return list;
            using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var document = JsonDocument.Parse(stream);
            if (!document.RootElement.TryGetProperty("extensions", out var extensions) || extensions.ValueKind != JsonValueKind.Object
                || !extensions.TryGetProperty("settings", out var settings) || settings.ValueKind != JsonValueKind.Object) return list;
            foreach (var entry in settings.EnumerateObject())
                if (Regex.IsMatch(entry.Name, "^[a-p]{32}$") && entry.Value.ValueKind == JsonValueKind.Object
                    && entry.Value.TryGetProperty("path", out var path) && path.ValueKind == JsonValueKind.String && path.GetString() is { Length: > 0 } value)
                    list.Add((entry.Name, value, entry.Value.TryGetProperty("location", out var location) && location.ValueKind == JsonValueKind.Number && location.GetInt32() == 4));
        }
        catch { }
        return list;
    }

    private static bool IsFlowWordExtension(string profile, string path)
    {
        try
        {
            var dir = Path.IsPathRooted(path) ? path : Path.Combine(profile, "Extensions", path);
            var manifest = Path.Combine(dir, "manifest.json");
            if (!File.Exists(manifest) || !File.Exists(Path.Combine(dir, "content-scripts", "flowword.js"))) return false;
            using var document = JsonDocument.Parse(File.ReadAllText(manifest));
            var name = document.RootElement.TryGetProperty("name", out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() ?? "" : "";
            return name.StartsWith("FloWord", StringComparison.OrdinalIgnoreCase) || name.StartsWith("FlowWord", StringComparison.OrdinalIgnoreCase);
        }
        catch { return false; }
    }

    // RefreshRegistration 按本机找到的扩展 ID（加上设置里手填的）更新登记；ID 和程序路径都没变时不重写
    public static void RefreshRegistration()
    {
        if (!Enabled || TestHooks.Enabled) return;
        try
        {
            DiscoveredIds = DiscoverExtensionIds();
            var ids = DiscoveredIds.Concat(ParseExtensionIds(SavedExtraIds)).Distinct().ToList();
            var signature = string.Join(",", ids) + "|" + Environment.ProcessPath;
            if (ids.Count == 0 || signature == registeredSignature && IsRegistered) { NotifyStatus(); return; }
            RegisterHost(ids);
            registeredSignature = signature;
            NotifyStatus();
        }
        catch (Exception error) { App.Log(error); }
    }

    // WatchExtensionsAsync 没有浏览器连上时每分钟重新找一次扩展，装好扩展或换了加载路径后自动补登记
    private static async Task WatchExtensionsAsync(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            if (clients.IsEmpty || !IsRegistered) RefreshRegistration();
            try { await Task.Delay(TimeSpan.FromMinutes(1), token); } catch { break; }
        }
    }

    public static void UnregisterHost()
    {
        foreach (var keyPath in RegistryKeys)
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(keyPath, false); } catch { }
        }
        try { var path = ManifestPath(); if (File.Exists(path)) File.Delete(path); } catch { }
    }

    // Start 启动本机命名管道服务端，并在后台自动找到本机 FloWord 扩展、登记原生消息（隔离测试不碰注册表）
    public static void Start(DispatcherQueue dispatcher)
    {
        if (serverCts is not null) return;
        ui = dispatcher;
        serverCts = new CancellationTokenSource();
        var token = serverCts.Token;
        _ = Task.Run(() => AcceptLoopAsync(token));
        if (!TestHooks.Enabled) _ = Task.Run(() => WatchExtensionsAsync(token));
    }

    public static void Stop()
    {
        var cts = serverCts; serverCts = null;
        cts?.Cancel();
        foreach (var session in clients.Values)
        {
            try { session.Pipe.Dispose(); } catch { }
        }
        clients.Clear();
    }

    private static NamedPipeServerStream CreateServerPipe()
    {
        var security = new PipeSecurity();
        var user = WindowsIdentity.GetCurrent().User;
        if (user is not null)
            security.AddAccessRule(new PipeAccessRule(user, PipeAccessRights.ReadWrite | PipeAccessRights.CreateNewInstance, AccessControlType.Allow));
        return NamedPipeServerStreamAcl.Create(
            PipeName(),
            PipeDirection.InOut,
            NamedPipeServerStream.MaxAllowedServerInstances,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous,
            65536,
            65536,
            security);
    }

    private static async Task AcceptLoopAsync(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            NamedPipeServerStream? pipe = null;
            try
            {
                pipe = CreateServerPipe();
                await pipe.WaitForConnectionAsync(token);
                var session = new ClientSession { Id = Interlocked.Increment(ref nextClientId), Pipe = pipe };
                pipe = null;
                clients[session.Id] = session;
                NotifyStatus();
                _ = Task.Run(() => ReadClientAsync(session, token));
            }
            catch (OperationCanceledException) { pipe?.Dispose(); break; }
            catch (Exception error)
            {
                pipe?.Dispose();
                App.Log(error);
                try { await Task.Delay(300, token); } catch { break; }
            }
        }
    }

    private static async Task ReadClientAsync(ClientSession session, CancellationToken token)
    {
        var header = new byte[4];
        try
        {
            while (!token.IsCancellationRequested && session.Pipe.IsConnected)
            {
                if (!await ReadExactAsync(session.Pipe, header, token)) break;
                var length = BinaryPrimitives.ReadUInt32LittleEndian(header);
                if (length == 0 || length > MaxFrameBytes) break;
                var body = new byte[length];
                if (!await ReadExactAsync(session.Pipe, body, token)) break;
                if (JsonNode.Parse(Encoding.UTF8.GetString(body)) is not JsonObject message) continue;
                HandleClientMessage(session, message);
            }
        }
        catch (OperationCanceledException) { }
        catch { }
        finally
        {
            clients.TryRemove(session.Id, out _);
            foreach (var (_, waiter) in session.Pending)
                waiter.TrySetResult(new JsonObject { ["ok"] = false, ["error"] = "扩展连接已断开" });
            session.Pending.Clear();
            try { session.Pipe.Dispose(); } catch { }
            NotifyStatus();
        }
    }

    private static void HandleClientMessage(ClientSession session, JsonObject message)
    {
        var type = message["type"]?.ToString() ?? "";
        if (type == "hello")
        {
            session.Browser = message["browser"]?.ToString() ?? "browser";
            session.ExtensionId = message["extensionId"]?.ToString() ?? "";
            session.Version = message["version"]?.ToString() ?? "";
            NotifyStatus();
            if (!TestHooks.Enabled && ExtensionSync.Available && session.Browser == "chrome")
                _ = OfferExtensionUpdate(session);
            return;
        }
        if (type == "reply" && long.TryParse(message["id"]?.ToString(), out var id) && session.Pending.TryRemove(id, out var waiter))
        {
            waiter.TrySetResult(message);
            return;
        }
        if (type == "site-authorized" && message["tabId"] is JsonValue tab && tab.TryGetValue<int>(out var tabId))
        {
            var grant = new SiteGrant(session.Id, tabId, message["origin"]?.ToString() ?? "");
            Post(() => SiteAuthorized?.Invoke(grant));
            return;
        }
        if (type == "panel-state")
        {
            var state = new PanelState(
                session.Id,
                message["phase"]?.ToString() ?? "IDLE",
                message["paused"]?.GetValue<bool>() == true,
                message["tabId"] is JsonValue tv && tv.TryGetValue<int>(out var tid) ? tid : null,
                message["title"]?.ToString() ?? "",
                message["url"]?.ToString() ?? "");
            Post(() => PanelStateChanged?.Invoke(state));
        }
    }

    public static event Action<SiteGrant>? SiteAuthorized;

    // RequestSiteGrantAsync 让匹配的浏览器打开权限对话框，实际授权留给用户点击
    public static async Task<bool> RequestSiteGrantAsync(int clientId, int tabId, string url)
    {
        if (!clients.TryGetValue(clientId, out var client)) return false;
        var reply = await SendAsync(client, new JsonObject { ["type"] = "authorize-site", ["tabId"] = tabId, ["url"] = url }, 5000);
        return reply?["ok"]?.GetValue<bool>() == true;
    }

    // OfferExtensionUpdate 核对连接方加载位置，更新完成后等扩展空闲再重载
    private static async Task OfferExtensionUpdate(ClientSession client)
    {
        try
        {
            if (!Version.TryParse(client.Version, out var running) || !await Task.Run(() => DiscoverInstallations().Any(item =>
                item.Id == client.ExtensionId && item.Unpacked && string.Equals(Path.TrimEndingDirectorySeparator(item.Directory), ExtensionSync.ManagedPath, StringComparison.OrdinalIgnoreCase)))) return;
            var version = await Task.Run(ExtensionSync.Prepare);
            if (!Version.TryParse(version, out var installed) || installed <= running) return;
            for (var attempt = 0; attempt < 30 && clients.ContainsKey(client.Id); attempt++)
            {
                var reply = await SendAsync(client, new JsonObject { ["type"] = "reload-extension", ["version"] = version }, 5000);
                if (reply?["reason"]?.ToString() != "busy") return;
                await Task.Delay(TimeSpan.FromSeconds(10));
            }
        }
        catch (Exception error) { App.Log(error); }
    }

    private static async Task<JsonObject?> SendAsync(ClientSession session, JsonObject message, int timeoutMs)
    {
        var id = Interlocked.Increment(ref nextRequestId);
        message["id"] = id;
        var waiter = new TaskCompletionSource<JsonObject>(TaskCreationOptions.RunContinuationsAsynchronously);
        session.Pending[id] = waiter;
        try
        {
            var payload = Encoding.UTF8.GetBytes(message.ToJsonString());
            if (payload.Length > MaxFrameBytes) { session.Pending.TryRemove(id, out _); return null; }
            var header = new byte[4];
            BinaryPrimitives.WriteUInt32LittleEndian(header, (uint)payload.Length);
            await session.WriteLock.WaitAsync();
            try
            {
                await session.Pipe.WriteAsync(header);
                await session.Pipe.WriteAsync(payload);
                await session.Pipe.FlushAsync();
            }
            finally { session.WriteLock.Release(); }

            var completed = await Task.WhenAny(waiter.Task, Task.Delay(timeoutMs));
            if (completed == waiter.Task) return await waiter.Task;
            session.Pending.TryRemove(id, out _);
            return null;
        }
        catch
        {
            session.Pending.TryRemove(id, out _);
            return null;
        }
    }

    // TryCommandAsync 向匹配目标浏览器的扩展转发命令（toggle-playback / repeat-sentence）
    public static async Task<CommandResult> TryCommandAsync(string process, string windowTitle, string command, int? preferredClientId = null, int? preferredTabId = null, int timeoutMs = 2600)
    {
        var list = OrderedClients(process, preferredClientId);
        if (list.Count == 0) return new CommandResult(false, false, "not-connected");
        if (list.Count > 1)
        {
            if (windowTitle.Length == 0) return new CommandResult(true, false, "no-tab");
            var probes = await Task.WhenAll(list.Select(client => SendAsync(client, new JsonObject { ["type"] = "probe", ["windowTitle"] = windowTitle }, timeoutMs)));
            var matches = probes.Select((probe, index) => (probe, index)).Where(item => item.probe?["handled"]?.GetValue<bool>() == true).ToArray();
            if (matches.Length != 1) return new CommandResult(true, false, "no-tab");
            var match = matches[0];
            list = [list[match.index]];
            preferredClientId = list[0].Id;
            if (match.probe?["tabId"] is JsonValue tab && tab.TryGetValue<int>(out var tabId)) preferredTabId = tabId;
        }
        CommandResult? lastFallback = null;
        foreach (var client in list)
        {
            var request = new JsonObject { ["type"] = "command", ["command"] = command, ["windowTitle"] = windowTitle };
            if (preferredTabId is { } tid && (preferredClientId is null || preferredClientId == client.Id)) request["tabId"] = tid;
            var reply = await SendAsync(client, request, timeoutMs);
            if (reply is null) continue;
            var handled = reply["handled"]?.GetValue<bool>() == true && reply["ok"]?.GetValue<bool>() == true;
            // 新旧扩展兼容：旧版不认识 play-pause 时自动退回 toggle-playback
            if (!handled && command == "play-pause" && IsUnknownCommand(reply))
            {
                request["command"] = "toggle-playback";
                var fallback = await SendAsync(client, request, timeoutMs);
                if (fallback is not null)
                {
                    reply = fallback;
                    handled = reply["handled"]?.GetValue<bool>() == true && reply["ok"]?.GetValue<bool>() == true;
                }
            }
            var parsed = new CommandResult(
                Connected: true,
                Handled: handled,
                Reason: reply["reason"]?.ToString() ?? (handled ? "ready" : "command-failed"),
                AlreadyPaused: reply["alreadyPaused"]?.GetValue<bool>() == true,
                Paused: reply["paused"]?.GetValue<bool>() == true,
                Phase: reply["phase"]?.ToString() ?? "",
                Text: reply["text"]?.ToString() ?? "",
                Start: reply["start"] is JsonValue sv && sv.TryGetValue<double>(out var s) ? s : null,
                End: reply["end"] is JsonValue ev && ev.TryGetValue<double>(out var e) ? e : null,
                Title: reply["title"]?.ToString() ?? "",
                Error: reply["error"]?.ToString() ?? "",
                ClientId: client.Id,
                TabId: reply["tabId"] is JsonValue tv && tv.TryGetValue<int>(out var tab) ? tab : null,
                Url: reply["url"]?.ToString() ?? "",
                VideoKey: reply["videoKey"]?.ToString() ?? "",
                Resumed: reply["resumed"]?.GetValue<bool>() == true);
            if (handled) return parsed;
            lastFallback = parsed;
        }
        return lastFallback ?? new CommandResult(true, false, "timeout");
    }

    private static bool IsUnknownCommand(JsonObject reply)
    {
        var error = reply["error"]?.ToString() ?? "";
        var reason = reply["reason"]?.ToString() ?? "";
        return reason.Equals("unknown-command", StringComparison.OrdinalIgnoreCase)
            || error.Contains("未知桌面请求", StringComparison.OrdinalIgnoreCase)
            || error.Contains("未知快捷键", StringComparison.OrdinalIgnoreCase)
            || error.Contains("未知命令", StringComparison.OrdinalIgnoreCase)
            || error.Contains("unknown", StringComparison.OrdinalIgnoreCase);
    }

    // ContinueSourceAsync 让已连接的目标浏览器回到保存的视频；多个资料都在线时不猜选哪一个
    public static async Task<JsonObject> ContinueSourceAsync(string process, JsonObject source)
    {
        var targets = OrderedClients(process, null);
        if (targets.Count != 1)
            return new JsonObject { ["ok"] = false, ["error"] = targets.Count == 0 ? "没连上浏览器里的 FloWord 扩展。" : "有多个浏览器资料已连接，请关闭其他资料后再继续学习。" };
        var reply = await SendAsync(targets[0], new JsonObject { ["type"] = "continue-source", ["source"] = source }, 8000);
        return reply ?? new JsonObject { ["ok"] = false, ["error"] = "浏览器未响应，请重试。" };
    }

    // ProbeStateAsync 查询目标浏览器标签页是否有视频及当前暂停状态；未授权或重名时保留未知状态
    public static async Task<VideoProbe> ProbeStateAsync(string process, string title)
    {
        if (title.Length == 0) return new VideoProbe(null, null);
        var clients = OrderedClients(process, null);
        if (clients.Count == 0) return new VideoProbe(null, null);
        var replies = await Task.WhenAll(clients.Select(client => SendAsync(client, new JsonObject { ["type"] = "probe", ["windowTitle"] = title }, 650)));
        var ready = replies.FirstOrDefault(reply => reply?["handled"]?.GetValue<bool>() == true);
        if (ready is not null)
        {
            bool? paused = ready["paused"] is JsonValue pv && pv.TryGetValue<bool>(out var p) ? p : null;
            return new VideoProbe(true, paused);
        }
        if (replies.Count(reply => reply?["reason"]?.ToString() == "no-video") == 1) return new VideoProbe(false, null);
        return new VideoProbe(null, null);
    }

    // ProbeRawAsync 调试用：返回各扩展对 probe 的原始回复
    internal static async Task<JsonArray> ProbeRawAsync(string process, string title)
    {
        var replies = await Task.WhenAll(OrderedClients(process, null).Select(client => SendAsync(client, new JsonObject { ["type"] = "probe", ["windowTitle"] = title }, 650)));
        return new JsonArray(replies.Select(reply => (JsonNode?)reply?.DeepClone()).ToArray());
    }

    // ProbeVideoAsync 查询目标浏览器标签页是否有视频；未授权或重名时保留未知状态
    public static async Task<bool?> ProbeVideoAsync(string process, string title) => (await ProbeStateAsync(process, title)).HasVideo;

    public static async Task<JsonObject> TestStatusAsync()
    {
        var arr = new JsonArray();
        foreach (var client in clients.Values)
            arr.Add(new JsonObject { ["id"] = client.Id, ["browser"] = client.Browser, ["extensionId"] = client.ExtensionId, ["version"] = client.Version });
        return await Task.FromResult(new JsonObject
        {
            ["ok"] = true,
            ["pipe"] = PipeName(),
            ["enabled"] = Enabled,
            ["registered"] = IsRegistered,
            ["discovered"] = new JsonArray(DiscoveredIds.Select(id => (JsonNode)id).ToArray()),
            ["connected"] = HasConnectedClient,
            ["clients"] = arr,
        });
    }

    private static List<ClientSession> OrderedClients(string process, int? preferredClientId)
    {
        return clients.Values.Where(c => preferredClientId is { } id ? c.Id == id : string.Equals(c.Browser, process, StringComparison.OrdinalIgnoreCase)).ToList();
    }

    private static void NotifyStatus() => Post(() => StatusChanged?.Invoke());
    private static void Post(Action action) => ui?.TryEnqueue(() => { try { action(); } catch (Exception error) { App.Log(error); } });
}
