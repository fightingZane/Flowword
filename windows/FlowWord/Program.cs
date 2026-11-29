using FlowWord.Core;

namespace FlowWord;

// Program 替代 WinUI 自动生成的入口：
// 浏览器通过原生消息启动（命令行带 --bridge 或 chrome-extension://...）时直接跑纯标准输入输出转发，不启动 WinUI 界面；
// 正常启动时按 WinUI 3 标准初始化流程进入 App
public static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (BrowserBridge.IsBridgeInvocation(args))
            return BrowserBridge.RunHost();

        // 安装更新：新版本从暂存目录以 --apply-update 运行，等旧版本退出后替换文件，不启动界面
        if (args.Length > 0 && args[0] == Updater.Argument)
            return Updater.Run(args);
        // 正在替换文件时又被打开：等安装结束后用新文件重新启动，避免占住正在被替换的程序文件
        if (Updater.InProgress(AppPaths.InstanceScope))
            return Updater.WaitThenRelaunch(AppPaths.InstanceScope, args);

        WinRT.ComWrappersSupport.InitializeComWrappers();
        Microsoft.UI.Xaml.Application.Start(_ =>
        {
            var context = new Microsoft.UI.Dispatching.DispatcherQueueSynchronizationContext(
                Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread());
            SynchronizationContext.SetSynchronizationContext(context);
            new App();
        });
        return 0;
    }
}
