using System.ComponentModel;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace FlowWord.Core;

// Updater 是不带界面的安装步骤：由新版本自己的 FlowWord.exe --apply-update <任务文件> 运行，
// 等旧进程退出后，把暂存目录里核对过的文件覆盖到安装目录。覆盖前备份要动的文件，任何一步失败都还原旧版本。
// 只用 .NET 基础库，不初始化 WinUI，不读学习数据；参数格式跨版本保持不变
internal static class Updater
{
    public const string Argument = "--apply-update";
    public const string ManifestName = "app-files.json";
    public const string ExeName = "FlowWord.exe";

    // AppFiles 是随安装包发布的文件清单：相对路径 → SHA-256
    internal sealed record AppFiles(string App, Version Version, Dictionary<string, string> Files);

    internal sealed record Job(string Target, string Staged, int Pid, bool Relaunch, string[] Args, string Version, string Previous, string Backup, string Result, string Ready, string Log, string Scope);

    public static string MutexName(string scope) => "FloWord.Native.Updating" + scope;

    // InProgress 有安装步骤正在替换文件时为真
    public static bool InProgress(string scope)
    {
        if (!Mutex.TryOpenExisting(MutexName(scope), out var mutex)) return false;
        mutex.Dispose();
        return true;
    }

    // WaitThenRelaunch 安装进行中又被启动时，等安装结束再用新文件重新启动，用户这次打开不会丢
    public static int WaitThenRelaunch(string scope, string[] args)
    {
        var deadline = DateTime.UtcNow.AddMinutes(2);
        while (InProgress(scope) && DateTime.UtcNow < deadline) Thread.Sleep(300);
        var start = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false, WorkingDirectory = AppContext.BaseDirectory };
        foreach (var arg in args) start.ArgumentList.Add(arg);
        try { Process.Start(start)?.Dispose(); } catch { }
        return 0;
    }

    public static JsonObject ToJson(Job job) => new()
    {
        ["target"] = job.Target, ["staged"] = job.Staged, ["pid"] = job.Pid, ["relaunch"] = job.Relaunch,
        ["args"] = new JsonArray(job.Args.Select(arg => (JsonNode)JsonValue.Create(arg)!).ToArray()),
        ["version"] = job.Version, ["previous"] = job.Previous, ["backup"] = job.Backup, ["result"] = job.Result,
        ["ready"] = job.Ready, ["log"] = job.Log, ["scope"] = job.Scope,
    };

    private static Job FromJson(JsonObject value) => new(
        value["target"]!.GetValue<string>(), value["staged"]!.GetValue<string>(), value["pid"]!.GetValue<int>(), value["relaunch"]?.GetValue<bool>() == true,
        (value["args"] as JsonArray)?.Select(node => node?.GetValue<string>() ?? "").ToArray() ?? [],
        value["version"]?.GetValue<string>() ?? "", value["previous"]?.GetValue<string>() ?? "", value["backup"]!.GetValue<string>(),
        value["result"]!.GetValue<string>(), value["ready"]!.GetValue<string>(), value["log"]!.GetValue<string>(), value["scope"]?.GetValue<string>() ?? "");

    // Run 安装入口。普通权限那一步负责等待、必要时请求管理员权限、最后重新启动；--elevated 那一步只负责替换文件
    public static int Run(string[] args)
    {
        if (args.Length < 2) return 2;
        var jobPath = args[1];
        var elevated = args.Contains("--elevated");
        Job job;
        try { job = FromJson(JsonNode.Parse(File.ReadAllText(jobPath)) as JsonObject ?? throw new IOException("任务文件无效")); }
        catch { return 2; }

        if (elevated) { var failure = ApplyAndRecord(job); return failure is null ? 0 : 1; }

        using var mutex = new Mutex(true, MutexName(job.Scope), out _);
        Log(job, $"开始安装 {job.Previous} → {job.Version}");
        string? error;
        if (!WaitForExit(job.Pid, TimeSpan.FromSeconds(90))) error = Record(job, "旧版本没有及时退出，已取消安装");
        else if (CanWrite(job.Target)) error = ApplyAndRecord(job);
        else
        {
            // 安装目录需要管理员权限（例如装在 Program Files）：只让替换文件那一步以管理员身份运行，重新启动仍用普通权限
            Log(job, "安装目录不可写，请求管理员权限");
            try
            {
                var start = new ProcessStartInfo(Environment.ProcessPath!, $"{Argument} \"{jobPath}\" --elevated") { UseShellExecute = true, Verb = "runas", WorkingDirectory = job.Staged };
                using var process = Process.Start(start)!;
                process.WaitForExit();
                error = ReadError(job) ?? (process.ExitCode == 0 ? null : Record(job, "安装没有完成，已保留原版本"));
            }
            catch (Win32Exception) { error = Record(job, "安装目录需要管理员权限，已取消安装并保留原版本"); }
        }
        try { File.Delete(job.Ready); } catch { }
        mutex.ReleaseMutex();
        // 失败时也按原计划重新打开（打开的是还原后的旧版本），用户不会被留在没有程序的状态
        if (job.Relaunch) Relaunch(job);
        return error is null ? 0 : 1;
    }

    private static string? ApplyAndRecord(Job job)
    {
        string? error;
        try { error = Apply(job); }
        catch (Exception failure) { error = "安装失败：" + failure.Message; Log(job, failure.ToString()); }
        if (error is null) WriteResult(job, null); else Record(job, error);
        return error;
    }

    private static string Record(Job job, string error) { Log(job, error); WriteResult(job, error); return error; }

    private static void WriteResult(Job job, string? error)
    {
        var result = new JsonObject { ["ok"] = error is null, ["version"] = job.Version, ["previous"] = job.Previous, ["error"] = error, ["at"] = DateTimeOffset.Now.ToString("O") };
        try { Directory.CreateDirectory(Path.GetDirectoryName(job.Result)!); File.WriteAllText(job.Result + ".tmp", result.ToJsonString()); File.Move(job.Result + ".tmp", job.Result, true); } catch { }
    }

    private static string? ReadError(Job job)
    {
        try { return JsonNode.Parse(File.ReadAllText(job.Result)) is JsonObject result && result["ok"]?.GetValue<bool>() == false ? result["error"]?.GetValue<string>() ?? "安装失败" : null; }
        catch { return "安装没有完成，已保留原版本"; }
    }

    // Apply 校验暂存文件 → 备份 → 覆盖 → 删掉旧清单里有、新清单里没有的文件；失败时还原。返回 null 表示成功
    private static string? Apply(Job job)
    {
        var next = ReadFiles(job.Staged) ?? throw new IOException("暂存目录缺少文件清单");
        if (next.Version.ToString() != job.Version) return "暂存的安装包版本不一致，已取消安装";
        foreach (var (name, hash) in next.Files)
            if (!Matches(SafePath(job.Staged, name), hash)) return $"暂存文件校验失败（{name}），已取消安装";
        var old = ReadFiles(job.Target);
        var stale = old?.Files.Keys.Where(name => !next.Files.ContainsKey(name)).ToArray() ?? [];

        if (Directory.Exists(job.Backup)) Directory.Delete(job.Backup, recursive: true);
        Directory.CreateDirectory(job.Backup);
        var backedUp = new List<string>();
        foreach (var name in next.Files.Keys.Concat(stale).Append(ManifestName).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var path = SafePath(job.Target, name);
            if (!File.Exists(path)) continue;
            var copy = SafePath(job.Backup, name);
            Directory.CreateDirectory(Path.GetDirectoryName(copy)!);
            File.Copy(path, copy, true);
            backedUp.Add(name);
        }
        Log(job, $"已备份 {backedUp.Count} 个文件");

        var created = new List<string>();
        try
        {
            // 程序本体放最后：中途失败时安装目录里的旧程序仍完整可用
            foreach (var name in next.Files.Keys.OrderBy(name => name.Equals(ExeName, StringComparison.OrdinalIgnoreCase)))
            {
                var destination = SafePath(job.Target, name);
                var existed = File.Exists(destination);
                Place(SafePath(job.Staged, name), destination);
                if (!existed) created.Add(name);
            }
            foreach (var name in stale) Remove(SafePath(job.Target, name));
            Place(Path.Combine(job.Staged, ManifestName), Path.Combine(job.Target, ManifestName));
            Log(job, $"已安装 {next.Files.Count} 个文件，清理 {stale.Length} 个旧文件");
            return null;
        }
        catch (Exception failure)
        {
            Log(job, "替换文件失败，开始还原：" + failure);
            foreach (var name in created) try { Remove(SafePath(job.Target, name)); } catch { }
            foreach (var name in backedUp) try { Place(SafePath(job.Backup, name), SafePath(job.Target, name)); } catch (Exception restore) { Log(job, "还原失败：" + name + " " + restore.Message); }
            return "替换文件失败（" + failure.Message + "），已还原原版本";
        }
    }

    // Place 覆盖一个文件；文件正被占用时先把旧文件改名（Windows 允许给运行中的程序改名）再放新文件，仍失败就稍等重试
    private static void Place(string source, string destination)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                if (File.Exists(destination)) File.SetAttributes(destination, FileAttributes.Normal);
                File.Copy(source, destination, true);
                return;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                try
                {
                    if (File.Exists(destination)) File.Move(destination, destination + ".updold-" + DateTime.UtcNow.Ticks);
                    File.Copy(source, destination, false);
                    return;
                }
                catch (Exception) when (attempt < 40) { Thread.Sleep(500); }
            }
        }
    }

    private static void Remove(string path)
    {
        if (!File.Exists(path)) return;
        try { File.SetAttributes(path, FileAttributes.Normal); File.Delete(path); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { try { File.Move(path, path + ".updold-" + DateTime.UtcNow.Ticks); } catch { } }
    }

    private static void Relaunch(Job job)
    {
        var start = new ProcessStartInfo(Path.Combine(job.Target, ExeName)) { UseShellExecute = false, WorkingDirectory = job.Target };
        foreach (var arg in job.Args) start.ArgumentList.Add(arg);
        try { Process.Start(start)?.Dispose(); Log(job, "已重新启动"); } catch (Exception error) { Log(job, "重新启动失败：" + error.Message); }
    }

    private static bool WaitForExit(int pid, TimeSpan timeout)
    {
        try { using var process = Process.GetProcessById(pid); return process.WaitForExit(timeout); }
        catch (ArgumentException) { return true; }   // 进程已经不在了
    }

    private static bool CanWrite(string directory)
    {
        try
        {
            var probe = Path.Combine(directory, ".update-probe-" + Guid.NewGuid().ToString("N"));
            File.WriteAllText(probe, "");
            File.Delete(probe);
            return true;
        }
        catch { return false; }
    }

    private static void Log(Job job, string text)
    {
        try { Directory.CreateDirectory(Path.GetDirectoryName(job.Log)!); File.AppendAllText(job.Log, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {text}{Environment.NewLine}"); } catch { }
    }

    // ReadFiles 读取目录里的 app-files.json；不存在或格式不对时返回 null
    public static AppFiles? ReadFiles(string directory)
    {
        try
        {
            if (JsonNode.Parse(File.ReadAllText(Path.Combine(directory, ManifestName))) is not JsonObject value) return null;
            if (value["app"]?.GetValue<string>() != "FloWord" || !Version.TryParse(value["version"]?.GetValue<string>(), out var version) || value["files"] is not JsonObject files) return null;
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var (name, hash) in files)
            {
                if (name.Equals(ManifestName, StringComparison.OrdinalIgnoreCase)) continue;
                SafePath(directory, name);   // 路径不合规时直接判清单无效
                map[name] = hash?.GetValue<string>() ?? "";
            }
            return map.ContainsKey(ExeName) ? new AppFiles("FloWord", version, map) : null;
        }
        catch { return null; }
    }

    // SafePath 把清单里的相对路径（/ 分隔）拼到 root 下，拒绝绝对路径、..、非法字符与链接
    public static string SafePath(string root, string relative)
    {
        var path = Path.GetFullPath(root);
        foreach (var part in relative.Split('/'))
        {
            if (part is "" or "." or ".." || part.Contains('\\') || part.Contains(':') || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                throw new IOException("安装包文件路径无效：" + relative);
            path = Path.Combine(path, part);
            if (Path.Exists(path) && File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) throw new IOException("安装目录里不能有链接：" + relative);
        }
        return path;
    }

    public static bool Matches(string path, string hash)
    {
        if (!File.Exists(path)) return false;
        using var stream = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(stream)).Equals(hash, StringComparison.OrdinalIgnoreCase);
    }
}
