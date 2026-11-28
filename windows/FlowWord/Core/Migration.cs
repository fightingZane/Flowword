using System.Text.Json.Nodes;

namespace FlowWord.Core;

// Migration 把旧版 Electron 桌面导出的完整数据（词本、复习、个人反馈、学习记录、模型配置与设置）写入原生版
// 导出文件由迁移脚本生成在本应用数据目录，导入成功后删除，避免留下含密钥的明文文件
internal static class Migration
{
    public static async Task RunPending()
    {
        if (!File.Exists(AppPaths.MigrationFile)) return;
        try
        {
            var data = JsonNode.Parse(await File.ReadAllTextAsync(AppPaths.MigrationFile)) as JsonObject ?? throw new InvalidOperationException("迁移文件格式无效");
            if (data["settings"] is JsonObject settings)
            {
                var patch = new JsonObject();
                foreach (var (key, value) in settings) if (key.StartsWith("flowword.") || key is "desktopShortcuts" or "shortcut" or "authorizedOrigins" or "desktopBall" or "desktopCapture") patch[key] = value?.DeepClone();
                await App.Settings.Merge(patch);
            }
            var result = data["databases"] is JsonObject databases ? await App.Engine.Send(new JsonObject { ["type"] = "DESKTOP_IDB_RESTORE", ["databases"] = databases.DeepClone() }, null, 300) : new JsonObject { ["ok"] = true, ["records"] = 0 };
            if (result["ok"]?.GetValue<bool>() != true) throw new InvalidOperationException(result["error"]?.ToString() ?? "写入失败");
            File.Delete(AppPaths.MigrationFile);
            App.Hotkeys.UnregisterAll(); App.Hotkeys.RegisterAll();
            App.Shell?.Notice($"已从旧版桌面迁移 {result["records"]} 条数据（词本、复习记录、设置与模型配置）", false);
        }
        catch (Exception error) { App.Shell?.Notice("旧版数据迁移未完成：" + error.Message + "。迁移文件保留在数据目录，可重启再试", true); App.Log(error); }
    }
}
