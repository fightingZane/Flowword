using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Windows.UI.ViewManagement;

namespace FlowWord;

// Theme 读取 Windows 的明暗与强调色，并把用户在设置里选的主题应用到各窗口
internal static class Theme
{
    private static readonly UISettings settings = new();

    public static bool IsDark()
    {
        var background = settings.GetColorValue(UIColorType.Background);
        return background.R + background.G + background.B < 384;
    }

    public static string AccentHex() { var color = settings.GetColorValue(UIColorType.Accent); return $"#{color.R:X2}{color.G:X2}{color.B:X2}"; }

    // Requested 用户选择的主题：system / light / dark
    public static ElementTheme Requested => App.Settings.Text("native.theme") switch { "light" => ElementTheme.Light, "dark" => ElementTheme.Dark, _ => ElementTheme.Default };

    // EffectiveDark 当前实际是否深色：用户选了深色 / 浅色就按选的，跟随系统时看 Windows 设置
    public static bool EffectiveDark => Requested switch { ElementTheme.Dark => true, ElementTheme.Light => false, _ => IsDark() };

    // Saved 启动时直接读设置文件里的主题（此时设置还没加载），给 App 构造函数定应用主题用；跟随系统时返回 null
    public static ApplicationTheme? Saved()
    {
        try
        {
            if (!File.Exists(Core.AppPaths.SettingsFile)) return null;
            return JsonNode.Parse(File.ReadAllText(Core.AppPaths.SettingsFile))?["native.theme"]?.ToString() switch { "dark" => ApplicationTheme.Dark, "light" => ApplicationTheme.Light, _ => null };
        }
        catch { return null; }
    }

    // Changed 运行中切换主题时通知浮动窗口与主窗口刷新取色
    public static event Action? Changed;
    public static void NotifyChanged() => Changed?.Invoke();

    // Apply 把主题应用到 root 元素
    public static void Apply(FrameworkElement? root) { if (root is not null) root.RequestedTheme = Requested; }
}
