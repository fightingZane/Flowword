using System.Runtime.InteropServices;
using Microsoft.UI.Dispatching;

namespace FlowWord.Core;

// InputWatcher 在专用线程上挂系统低级鼠标钩子并跟踪前台窗口，事件都转到界面线程触发：
// 按下 / 松开（带拖动距离与双击判断）、鼠标停住、移动（节流）、滚轮、前台窗口切换。只看鼠标，不监听键盘输入
internal static class InputWatcher
{
    public static event Action<Win32.POINT>? LeftDown;
    public static event Action<Win32.POINT>? OtherDown;
    public static event Action<Gesture>? LeftUp;
    public static event Action<Win32.POINT>? Rest;
    public static event Action<Win32.POINT>? Moved;
    public static event Action? Wheel;
    public static event Action<IntPtr>? Foreground;

    // LastExternal 最近一次处于前台的非 FlowWord 窗口，例如正在播放视频的浏览器或播放器
    public static IntPtr LastExternal { get; private set; }
    public static int RestDelay { get; set; } = 320;
    public static bool Running => thread is not null;

    public readonly record struct Gesture(Win32.POINT Down, Win32.POINT Up, bool Dragged, int Clicks, bool TextCursor, long DurationMs);

    private static DispatcherQueue? ui;
    private static Thread? thread;
    private static Win32.HookProc? mouseProc;
    private static Win32.WinEventProc? foregroundProc;
    private static Timer? restTimer;
    private static Win32.POINT last, downPoint, previousDown;
    private static long downAt, previousUpAt, lastMoveSent;
    private static int clicks;
    private static bool leftDown, downOnText;
    private static bool syntheticOnly;

    public static void Start(DispatcherQueue dispatcher)
    {
        if (thread is not null) return;
        ui = dispatcher;
        syntheticOnly = TestHooks.Enabled && Environment.GetEnvironmentVariable("FLOWWORD_NATIVE_SYNTHETIC_INPUT") == "1";
        LastExternal = Win32.IsOwn(Win32.GetForegroundWindow()) ? IntPtr.Zero : Win32.GetForegroundWindow();
        restTimer = new Timer(_ => { var point = last; if (!leftDown && !Win32.KeyDown(Win32.VK_LBUTTON) && !Win32.KeyDown(Win32.VK_RBUTTON)) Post(() => Rest?.Invoke(point)); });
        thread = new Thread(Loop) { IsBackground = true, Name = "FlowWord input" };
        thread.Start();
    }

    private static void Loop()
    {
        mouseProc = MouseHook; foregroundProc = OnForeground;
        var hook = Win32.SetWindowsHookEx(Win32.WH_MOUSE_LL, mouseProc, Win32.GetModuleHandle(null), 0);
        var events = Win32.SetWinEventHook(Win32.EVENT_SYSTEM_FOREGROUND, Win32.EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, foregroundProc, 0, 0, Win32.WINEVENT_OUTOFCONTEXT);
        App.Trace(hook == IntPtr.Zero ? "input hook failed " + Marshal.GetLastWin32Error() : "input hook ready");
        while (Win32.GetMessage(out var message, IntPtr.Zero, 0, 0) > 0) { Win32.TranslateMessage(ref message); Win32.DispatchMessage(ref message); }
        Win32.UnhookWindowsHookEx(hook);
    }

    private static void Post(Action action) => ui?.TryEnqueue(() => { try { action(); } catch (Exception error) { App.Log(error); } });

    // MouseHook 必须立刻返回，只记录坐标并把事件转给界面线程
    private static IntPtr MouseHook(int code, IntPtr wParam, IntPtr lParam)
    {
        if (code >= 0 && !syntheticOnly)
        {
            var data = Marshal.PtrToStructure<Win32.MSLLHOOKSTRUCT>(lParam);
            var point = data.pt; var message = wParam.ToInt32(); var now = Environment.TickCount64;
            switch (message)
            {
                case Win32.WM_MOUSEMOVE:
                    last = point; restTimer?.Change(RestDelay, Timeout.Infinite);
                    if (now - lastMoveSent >= 30) { lastMoveSent = now; Post(() => Moved?.Invoke(point)); }
                    break;
                case Win32.WM_LBUTTONDOWN:
                {
                    leftDown = true; restTimer?.Change(Timeout.Infinite, Timeout.Infinite);
                    var near = Math.Abs(point.X - previousDown.X) <= 4 && Math.Abs(point.Y - previousDown.Y) <= 4;
                    clicks = near && now - previousUpAt <= Win32.GetDoubleClickTime() ? clicks + 1 : 1;
                    downPoint = point; previousDown = point; downAt = now; downOnText = Win32.IsTextCursor();
                    Post(() => LeftDown?.Invoke(point));
                    break;
                }
                case Win32.WM_LBUTTONUP:
                {
                    leftDown = false; previousUpAt = now;
                    var dragged = Math.Abs(point.X - downPoint.X) + Math.Abs(point.Y - downPoint.Y) >= 6;
                    var gesture = new Gesture(downPoint, point, dragged, dragged ? 1 : clicks, downOnText || Win32.IsTextCursor(), now - downAt);
                    Post(() => LeftUp?.Invoke(gesture));
                    break;
                }
                case Win32.WM_RBUTTONDOWN or Win32.WM_MBUTTONDOWN:
                    restTimer?.Change(Timeout.Infinite, Timeout.Infinite);
                    Post(() => OtherDown?.Invoke(point));
                    break;
                case Win32.WM_MOUSEWHEEL or Win32.WM_MOUSEHWHEEL:
                    restTimer?.Change(Timeout.Infinite, Timeout.Infinite);
                    Post(() => Wheel?.Invoke());
                    break;
            }
        }
        return Win32.CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
    }

    private static void OnForeground(IntPtr hook, uint type, IntPtr hwnd, int idObject, int idChild, uint threadId, uint time)
    {
        if (hwnd != IntPtr.Zero && !Win32.IsOwn(hwnd)) LastExternal = hwnd;
        Post(() => Foreground?.Invoke(hwnd));
    }

    // SetRestForTest 自动化测试用：直接触发一次「鼠标停在 point」
    public static void SimulateRest(Win32.POINT point) => Post(() => Rest?.Invoke(point));
    public static void SimulateUp(Gesture gesture) => Post(() => LeftUp?.Invoke(gesture));
}
