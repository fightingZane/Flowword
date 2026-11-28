using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace FlowWord.Core;

// ExtensionSync 校验安装包，只更新 FloWord 管理的解压扩展目录
internal static class ExtensionSync
{
    private static readonly object sync = new();
    internal static string ManagedPath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FlowWord", "ChromeExtension");
    internal static bool Available => File.Exists(Path.Combine(AppPaths.AppDir, "extension-index.json"));

    // Prepare 同步随程序提供的扩展，现有版本相同或更新时保留原文件
    internal static string Prepare() { lock (sync) return SyncBundle(AppPaths.AppDir, ManagedPath); }

    // SyncBundle 先校验安装包，再备份旧程序文件，最后原子替换 manifest
    internal static string SyncBundle(string bundle, string destination)
    {
        var index = JsonNode.Parse(File.ReadAllText(Path.Combine(bundle, "extension-index.json"))) as JsonObject ?? throw new IOException("缺少扩展校验清单");
        var version = index["version"]?.ToString() ?? "";
        var files = index["files"] as JsonObject ?? throw new IOException("扩展校验清单缺少文件");
        if (!Version.TryParse(version, out var offered) || !files.ContainsKey("manifest.json") || !files.ContainsKey("content-scripts/flowword.js"))
            throw new IOException("扩展校验清单无效");
        var source = Path.Combine(bundle, "extension");
        var manifest = JsonNode.Parse(File.ReadAllText(SafePath(source, "manifest.json"))) as JsonObject;
        if (!IsFloWord(manifest) || manifest?["version"]?.ToString() != version) throw new IOException("扩展安装包清单不一致");
        var manifestPath = SafePath(destination, "manifest.json");
        string? backup = null;
        if (File.Exists(manifestPath))
        {
            var current = JsonNode.Parse(File.ReadAllText(manifestPath)) as JsonObject;
            if (!IsFloWord(current) || !Version.TryParse(current?["version"]?.ToString(), out var installed))
                throw new IOException("扩展目录包含其他程序，请核对路径");
            if (installed >= offered) return installed.ToString();
            backup = destination + ".managed-backup-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmssffff");
        }
        var verified = files.Select(item => (Name: item.Key, Path: SafePath(source, item.Key), Hash: item.Value?.ToString() ?? "")).ToArray();
        foreach (var item in verified)
            if (!Matches(item.Path, item.Hash)) throw new IOException($"安装包校验失败：{item.Name}");
        if (backup is not null) CopyTree(destination, backup);
        try
        {
            foreach (var item in verified.OrderBy(item => item.Name == "manifest.json"))
                ReplaceFile(item.Path, SafePath(destination, item.Name), item.Hash);
        }
        catch
        {
            if (backup is not null) CopyTree(backup, destination);
            throw;
        }
        if (backup is not null)
        {
            var parent = Path.GetDirectoryName(destination)!;
            foreach (var old in Directory.GetDirectories(parent, Path.GetFileName(destination) + ".managed-backup-*").OrderDescending().Skip(2))
                if (!IsLink(old)) try { Directory.Delete(old, recursive: true); } catch (IOException) { }
        }
        return version;
    }

    private static bool IsFloWord(JsonObject? manifest)
    {
        var name = manifest?["name"]?.ToString() ?? "";
        return manifest?["key"] is null && (name.StartsWith("FloWord", StringComparison.OrdinalIgnoreCase) || name.StartsWith("FlowWord", StringComparison.OrdinalIgnoreCase));
    }

    private static string SafePath(string root, string relative)
    {
        var path = Path.GetFullPath(root);
        for (var directory = new DirectoryInfo(path); directory is not null; directory = directory.Parent)
            if (IsLink(directory.FullName)) throw new IOException("扩展目录不能是链接");
        var parts = relative.Split('/');
        foreach (var part in parts)
        {
            if (part is "" or "." or ".." || part.Contains('\\') || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                throw new IOException("扩展文件路径无效");
            path = Path.Combine(path, part);
            if (IsLink(path)) throw new IOException("扩展文件不能是链接");
        }
        return path;
    }

    private static bool IsLink(string path) => Path.Exists(path) && File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint);
    private static bool Matches(string path, string hash)
    {
        if (!File.Exists(path)) return false;
        using var stream = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(stream)).Equals(hash, StringComparison.OrdinalIgnoreCase);
    }

    private static void ReplaceFile(string source, string destination, string? hash)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
        var temporary = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.Copy(source, temporary);
            if (hash is not null && !Matches(temporary, hash)) throw new IOException("扩展文件写入校验失败");
            File.Move(temporary, destination, true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    private static void CopyTree(string source, string destination)
    {
        var options = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint };
        foreach (var file in Directory.EnumerateFiles(source, "*", options).OrderBy(file => Path.GetFileName(file) == "manifest.json"))
            ReplaceFile(file, SafePath(destination, Path.GetRelativePath(source, file).Replace('\\', '/')), null);
    }
}
