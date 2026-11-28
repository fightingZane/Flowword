using System.Runtime.InteropServices;
using Windows.ApplicationModel.DataTransfer;

namespace FlowWord.Core;

// ClipboardGrab 是读不到选区时的后备取词：先完整备份剪贴板，模拟一次 Ctrl+C 读出选中文字，再把原来的剪贴板内容放回去。
// 终端、桌面、资源管理器、按住修饰键时不做；剪贴板里有无法完整备份的内容（如超大数据）时也不做，保证不弄丢用户复制的东西
internal static class ClipboardGrab
{
    private static readonly string[] Excluded = ["ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "mintty", "PuTTY", "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "CabinetWClass", "ExploreWClass", "VirtualConsoleClass"];
    private const uint CF_UNICODETEXT = 13;
    private static readonly SemaphoreSlim gate = new(1, 1);
    private static uint ownSequence;

    [DllImport("user32.dll")] private static extern IntPtr GetClipboardOwner();
    public static bool IgnoreNotification => gate.CurrentCount == 0 || Win32.GetClipboardSequenceNumber() == ownSequence || Win32.IsOwn(GetClipboardOwner());

    // WriteText 写入本次用户操作的结果，标记为 FlowWord 自己的写入以免触发监听
    public static void WriteText(string text)
    {
        var package = new DataPackage(); package.SetText(text); Clipboard.SetContent(package);
        ownSequence = Win32.GetClipboardSequenceNumber();
    }

    // Allowed 判断 hwnd 这个窗口能否用模拟复制取词
    public static bool Allowed(IntPtr hwnd) => hwnd != IntPtr.Zero && !Win32.IsOwn(hwnd) && !Excluded.Contains(Win32.ClassOf(hwnd));

    // CopySelection 模拟复制读取 hwnd 里选中的文字，读不到返回 null；结束后恢复原剪贴板
    public static async Task<string?> CopySelection(IntPtr hwnd)
    {
        if (!Allowed(hwnd) || !await gate.WaitAsync(0)) return null;
        try
        {
            // 等用户松开 Shift / Alt / Win，避免 Ctrl+Shift+C 之类组合触发别的功能
            for (var i = 0; i < 40 && (Win32.KeyDown(Win32.VK_SHIFT) || Win32.KeyDown(Win32.VK_MENU) || Win32.KeyDown(Win32.VK_LWIN) || Win32.KeyDown(Win32.VK_RWIN) || Win32.KeyDown(Win32.VK_CONTROL)); i++) await Task.Delay(20);
            if (Win32.KeyDown(Win32.VK_SHIFT) || Win32.KeyDown(Win32.VK_MENU) || Win32.KeyDown(Win32.VK_LWIN) || Win32.KeyDown(Win32.VK_RWIN)) return null;
            if (Win32.GetForegroundWindow() != hwnd) return null;
            var snapshot = await Task.Run(Snapshot); if (snapshot is null) return null;
            var before = Win32.GetClipboardSequenceNumber();
            Win32.PressKeys(Win32.VK_CONTROL, 0x43);
            uint copied = before;
            for (var i = 0; i < 25 && copied == before; i++) { await Task.Delay(20); copied = Win32.GetClipboardSequenceNumber(); }
            if (copied == before) return null;
            await Task.Delay(40);
            if (Win32.GetClipboardSequenceNumber() != copied) return null;
            var text = await Task.Run(ReadText);
            await Task.Run(() => Restore(snapshot, copied));
            return string.IsNullOrWhiteSpace(text) ? null : text;
        }
        catch (Exception error) { App.Log(error); return null; }
        finally { gate.Release(); }
    }

    private static bool Open(IntPtr owner = default) { for (var i = 0; i < 20; i++) { if (Win32.OpenClipboard(owner)) return true; Thread.Sleep(10); } return false; }

    // Snapshot 备份剪贴板里所有基于内存块的格式；遇到只能用图形句柄保存的格式或总量超过 32MB 时返回 null（放弃后备取词）
    private static List<(uint Format, byte[] Data)>? Snapshot()
    {
        if (!Open()) return null;
        try
        {
            var output = new List<(uint, byte[])>(); long total = 0; uint format = 0;
            while ((format = Win32.EnumClipboardFormats(format)) != 0)
            {
                if (format is 2 or 3 or 9 or 14 or 0x80 or 0x82 or 0x83 or 0x8E || format is >= 0x300 and <= 0x3FF) continue;   // 位图 / 元文件等图形句柄由系统从 DIB 等格式自动合成
                var handle = Win32.GetClipboardData(format); if (handle == IntPtr.Zero) continue;
                var size = (long)Win32.GlobalSize(handle); if (size <= 0) continue;
                total += size; if (total > 32 * 1024 * 1024) return null;
                var pointer = Win32.GlobalLock(handle); if (pointer == IntPtr.Zero) continue;
                var bytes = new byte[size]; Marshal.Copy(pointer, bytes, 0, (int)size); Win32.GlobalUnlock(handle);
                output.Add((format, bytes));
            }
            return output;
        }
        finally { Win32.CloseClipboard(); }
    }

    private static string? ReadText()
    {
        if (!Open()) return null;
        try
        {
            var handle = Win32.GetClipboardData(CF_UNICODETEXT); if (handle == IntPtr.Zero) return null;
            var pointer = Win32.GlobalLock(handle); if (pointer == IntPtr.Zero) return null;
            try { return Marshal.PtrToStringUni(pointer); } finally { Win32.GlobalUnlock(handle); }
        }
        finally { Win32.CloseClipboard(); }
    }

    // Restore 放回备份；同时标记「不记入剪贴板历史」，避免 Win+V 历史里多出重复项
    private static void Restore(List<(uint Format, byte[] Data)> snapshot, uint copied)
    {
        if (!Open(App.Host.Handle)) return;
        try
        {
            if (Win32.GetClipboardSequenceNumber() != copied) return;
            Win32.EmptyClipboard();
            foreach (var (format, data) in snapshot) SetBytes(format, data);
            SetBytes(Win32.RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing"), new byte[4]);
            SetBytes(Win32.RegisterClipboardFormat("CanIncludeInClipboardHistory"), new byte[4]);
        }
        finally { Win32.CloseClipboard(); if (Win32.IsOwn(GetClipboardOwner())) ownSequence = Win32.GetClipboardSequenceNumber(); }
    }

    private static void SetBytes(uint format, byte[] data)
    {
        var handle = Win32.GlobalAlloc(0x0002, (UIntPtr)Math.Max(1, data.Length)); if (handle == IntPtr.Zero) return;
        var pointer = Win32.GlobalLock(handle); Marshal.Copy(data, 0, pointer, data.Length); Win32.GlobalUnlock(handle);
        Win32.SetClipboardData(format, handle);
    }
}
