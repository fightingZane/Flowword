namespace FlowWord.Core;

// AppPaths 集中管理原生版用到的目录：随程序的网页资源、用户数据与 WebView2 资料
internal static class AppPaths
{
    public static string AppDir { get; } = AppContext.BaseDirectory;
    public static string WebDir { get; } = Path.Combine(AppContext.BaseDirectory, "web");
    // 数据目录可用环境变量 FLOWWORD_NATIVE_DATA 指定（自动化测试用），默认在本机应用数据目录，不随程序文件移动
    public static string DataDir { get; } = Environment.GetEnvironmentVariable("FLOWWORD_NATIVE_DATA") is { Length: > 0 } custom ? custom : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FlowWord", "App");
    public static string WebViewData => Path.Combine(DataDir, "WebView2");
    public static string SettingsFile => Path.Combine(DataDir, "settings.json");
    public static string MigrationFile => Path.Combine(DataDir, "migration-pending.json");

    // Ensure 创建数据目录，首次启动时调用
    public static void Ensure() { Directory.CreateDirectory(DataDir); Directory.CreateDirectory(WebViewData); }
}
