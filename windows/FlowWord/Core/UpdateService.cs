using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Microsoft.UI.Dispatching;

namespace FlowWord.Core;

// UpdateService 检查与下载原生版更新：读取 GitHub 发布页里的 floword-update.json，下载安装包、核对大小与 SHA-256、解压到暂存目录并逐个文件复核；
// 真正替换文件交给新版本自己的 Updater，在旧进程退出后进行。只访问 GitHub，不上传任何学习数据。
// 「自动更新」后台定期检查并下载，退出或下次启动时安装；「手动更新」只在用户点「检查更新」时联网
internal static class UpdateService
{
    public enum Phase { Idle, Checking, UpToDate, Available, Downloading, Ready, Failed }

    internal sealed record Release(Version Version, string Notes, string Page, Uri Package, long Size, string Sha256, DateTimeOffset? Published);

    public const string ModeKey = "native.update.mode";
    public const string LastCheckKey = "native.update.lastCheck";
    public const string ReleasesPage = "https://github.com/fightingZane/Flowword/releases";
    private const string DefaultFeed = "https://api.github.com/repos/fightingZane/Flowword/releases?per_page=20";
    private const string UpdateManifest = "floword-update.json";
    private const string Platform = "win-x64";
    private static readonly TimeSpan Interval = TimeSpan.FromHours(6);

    public static Phase State { get; private set; } = Phase.Idle;
    public static Release? Latest { get; private set; }
    public static string Error { get; private set; } = "";
    public static long Received { get; private set; }
    public static string? LastOutcome { get; private set; }
    public static event Action? Changed;

    public static Version Current { get; } = typeof(UpdateService).Assembly.GetName().Version is { } version ? new Version(version.Major, version.Minor, Math.Max(0, version.Build)) : new Version(0, 0, 0);
    public static bool Manual => App.Settings.Text(ModeKey) == "manual";
    public static DateTimeOffset? LastCheck => DateTimeOffset.TryParse(App.Settings.Text(LastCheckKey), out var at) ? at : null;
    private static string? CustomFeed => Environment.GetEnvironmentVariable("FLOWWORD_UPDATE_FEED") is { Length: > 0 } feed ? feed : null;
    // 自动化测试（独立数据目录）不访问真实 GitHub，除非指定了测试用的更新源
    public static bool AutoAllowed => CustomFeed is not null || Environment.GetEnvironmentVariable("FLOWWORD_NATIVE_DATA") is not { Length: > 0 };
    // 开发版（Debug 构建）不覆盖自己的构建目录；指定了测试更新源时放行，便于验证完整流程
#if DEBUG
    public static bool InstallAllowed => CustomFeed is not null;
#else
    public static bool InstallAllowed => true;
#endif

    private static string ReadyFile => Path.Combine(AppPaths.UpdatesDir, "ready.json");
    private static string ResultFile => Path.Combine(AppPaths.UpdatesDir, "last-result.json");
    private static string JobFile => Path.Combine(AppPaths.UpdatesDir, "apply-job.json");
    private static string LogFile => Path.Combine(AppPaths.UpdatesDir, "update.log");
    private static string BackupDir => Path.Combine(AppPaths.UpdatesDir, "backup");

    private static readonly HttpClient http = CreateClient();
    private static DispatcherQueue? dispatcher;
    private static Timer? timer;
    private static CancellationTokenSource? cancel;
    private static bool launched, updatedOk;
    private static string? notified;
    private static Task cleanup = Task.CompletedTask;

    private static HttpClient CreateClient()
    {
        // 跟随 Windows 系统代理；GitHub 的下载地址会跳转到 githubusercontent.com，最终地址在收到响应后再核对
        var handler = new SocketsHttpHandler { AllowAutoRedirect = true, MaxAutomaticRedirections = 5, AutomaticDecompression = DecompressionMethods.All, ConnectTimeout = TimeSpan.FromSeconds(20), PooledConnectionLifetime = TimeSpan.FromMinutes(10) };
        var client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("FloWord-Updater", Current.ToString()));
        return client;
    }

    // ApplyAtStartup 启动时发现已下载好的新版本就先安装：交给新版本的安装步骤，本进程随即退出，安装完按原参数重新启动
    public static bool ApplyAtStartup(string[] args)
    {
        if (!InstallAllowed || ReadReady() is not { } ready) return false;
        var version = Version.TryParse(ready["version"]?.GetValue<string>(), out var parsed) ? parsed : null;
        var attempts = ready["attempts"]?.GetValue<int>() ?? 0;
        if (version is null || version <= Current || attempts >= 2) { TryDelete(ReadyFile); return false; }
        ready["attempts"] = attempts + 1;
        try { File.WriteAllText(ReadyFile, ready.ToJsonString()); } catch { return false; }
        return Launch(relaunch: true, args);
    }

    // Start 主窗口建好后调用：报告上次安装结果、恢复已下载状态、清理旧文件、按更新方式安排后台检查
    public static void Start(DispatcherQueue queue)
    {
        dispatcher = queue;
        ReadOutcome();
        if (ReadReady() is { } ready && ReleaseFrom(ready) is { } staged) { Latest = staged; State = Phase.Ready; }
        // 稍等几秒再清理：刚完成安装时安装步骤可能还在退出；下载开始前会先等清理结束，避免删到正在解压的目录
        cleanup = Task.Run(async () => { await Task.Delay(TimeSpan.FromSeconds(5)); Cleanup(); });
        Schedule();
    }

    // Schedule 自动更新时安排后台检查：距上次检查满 6 小时才查，启动后至少等 45 秒，不拖慢启动；手动更新时停掉
    public static void Schedule(TimeSpan? delay = null)
    {
        timer?.Dispose(); timer = null;
        if (Manual || !AutoAllowed || dispatcher is null) return;
        var due = delay ?? (LastCheck is { } last ? last + Interval - DateTimeOffset.Now : TimeSpan.Zero);
        if (delay is null && due < TimeSpan.FromSeconds(45)) due = TimeSpan.FromSeconds(45);
        timer = new Timer(_ => dispatcher?.TryEnqueue(() => _ = AutoRun()), null, due, Interval);
    }

    public static async Task AutoRun()
    {
        if (Manual || State is Phase.Checking or Phase.Downloading or Phase.Ready) return;
        await Check(user: false);
    }

    // Check 查询最新版本；自动更新的后台检查发现新版本后直接下载
    public static async Task Check(bool user)
    {
        if (State is Phase.Checking or Phase.Downloading) return;
        Set(Phase.Checking);
        try
        {
            var release = await Task.Run(() => FetchLatest());
            await App.Settings.Set(LastCheckKey, DateTimeOffset.Now.ToString("O"));
            Latest = release;
            if (release is null || release.Version <= Current) { Set(Phase.UpToDate); return; }
            if (ReadReady() is { } ready && ready["version"]?.GetValue<string>() == release.Version.ToString()) { Set(Phase.Ready); return; }
            Set(Phase.Available);
            if (!user && !Manual && InstallAllowed) await Download(background: true);
        }
        catch (Exception error)
        {
            Error = Friendly(error);
            Set(Phase.Failed);
            if (error is not (HttpRequestException or OperationCanceledException or InvalidDataException)) App.Log(error);
        }
    }

    // Download 下载、核对并解压到暂存目录；完成后等待安装
    public static async Task Download(bool background = false)
    {
        if (Latest is not { } release || State is Phase.Downloading or Phase.Checking) return;
        if (!InstallAllowed) { Error = "开发版不自动安装更新，请重新运行 npm run native:publish"; Set(Phase.Failed); return; }
        var source = cancel = new CancellationTokenSource();
        Received = 0;
        Set(Phase.Downloading);
        var progress = new Progress<long>(bytes => { Received = bytes; if (State == Phase.Downloading) Changed?.Invoke(); });
        try
        {
            await cleanup;
            var staged = await Task.Run(() => Fetch(release, progress, source.Token));
            WriteReady(release, staged);
            Set(Phase.Ready);
            if (background && notified != release.Version.ToString())
            {
                notified = release.Version.ToString();
                App.Host?.Balloon($"FloWord {release.Version} 已准备好", "退出或下次启动 FloWord 时自动安装；也可以在托盘菜单或「设置 → 更新」里立即重启更新。");
            }
        }
        catch (OperationCanceledException) when (source.IsCancellationRequested) { Set(Phase.Available); }
        catch (Exception error)
        {
            Error = Friendly(error);
            Set(Phase.Failed);
            if (error is not (HttpRequestException or OperationCanceledException or InvalidDataException)) App.Log(error);
        }
        finally { if (ReferenceEquals(cancel, source)) cancel = null; source.Dispose(); }
    }

    public static void CancelDownload() => cancel?.Cancel();

    // InstallNow 立即重启并安装
    public static void InstallNow()
    {
        if (State != Phase.Ready) return;
        if (!Launch(relaunch: true, [])) { Error = "无法启动安装步骤，请重新下载"; TryDelete(ReadyFile); Set(Phase.Failed); return; }
        App.Quit();
    }

    // ApplyOnExit 退出时有已下载好的新版本就顺手安装，不再重新打开
    public static void ApplyOnExit()
    {
        if (launched || !InstallAllowed || ReadReady() is null) return;
        Launch(relaunch: false, []);
    }

    private static bool Launch(bool relaunch, string[] args)
    {
        if (launched) return true;
        if (ReadReady() is not { } ready) return false;
        var staged = ready["staged"]?.GetValue<string>() ?? "";
        var exe = Path.Combine(staged, Updater.ExeName);
        if (!File.Exists(exe)) { TryDelete(ReadyFile); return false; }
        try
        {
            var job = new Updater.Job(Path.TrimEndingDirectorySeparator(AppPaths.AppDir), staged, Environment.ProcessId, relaunch, args,
                ready["version"]?.GetValue<string>() ?? "", Current.ToString(), BackupDir, ResultFile, ReadyFile, LogFile, AppPaths.InstanceScope);
            File.WriteAllText(JobFile, Updater.ToJson(job).ToJsonString());
            var start = new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = staged };
            start.ArgumentList.Add(Updater.Argument); start.ArgumentList.Add(JobFile);
            Process.Start(start)?.Dispose();
            launched = true;
            return true;
        }
        catch (Exception error) { App.Log(error); return false; }
    }

    // FetchLatest 从发布列表里找带 floword-update.json 的正式版，按版本号从高到低读取清单
    private static async Task<Release?> FetchLatest()
    {
        var feed = new Uri(CustomFeed ?? DefaultFeed);
        if (feed.Scheme != "https" && !(feed.Scheme == "http" && feed.IsLoopback)) throw new InvalidDataException("更新源地址不安全");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        if (JsonNode.Parse(await GetText(feed, 4_000_000, timeout.Token, github: true)) is not JsonArray releases) throw new InvalidDataException("更新信息格式不对");
        var candidates = new List<(Version Tag, JsonObject Release, JsonArray Assets, Uri Manifest)>();
        foreach (var release in releases.OfType<JsonObject>())
        {
            if (release["draft"]?.GetValue<bool>() == true || release["prerelease"]?.GetValue<bool>() == true || release["assets"] is not JsonArray assets) continue;
            var manifest = assets.OfType<JsonObject>().FirstOrDefault(asset => asset["name"]?.GetValue<string>() == UpdateManifest);
            if (manifest?["browser_download_url"]?.GetValue<string>() is not { } url) continue;
            var tag = System.Text.RegularExpressions.Regex.Match(release["tag_name"]?.GetValue<string>() ?? "", @"\d+\.\d+\.\d+").Value;
            candidates.Add((Version.TryParse(tag, out var version) ? version : new Version(0, 0, 0), release, assets, new Uri(url)));
        }
        Exception? last = null;
        foreach (var (_, release, assets, url) in candidates.OrderByDescending(item => item.Tag).Take(3))
        {
            try { return await ReadManifest(release, assets, url, timeout.Token); }
            catch (Exception error) when (error is not OperationCanceledException) { last = error; }
        }
        if (last is not null) throw last;
        return null;
    }

    private static async Task<Release> ReadManifest(JsonObject release, JsonArray assets, Uri url, CancellationToken token)
    {
        if (JsonNode.Parse(await GetText(url, 256_000, token, github: false)) is not JsonObject manifest) throw new InvalidDataException("更新清单格式不对");
        if (manifest["app"]?.GetValue<string>() != "FloWord" || manifest["platform"]?.GetValue<string>() != Platform) throw new InvalidDataException("更新清单不是 FloWord Windows 版");
        if (!Version.TryParse(manifest["version"]?.GetValue<string>(), out var version)) throw new InvalidDataException("更新清单缺少版本号");
        var package = manifest["package"]?.GetValue<string>() ?? "";
        var sha = manifest["sha256"]?.GetValue<string>() ?? "";
        var size = manifest["size"]?.GetValue<long>() ?? 0;
        if (package.Length == 0 || sha.Length != 64 || !sha.All(Uri.IsHexDigit) || size <= 0) throw new InvalidDataException("更新清单不完整");
        var asset = assets.OfType<JsonObject>().FirstOrDefault(item => item["name"]?.GetValue<string>() == package) ?? throw new InvalidDataException("发布页缺少安装包 " + package);
        if (asset["size"]?.GetValue<long>() is { } assetSize && assetSize != size) throw new InvalidDataException("安装包大小和更新清单不一致");
        var download = new Uri(asset["browser_download_url"]?.GetValue<string>() ?? throw new InvalidDataException("安装包缺少下载地址"));
        CheckHost(download);
        var notes = manifest["notes"]?.GetValue<string>() is { Length: > 0 } text ? text : release["body"]?.GetValue<string>() ?? "";
        DateTimeOffset? published = DateTimeOffset.TryParse(release["published_at"]?.GetValue<string>(), out var at) ? at : null;
        return new Release(new Version(version.Major, version.Minor, Math.Max(0, version.Build)), Plain(notes), release["html_url"]?.GetValue<string>() ?? ReleasesPage, download, size, sha.ToLowerInvariant(), published);
    }

    private static async Task<string> GetText(Uri url, int limit, CancellationToken token, bool github)
    {
        CheckHost(url);
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        if (github) { request.Headers.Accept.ParseAdd("application/vnd.github+json"); request.Headers.TryAddWithoutValidation("X-GitHub-Api-Version", "2022-11-28"); }
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        if (!response.IsSuccessStatusCode) throw new HttpRequestException($"HTTP {(int)response.StatusCode}", null, response.StatusCode);
        CheckHost(response.RequestMessage?.RequestUri ?? url);
        await using var stream = await response.Content.ReadAsStreamAsync(token);
        using var buffer = new MemoryStream();
        var chunk = new byte[16384]; int read;
        while ((read = await stream.ReadAsync(chunk, token)) > 0) { buffer.Write(chunk, 0, read); if (buffer.Length > limit) throw new InvalidDataException("更新信息超过大小上限"); }
        return System.Text.Encoding.UTF8.GetString(buffer.ToArray());
    }

    // CheckHost 只接受 GitHub 及其下载域名（HTTPS）；测试更新源只放行同一来源
    private static void CheckHost(Uri uri)
    {
        if (CustomFeed is { } custom && Uri.TryCreate(custom, UriKind.Absolute, out var feed) && uri.Scheme == feed.Scheme && uri.Authority == feed.Authority) return;
        var host = uri.Host.ToLowerInvariant();
        if (uri.Scheme == "https" && (host is "github.com" or "api.github.com" || host.EndsWith(".githubusercontent.com"))) return;
        throw new InvalidDataException("更新地址不在 GitHub 上，已拒绝：" + uri.Host);
    }

    // Fetch 下载安装包（边下边算 SHA-256，60 秒没有数据算超时），核对后解压到暂存目录并逐个文件复核
    private static async Task<string> Fetch(Release release, IProgress<long> progress, CancellationToken token)
    {
        var folder = Path.Combine(AppPaths.UpdatesDir, "download");
        Directory.CreateDirectory(folder);
        var zip = Path.Combine(folder, $"FloWord-{release.Version}-{Platform}.zip");
        var part = zip + ".part";
        using (var response = await http.GetAsync(release.Package, HttpCompletionOption.ResponseHeadersRead, token))
        {
            if (!response.IsSuccessStatusCode) throw new HttpRequestException($"HTTP {(int)response.StatusCode}", null, response.StatusCode);
            CheckHost(response.RequestMessage?.RequestUri ?? release.Package);
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            long total = 0, reported = 0;
            await using (var input = await response.Content.ReadAsStreamAsync(token))
            await using (var output = new FileStream(part, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16, true))
            {
                var buffer = new byte[1 << 16];
                using var stall = CancellationTokenSource.CreateLinkedTokenSource(token);
                while (true)
                {
                    stall.CancelAfter(TimeSpan.FromSeconds(60));
                    int read;
                    try { read = await input.ReadAsync(buffer, stall.Token); }
                    catch (OperationCanceledException) when (!token.IsCancellationRequested) { throw new TimeoutException("下载停顿太久"); }
                    if (read == 0) break;
                    total += read;
                    if (total > release.Size) throw new InvalidDataException("下载的安装包比发布信息里的大，已丢弃");
                    hash.AppendData(buffer, 0, read);
                    await output.WriteAsync(buffer.AsMemory(0, read), token);
                    if (total - reported >= 1 << 18) { progress.Report(total); reported = total; }
                }
                progress.Report(total);
            }
            if (total != release.Size) { TryDelete(part); throw new InvalidDataException("安装包没有下载完整，请重试"); }
            if (!Convert.ToHexString(hash.GetHashAndReset()).Equals(release.Sha256, StringComparison.OrdinalIgnoreCase)) { TryDelete(part); throw new InvalidDataException("安装包校验失败（SHA-256 不一致），已丢弃下载的文件"); }
        }
        File.Move(part, zip, true);
        // 每次下载用新的暂存目录：上一次的暂存目录可能还被刚退出的安装步骤占着，留给启动清理
        var staged = Path.Combine(AppPaths.UpdatesDir, $"staged-{release.Version}-{DateTime.UtcNow:yyyyMMddHHmmss}");
        try
        {
            using (var archive = ZipFile.OpenRead(zip))
            {
                long size = 0;
                foreach (var entry in archive.Entries)
                {
                    token.ThrowIfCancellationRequested();
                    var name = entry.FullName.Replace('\\', '/');
                    if (name.EndsWith('/')) continue;
                    if ((size += entry.Length) > 2L << 30) throw new InvalidDataException("安装包解压后过大");
                    var path = Updater.SafePath(staged, name);
                    Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                    entry.ExtractToFile(path, overwrite: true);
                }
            }
            var files = Updater.ReadFiles(staged) ?? throw new InvalidDataException("安装包缺少文件清单");
            if (files.Version != release.Version) throw new InvalidDataException("安装包内的版本号和发布信息不一致");
            foreach (var (name, sha) in files.Files)
            {
                token.ThrowIfCancellationRequested();
                if (!Updater.Matches(Updater.SafePath(staged, name), sha)) throw new InvalidDataException($"安装包内文件校验失败（{name}）");
            }
        }
        catch
        {
            try { Directory.Delete(staged, recursive: true); } catch { }
            throw;
        }
        finally { TryDelete(zip); }
        return staged;
    }

    private static void WriteReady(Release release, string staged)
    {
        var ready = new JsonObject
        {
            ["version"] = release.Version.ToString(), ["staged"] = staged, ["notes"] = release.Notes, ["page"] = release.Page,
            ["package"] = release.Package.ToString(), ["size"] = release.Size, ["sha256"] = release.Sha256,
            ["published"] = release.Published?.ToString("O"), ["at"] = DateTimeOffset.Now.ToString("O"), ["attempts"] = 0,
        };
        File.WriteAllText(ReadyFile + ".tmp", ready.ToJsonString());
        File.Move(ReadyFile + ".tmp", ReadyFile, true);
    }

    // ReadReady 读取「已下载待安装」记录，暂存目录缺失时视为没有
    private static JsonObject? ReadReady()
    {
        try
        {
            if (!File.Exists(ReadyFile) || JsonNode.Parse(File.ReadAllText(ReadyFile)) is not JsonObject ready) return null;
            return File.Exists(Path.Combine(ready["staged"]?.GetValue<string>() ?? "", Updater.ExeName)) ? ready : null;
        }
        catch { return null; }
    }

    private static Release? ReleaseFrom(JsonObject ready)
    {
        try
        {
            if (!Version.TryParse(ready["version"]?.GetValue<string>(), out var version) || version <= Current) return null;
            DateTimeOffset? published = DateTimeOffset.TryParse(ready["published"]?.GetValue<string>(), out var at) ? at : null;
            return new Release(version, ready["notes"]?.GetValue<string>() ?? "", ready["page"]?.GetValue<string>() ?? ReleasesPage, new Uri(ready["package"]!.GetValue<string>()), ready["size"]?.GetValue<long>() ?? 0, ready["sha256"]?.GetValue<string>() ?? "", published);
        }
        catch { return null; }
    }

    // ReadOutcome 读出安装步骤留下的结果，提示一次后删除
    private static void ReadOutcome()
    {
        try
        {
            if (!File.Exists(ResultFile)) return;
            var result = JsonNode.Parse(File.ReadAllText(ResultFile)) as JsonObject;
            TryDelete(ResultFile);
            if (result is null) return;
            var version = result["version"]?.GetValue<string>() ?? "";
            if (result["ok"]?.GetValue<bool>() == true)
            {
                updatedOk = true;
                LastOutcome = $"已从 {result["previous"]?.GetValue<string>()} 更新到 {version}";
                App.Shell?.Notice($"FloWord 已更新到 {version}", false);
            }
            else
            {
                LastOutcome = "上次更新没有完成：" + (result["error"]?.GetValue<string>() ?? "未知原因");
                App.Shell?.Notice(LastOutcome, true);
            }
        }
        catch { }
    }

    // Cleanup 删除用不到的暂存、下载残留和安装时改名留下的旧文件；新版本已正常启动时删掉备份
    private static void Cleanup()
    {
        try
        {
            var keep = ReadReady()?["staged"]?.GetValue<string>();
            if (Directory.Exists(AppPaths.UpdatesDir))
                foreach (var directory in Directory.GetDirectories(AppPaths.UpdatesDir, "staged-*"))
                    if (!string.Equals(Path.GetFullPath(directory), keep is null ? null : Path.GetFullPath(keep), StringComparison.OrdinalIgnoreCase))
                        try { Directory.Delete(directory, recursive: true); } catch { }
            var download = Path.Combine(AppPaths.UpdatesDir, "download");
            if (Directory.Exists(download) && cancel is null) foreach (var file in Directory.GetFiles(download)) TryDelete(file);
            if (updatedOk && Directory.Exists(BackupDir)) try { Directory.Delete(BackupDir, recursive: true); } catch { }
            TryDelete(JobFile);
            var options = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = true };
            foreach (var file in Directory.EnumerateFiles(AppPaths.AppDir, "*.updold-*", options)) TryDelete(file);
        }
        catch { }
    }

    private static void Set(Phase phase) { State = phase; Changed?.Invoke(); }

    private static string Friendly(Exception error) => error switch
    {
        HttpRequestException { StatusCode: HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests } => "GitHub 暂时限制了检查次数，请过一会儿再试",
        HttpRequestException { StatusCode: HttpStatusCode.NotFound } => "没有找到更新信息，请稍后再试",
        HttpRequestException { StatusCode: { } code } => $"GitHub 返回错误（{(int)code}），请稍后再试",
        HttpRequestException => "连不上 GitHub，请检查网络或代理设置",
        TimeoutException or OperationCanceledException => "连接 GitHub 超时，请检查网络后重试",
        InvalidDataException => error.Message,
        IOException or UnauthorizedAccessException => "保存更新文件失败：" + error.Message,
        _ => error.Message,
    };

    // Plain 把发布说明里常见的 Markdown 记号去掉，按纯文本显示
    private static string Plain(string markdown)
    {
        var lines = markdown.Replace("\r\n", "\n").Split('\n').Select(line => System.Text.RegularExpressions.Regex.Replace(line.TrimEnd(), @"^\s{0,3}#{1,6}\s*", "").Replace("**", "").Replace("`", ""));
        var text = string.Join("\n", lines).Trim();
        return text.Length > 2000 ? text[..2000] + "…" : text;
    }

    public static string Megabytes(long bytes) => (bytes / 1048576.0).ToString(bytes < 10 * 1048576 ? "0.0" : "0") + " MB";

    private static void TryDelete(string path) { try { File.Delete(path); } catch { } }

    // TestState 自动化测试读取当前状态
    public static JsonObject TestState() => new()
    {
        ["state"] = State.ToString(), ["current"] = Current.ToString(), ["latest"] = Latest?.Version.ToString(), ["error"] = Error,
        ["received"] = Received, ["size"] = Latest?.Size, ["outcome"] = LastOutcome, ["manual"] = Manual, ["ready"] = ReadReady() is not null,
        ["autoAllowed"] = AutoAllowed, ["installAllowed"] = InstallAllowed, ["scheduled"] = timer is not null,
    };
}
