using System.Text.Json.Nodes;

namespace FlowWord.Core;

// HotkeyManager 管理系统级快捷键，与 Electron 版共用 desktopShortcuts 配置
internal sealed class HotkeyManager
{
    public static readonly (string Action, string Fallback)[] Actions = [("capture", "Control+Alt+F9"), ("toggle-playback", "Control+Alt+F8"), ("repeat-sentence", "Control+Alt+F7"), ("translate-clipboard", "Control+Alt+F10"), ("silent-ocr", "Control+Alt+F11")];
    private readonly Dictionary<string, int> ids = new();
    public Dictionary<string, string> Current { get; } = new();
    public string Errors { get; private set; } = "";
    public event Action? Changed;   // 快捷键注册完成或被用户修改后触发，界面上的键帽据此刷新

    public string Shortcut(string action) => Current.TryGetValue(action, out var value) ? value : Actions.First(item => item.Action == action).Fallback;

    // RegisterAll 启动时按保存的组合注册，失败的记在 Errors 里给设置页提示
    public void RegisterAll()
    {
        var saved = App.Settings.Get("desktopShortcuts") as JsonObject;
        var errors = new List<string>();
        foreach (var (action, fallback) in Actions)
        {
            var shortcut = saved?[action]?.ToString() ?? (action == "capture" ? App.Settings.Text("shortcut") : null) ?? fallback;
            var id = App.Host.RegisterHotkey(shortcut, () => Run(action));
            if (id == 0 && shortcut != fallback) { shortcut = fallback; id = App.Host.RegisterHotkey(shortcut, () => Run(action)); }
            if (id == 0) errors.Add(shortcut);
            ids[action] = id; Current[action] = shortcut;
        }
        Errors = errors.Count > 0 ? "这些快捷键已被其他软件占用：" + string.Join("、", errors) : "";
        Changed?.Invoke();
    }

    // Change 把 action 改成 shortcut；新组合注册成功才替换旧组合并保存，失败时抛出原因
    public async Task<string> Change(string action, string shortcut)
    {
        if (!Actions.Any(item => item.Action == action) || shortcut.Length > 100) throw new InvalidOperationException("快捷键格式无效");
        if (!Hotkeys.TryParse(shortcut, out _, out _)) throw new InvalidOperationException("请使用含 Ctrl 或 Alt 的组合键，避免影响正常输入");
        if (Current.TryGetValue(action, out var old) && old == shortcut && ids.GetValueOrDefault(action) != 0) return shortcut;
        var previous = ids.GetValueOrDefault(action);
        if (previous != 0) App.Host.UnregisterHotkey(previous);
        var id = App.Host.RegisterHotkey(shortcut, () => Run(action));
        if (id == 0) { if (old is not null) ids[action] = App.Host.RegisterHotkey(old, () => Run(action)); throw new InvalidOperationException("这个组合已被其他软件占用，请换一个"); }
        ids[action] = id; Current[action] = shortcut;
        var all = App.Settings.Get("desktopShortcuts") as JsonObject ?? new JsonObject(); all[action] = shortcut;
        await App.Settings.Merge(new JsonObject { ["desktopShortcuts"] = all, ["shortcut"] = Current["capture"] });
        Changed?.Invoke();
        return shortcut;
    }

    // Run 执行快捷键：框选翻译；暂停 / 重听在学习浏览器处于前台时交给它，否则控制系统里正在播放的视频（任何播放器、网页）
    private static void Run(string action)
    {
        if (action == "capture") { _ = App.Capture.Start(); return; }
        if (action == "translate-clipboard") { _ = UI.ClipboardTools.Translate(); return; }
        if (action == "silent-ocr") { _ = UI.ClipboardTools.Recognize(); return; }
        if (App.Shell?.BrowserFocused == true) { App.Shell.SendToBrowser(new JsonObject { ["type"] = "FLOWWORD_COMMAND", ["command"] = action }); return; }
        if (action == "toggle-playback") _ = App.Subtitles.TogglePlayback(); else _ = App.Subtitles.RepeatSentence();
    }

    public void UnregisterAll() { foreach (var id in ids.Values) App.Host.UnregisterHotkey(id); ids.Clear(); }
}
