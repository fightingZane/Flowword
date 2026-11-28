using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using FlowWord.Core;
using Microsoft.UI.Dispatching;

namespace FlowWord.UI;

// BallWindow 桌面悬浮球：原生逐像素透明分层窗口（UpdateLayeredWindow + 4×4 超采样抗锯齿），无任何方框、白边或锯齿。
// 支持「磁吸微倾」光标悬停动效（跟随光标 3D 视差微倾 + 光斑追踪 + 弹性微放大，系统关闭动画时自动停用）。
// 左键：暂停正在播放的视频并翻译这一句字幕，再点继续播放；右键：快捷菜单；拖动：移动，松手弹性吸边
internal sealed class BallWindow
{
    private const int OrbSize = 54;
    private const int Pad = 11;   // 透明边距，同时容纳柔和投影、悬停放大与 ±3.5px 磁吸偏移而不裁切
    private const int CanvasSize = OrbSize + Pad * 2;

    private readonly IntPtr hwnd;
    private readonly DispatcherQueue dispatcher;
    private readonly Win32.WndProc procedure;   // 常驻引用，防止 Win32 回调委托被回收
    private readonly DispatcherQueueTimer snapTimer;
    private readonly DispatcherQueueTimer busyTimer;
    private readonly DispatcherQueueTimer hoverTimer;
    private readonly DispatcherQueueTimer actionTimer;
    private SubtitleController.ClickAction clickAction = SubtitleController.ClickAction.Translate;
    private bool checkingAction, capturing;
    private BallHint? hint;

    private Win32.POINT pressedAt;
    private Win32.RECT startRect;
    private bool down, dragging, animating, disposed, trackingHover;
    private DateTime lastMove;
    private double scale = 1.0;
    private double busyAngle;
    private double targetHover, curHover;
    private double targetNx, curNx, targetNy, curNy;

    public string State { get; private set; } = "idle";
    public bool Visible => !disposed && Win32.IsWindowVisible(hwnd);
    internal IntPtr Handle => hwnd;
    internal bool Hovering => targetHover > 0.5;

    public Win32.RECT Bounds
    {
        get
        {
            if (disposed) return new Win32.RECT();
            Win32.GetWindowRect(hwnd, out var rect);
            var pad = PadPx;
            return new Win32.RECT { Left = rect.Left + pad, Top = rect.Top + pad, Right = rect.Right - pad, Bottom = rect.Bottom - pad };
        }
    }

    public Win32.POINT Center
    {
        get
        {
            var rect = Bounds;
            return new Win32.POINT { X = rect.Left + rect.Width / 2, Y = rect.Top + rect.Height / 2 };
        }
    }

    private int OrbPx => (int)Math.Round(OrbSize * scale);
    private int PadPx => (int)Math.Round(Pad * scale);
    private int CanvasPx => OrbPx + PadPx * 2;
    private static JsonObject BallOptions => App.Settings.Get("desktopBall") as JsonObject ?? new JsonObject();
    private static bool Locked => BallOptions["locked"]?.GetValue<bool>() == true;
    private static bool Snap => BallOptions["snap"]?.GetValue<bool>() != false;

    public BallWindow()
    {
        dispatcher = DispatcherQueue.GetForCurrentThread();
        procedure = WndProc;
        var instance = Win32.GetModuleHandle(null);
        var cls = new Win32.WNDCLASSEX
        {
            cbSize = Marshal.SizeOf<Win32.WNDCLASSEX>(),
            lpfnWndProc = procedure,
            hInstance = instance,
            lpszClassName = "FloWordBallWindow",
        };
        Win32.RegisterClassEx(ref cls);

        const int exStyle = Win32.WS_EX_LAYERED | Win32.WS_EX_TOOLWINDOW | Win32.WS_EX_TOPMOST | Win32.WS_EX_NOACTIVATE;
        hwnd = Win32.CreateWindowEx(exStyle, "FloWordBallWindow", "FloWord 悬浮球", Win32.WS_POPUP, 0, 0, CanvasSize, CanvasSize, IntPtr.Zero, IntPtr.Zero, instance, IntPtr.Zero);

        snapTimer = dispatcher.CreateTimer();
        snapTimer.Interval = TimeSpan.FromMilliseconds(220);
        snapTimer.IsRepeating = false;
        snapTimer.Tick += (_, _) => { if ((DateTime.Now - lastMove).TotalMilliseconds >= 200 && !animating && !dragging) _ = AfterMove(); };

        busyTimer = dispatcher.CreateTimer();
        busyTimer.Interval = TimeSpan.FromMilliseconds(33);
        busyTimer.IsRepeating = true;
        busyTimer.Tick += (_, _) =>
        {
            if (State != "busy") { busyTimer.Stop(); return; }
            busyAngle = (busyAngle + 0.34) % (Math.PI * 2);
            Render(fast: true);
        };

        hoverTimer = dispatcher.CreateTimer();
        hoverTimer.Interval = TimeSpan.FromMilliseconds(16);
        hoverTimer.IsRepeating = true;
        hoverTimer.Tick += (_, _) => StepHover();

        actionTimer = dispatcher.CreateTimer();
        actionTimer.Interval = TimeSpan.FromSeconds(2);
        actionTimer.Tick += (_, _) => _ = RefreshAction();
        actionTimer.Start();
        InputWatcher.Foreground += window => { if (Visible) { Win32.SetTopmost(hwnd); _ = RefreshAction(); } };
        App.Capture.Closed += () => dispatcher.TryEnqueue(EndCapture);
    }

    // Place 按保存的位置或默认位置（主屏右侧偏下）显示悬浮球
    public void Place()
    {
        var saved = App.Settings.Get("desktopBallPosition");
        Win32.POINT point;
        if (saved?["x"] is not null && saved["y"] is not null)
            point = new Win32.POINT { X = (int)saved["x"]!.GetValue<double>(), Y = (int)saved["y"]!.GetValue<double>() };
        else
        {
            var (_, work, _) = Win32.CursorMonitor();
            point = new Win32.POINT { X = work.Right - 90, Y = work.Top + (int)(work.Height * 0.6) };
        }
        var (_, area, monScale) = Win32.MonitorAt(point);
        scale = monScale > 0 ? monScale : 1.0;
        var orbPx = (int)Math.Round(OrbSize * scale);
        var pad = PadPx;
        point.X = Math.Clamp(point.X, area.Left, area.Right - orbPx);
        point.Y = Math.Clamp(point.Y, area.Top, area.Bottom - orbPx);

        Win32.SetWindowPos(hwnd, Win32.HWND_TOPMOST, point.X - pad, point.Y - pad, CanvasPx, CanvasPx, Win32.SWP_NOACTIVATE);
        Render();
        ApplySettings();
    }

    // TestMove 供自动化测试验证跨显示器 DPI 缩放与吸边
    internal async Task TestMove(int x, int y)
    {
        if (disposed) return;
        var (_, _, monScale) = Win32.MonitorAt(new Win32.POINT { X = x, Y = y });
        scale = monScale > 0 ? monScale : 1.0;
        var pad = PadPx;
        Win32.SetWindowPos(hwnd, Win32.HWND_TOPMOST, x - pad, y - pad, CanvasPx, CanvasPx, Win32.SWP_NOACTIVATE);
        Render();
        await AfterMove();
    }

    // TestPointer 供自动化测试验证磁吸微倾悬停与复位渲染
    internal void TestPointer(double? nx, double? ny)
    {
        if (disposed) return;
        if (nx is null || ny is null) { ClearHover(); return; }
        var half = CanvasPx * 0.5;
        var orbR = OrbSize * scale * 0.5;
        UpdateHover((int)Math.Round(half + nx.Value * orbR), (int)Math.Round(half + ny.Value * orbR), track: false);
        StepHover();
    }

    // ApplySettings 应用显示设置
    public void ApplySettings()
    {
        if (disposed) return;
        var visible = BallOptions["visible"]?.GetValue<bool>() != false;
        if (visible)
        {
            Render();
            Win32.ShowWindow(hwnd, Win32.SW_SHOWNOACTIVATE);
            Win32.SetTopmost(hwnd);
        }
        else Win32.ShowWindow(hwnd, Win32.SW_HIDE);
    }

    // Capture 从悬浮球进入框选：框选层打开期间球显示四角框选图标，框选结束（完成或取消）后恢复 FW 标志
    internal async Task Capture()
    {
        capturing = true;
        Render();
        try { await App.Capture.Start(); }
        finally { if (!App.Capture.IsOpen) EndCapture(); }
    }

    private void EndCapture()
    {
        if (!capturing || disposed) return;
        capturing = false;
        Render();
    }

    // SetState 切换外观：idle 显示 A4 矢量标志，busy 显示加载弧，paused 显示播放图标（再点继续）
    public void SetState(string state)
    {
        if (disposed) return;
        State = state;
        if (state == "busy") { if (!busyTimer.IsRunning) busyTimer.Start(); }
        else busyTimer.Stop();
        Render();
    }

    public void Close()
    {
        if (disposed) return;
        disposed = true;
        busyTimer.Stop();
        snapTimer.Stop();
        hoverTimer.Stop();
        actionTimer.Stop();
        hint?.Hide();
        if (hwnd != IntPtr.Zero) Win32.DestroyWindow(hwnd);
    }

    // ShowQuickMenu 「没有视频时点悬浮球」设为弹出操作菜单时，点左键弹出轻量菜单
    public void ShowQuickMenu()
    {
        dispatcher.TryEnqueue(() =>
        {
            var items = new List<(int, string, bool)>
            {
                (2, "框选翻译\t" + string.Join("+", Hotkeys.Display(App.Hotkeys.Shortcut("capture"))), false),
                (19, "翻译剪贴板\t" + string.Join("+", Hotkeys.Display(App.Hotkeys.Shortcut("translate-clipboard"))), false),
                (8, "打开单词本", false),
                (0, "", false),
                (17, "视频字幕设置", false),
            };
            App.Host.ShowMenu(items, choice => _ = OnMenu(choice));
        });
    }

    private string HoverHintText()
    {
        if (State == "paused") return "点一下：继续播放";
        if (State == "busy") return "正在处理…";
        if (clickAction == SubtitleController.ClickAction.Play) return "点一下：继续播放";
        if (clickAction == SubtitleController.ClickAction.Capture)
        {
            return SubtitleController.NoVideoAction switch
            {
                "menu" => "点一下：弹出操作菜单（当前窗口没有视频）",
                "hint" => "当前窗口没有视频",
                _ => "点一下：框选翻译（当前窗口没有视频）",
            };
        }
        return "点一下：暂停并翻译这一句字幕";
    }

    // RefreshAction 记下前台窗口的播放/暂停/无视频状态，只用于悬停提示与右键菜单预告动作；图标平常保持 FW 标志
    private async Task RefreshAction()
    {
        if (checkingAction || !Visible || State != "idle") return;
        checkingAction = true;
        try
        {
            var value = await SubtitleController.PreviewClickAction();
            if (!disposed) clickAction = value;
        }
        catch (Exception error) { App.Log(error); }
        finally { checkingAction = false; }
    }

    private void StepHover()
    {
        if (disposed) { hoverTimer.Stop(); return; }
        const double ease = 0.28;
        curHover += (targetHover - curHover) * ease;
        curNx += (targetNx - curNx) * ease;
        curNy += (targetNy - curNy) * ease;
        var settled = Math.Abs(targetHover - curHover) < 0.008 && Math.Abs(targetNx - curNx) < 0.008 && Math.Abs(targetNy - curNy) < 0.008;
        if (settled)
        {
            curHover = targetHover; curNx = targetNx; curNy = targetNy;
            hoverTimer.Stop();
            Render(fast: false);   // 静止帧用 4×4 超采样收口，边缘极致锐利
            return;
        }
        Render(fast: true);
    }

    private void ClearHover()
    {
        trackingHover = false;
        targetHover = 0; targetNx = 0; targetNy = 0;
        hint?.Hide();
        if (!Motion.Enabled) { curHover = 0; curNx = 0; curNy = 0; Render(); return; }
        if (!hoverTimer.IsRunning && (curHover > 0.005 || Math.Abs(curNx) > 0.005 || Math.Abs(curNy) > 0.005)) hoverTimer.Start();
    }

    private void UpdateHover(int clientX, int clientY, bool track = true)
    {
        if (down || dragging) return;
        if (track && !trackingHover)
        {
            var tme = new Win32.TRACKMOUSEEVENT { cbSize = Marshal.SizeOf<Win32.TRACKMOUSEEVENT>(), dwFlags = Win32.TME_LEAVE, hwndTrack = hwnd };
            trackingHover = Win32.TrackMouseEvent(ref tme);
            hint ??= new BallHint();
            hint.ShowBeside(Bounds, HoverHintText());
        }
        if (!Motion.Enabled) return;
        var half = CanvasPx * 0.5;
        var orbR = OrbSize * scale * 0.5;
        var dx = (clientX - half) / orbR;
        var dy = (clientY - half) / orbR;
        var len = Math.Sqrt(dx * dx + dy * dy);
        if (len > 1.25) { ClearHover(); return; }
        if (len > 1.0) { dx /= len; dy /= len; }
        targetHover = 1.0;
        targetNx = dx;
        targetNy = dy;
        if (!hoverTimer.IsRunning) hoverTimer.Start();
    }

    private IntPtr WndProc(IntPtr handle, uint msg, IntPtr wParam, IntPtr lParam)
    {
        switch (msg)
        {
            case Win32.WM_SETCURSOR:
                Win32.SetCursor(Win32.LoadCursor(IntPtr.Zero, new IntPtr(32512)));   // IDC_ARROW
                return new IntPtr(1);

            case Win32.WM_LBUTTONDOWN:
                ClearHover();
                Win32.GetCursorPos(out pressedAt);
                Win32.GetWindowRect(hwnd, out startRect);
                down = true;
                dragging = false;
                Win32.SetCapture(hwnd);
                return IntPtr.Zero;

            case Win32.WM_MOUSEMOVE:
                if (!down)
                {
                    int mx = unchecked((short)(lParam.ToInt64() & 0xFFFF));
                    int my = unchecked((short)((lParam.ToInt64() >> 16) & 0xFFFF));
                    UpdateHover(mx, my);
                    return IntPtr.Zero;
                }
                if (Locked) return IntPtr.Zero;
                Win32.GetCursorPos(out var now);
                if (!dragging && Math.Abs(now.X - pressedAt.X) + Math.Abs(now.Y - pressedAt.Y) < 6 * scale) return IntPtr.Zero;
                dragging = true;
                Win32.SetWindowPos(hwnd, IntPtr.Zero, startRect.Left + now.X - pressedAt.X, startRect.Top + now.Y - pressedAt.Y, 0, 0, Win32.SWP_NOSIZE | Win32.SWP_NOZORDER | Win32.SWP_NOACTIVATE);
                return IntPtr.Zero;

            case Win32.WM_MOUSELEAVE:
                ClearHover();
                return IntPtr.Zero;

            case Win32.WM_LBUTTONUP:
                if (TestHooks.Enabled) App.Trace($"ball released down={down} dragging={dragging}");
                var wasDragging = dragging;
                var clicked = down && !dragging;
                down = false;
                dragging = false;
                Win32.ReleaseCapture();
                if (wasDragging) _ = AfterMove();
                else if (clicked) _ = App.Subtitles.Toggle(captureWithoutVideo: true);
                return IntPtr.Zero;

            case Win32.WM_CAPTURECHANGED:
                if (dragging) { dragging = false; down = false; _ = AfterMove(); }
                return IntPtr.Zero;

            case Win32.WM_RBUTTONUP:
                ClearHover();
                dispatcher.TryEnqueue(ShowMenu);
                return IntPtr.Zero;

            case Win32.WM_DPICHANGED:
                var dpi = wParam.ToInt32() & 0xFFFF;
                if (dpi > 0)
                {
                    scale = dpi / 96.0;
                    Render();
                    lastMove = DateTime.Now;
                    snapTimer.Start();
                }
                return IntPtr.Zero;
        }
        return Win32.DefWindowProc(handle, msg, wParam, lParam);
    }

    // ShowMenu 右键菜单（系统原生菜单，任何程序在前台时都能正常弹出和关闭）
    private void ShowMenu()
    {
        var hover = GlobalText.HoverMode;
        var pausedVideo = !App.Subtitles.IsActive && clickAction == SubtitleController.ClickAction.Play;
        var items = new List<(int, string, bool)>
        {
            (1, App.Subtitles.IsActive || pausedVideo ? "继续播放" : "暂停并翻译这一句字幕", false),
            (16, "重读本句", false),
            (2, "框选翻译\t" + string.Join("+", Hotkeys.Display(App.Hotkeys.Shortcut("capture"))), false),
            (0, "", false),
            (3, "划词翻译（任何程序里选中英文）", GlobalText.SelectionOn),
            (4, hover == "ctrl" ? "悬浮查词（按住 Ctrl）" : "悬浮查词（鼠标停在单词上）", hover != "off"),
            (13, GlobalText.Paused ? "恢复取词" : "暂停取词 1 小时", GlobalText.Paused),
            (5, "框选字幕位置…", false),
            (14, "听写模式（Windows 实时辅助字幕）", LiveCaptionMode.ManualActive),
            (0, "", false),
            (6, "打开 FloWord", false), (7, "查词与翻译", false), (8, "单词本", false), (9, "复习", false), (17, "视频字幕", false), (18, "屏幕取词", false),
            (0, "", false),
            (10, "锁定位置", Locked), (11, "设置", false), (12, "隐藏悬浮球", false),
        };
        if (pausedVideo) items.Insert(1, (20, "翻译这一句（保持暂停）", false));
        if (LiveCaptionMode.ManualActive) items.Insert(items.FindIndex(item => item.Item1 == 14) + 1, (15, "字幕条点击穿透", LiveCaptionMode.ClickThrough));
        App.Host.ShowMenu(items, choice => _ = OnMenu(choice));
    }

    private async Task OnMenu(int choice)
    {
        switch (choice)
        {
            case 1: await App.Subtitles.Toggle(); break;
            case 20: await App.Subtitles.Toggle(captureWithoutVideo: false, forceTranslate: true); break;
            case 2: await Capture(); break;
            case 3: await GlobalText.Set("selection", !GlobalText.SelectionOn); App.Host.Balloon(GlobalText.SelectionOn ? "划词翻译已开启" : "划词翻译已关闭", GlobalText.SelectionOn ? "在任何程序里选中英文，松手处会出现翻译按钮。" : "可以随时在悬浮球菜单里重新开启。"); break;
            case 4: await GlobalText.Set("hover", GlobalText.HoverMode == "off" ? "plain" : "off"); App.Host.Balloon(GlobalText.HoverMode == "off" ? "悬浮查词已关闭" : "悬浮查词已开启", GlobalText.HoverMode == "off" ? "可以随时在悬浮球菜单里重新开启。" : "鼠标在英文单词上停一下就会显示释义。"); break;
            case 5: await App.Subtitles.PickRegionFromMenu(); break;
            case 6: App.Shell?.ShowWindow(); break;
            case 7: App.Shell?.Open("lookup"); break;
            case 8: App.Shell?.Open("wordbook"); break;
            case 9: App.Shell?.Open("review"); break;
            case 10: { var value = (JsonObject)BallOptions.DeepClone(); value["locked"] = !Locked; await App.Settings.Set("desktopBall", value); break; }
            case 11: App.Shell?.Open("settings"); break;
            case 12: { var value = (JsonObject)BallOptions.DeepClone(); value["visible"] = false; await App.Settings.Set("desktopBall", value); ApplySettings(); App.Host.Balloon("悬浮球已隐藏", "可以在设置或托盘菜单里重新显示。"); break; }
            case 13: await GlobalText.Set("pausedUntil", GlobalText.Paused ? 0 : DateTimeOffset.UtcNow.AddHours(1).ToUnixTimeMilliseconds()); break;
            case 14: _ = LiveCaptionMode.Toggle(); break;
            case 15: LiveCaptionMode.ToggleClickThrough(); break;
            case 16: await App.Subtitles.RepeatSentence(); break;
            case 17: App.Shell?.Open("video"); break;
            case 18: App.Shell?.Open("screen"); break;
            case 19: await ClipboardTools.Translate(); break;
        }
    }

    // AfterMove 拖动结束后：开启吸边时弹性滑到最近的左右边缘，然后保存可见球体坐标
    private async Task AfterMove()
    {
        if (disposed) return;
        var orb = Bounds;
        var (_, work, monScale) = Win32.MonitorAt(new Win32.POINT { X = orb.Left + orb.Width / 2, Y = orb.Top + orb.Height / 2 });
        if (monScale > 0 && Math.Abs(monScale - scale) > 0.01) { scale = monScale; Render(); }
        var orbPx = (int)Math.Round(OrbSize * scale);
        var pad = PadPx;
        int targetOrbX = Math.Clamp(orb.Left, work.Left, work.Right - orbPx);
        int targetOrbY = Math.Clamp(orb.Top, work.Top, work.Bottom - orbPx);
        var margin = (int)Math.Round(6 * scale);
        if (Snap) targetOrbX = orb.Left + orbPx / 2 < work.Left + work.Width / 2 ? work.Left + margin : work.Right - orbPx - margin;

        int targetWinX = targetOrbX - pad, targetWinY = targetOrbY - pad;
        Win32.GetWindowRect(hwnd, out var rect);
        if (targetWinX != rect.Left || targetWinY != rect.Top)
        {
            animating = true;
            int fromX = rect.Left, fromY = rect.Top;
            var start = DateTime.Now;
            const double duration = 260;
            while (!disposed)
            {
                var t = Math.Min(1, (DateTime.Now - start).TotalMilliseconds / duration);
                if (!Motion.Enabled) t = 1;
                var eased = 1 + 2.4 * Math.Pow(t - 1, 3) + 1.4 * Math.Pow(t - 1, 2);
                Win32.SetWindowPos(hwnd, IntPtr.Zero, (int)Math.Round(fromX + (targetWinX - fromX) * eased), (int)Math.Round(fromY + (targetWinY - fromY) * eased), 0, 0, Win32.SWP_NOSIZE | Win32.SWP_NOZORDER | Win32.SWP_NOACTIVATE);
                if (t >= 1) break;
                await Task.Delay(15);
            }
            animating = false;
        }
        await App.Settings.Set("desktopBallPosition", new JsonObject { ["x"] = targetOrbX, ["y"] = targetOrbY });
    }

    // —— 高精度预乘 Alpha 矢量渲染：4×4 静止超采样 + 2×2 60fps 磁吸微倾与光标光斑 ——
    private static readonly (double X0, double Y0, double Dx, double Dy, double Len2, double MinX, double MaxX, double MinY, double MaxY)[] FwSegments = BuildFwSegments();
    private static readonly (double X, double Y)[] RibbonPoly = BuildRibbonPoly();

    private void Render(bool fast = false)
    {
        if (disposed || hwnd == IntPtr.Zero) return;
        var w = CanvasPx;
        var h = w;
        var pixels = new byte[w * h * 4];

        // 磁吸微倾参数：弹性放大 + 朝光标磁吸偏移 + 3D 透视微压扁 + 字标视差 + 光斑追踪
        var hv = curHover;
        var nx = curNx * hv;
        var ny = curNy * hv;
        var liftScale = 1.0 + 0.08 * hv;
        var orbR = OrbSize * scale * 0.5 * liftScale;
        var shiftPxX = nx * 3.2 * scale;
        var shiftPxY = ny * 3.2 * scale;
        var cx = w * 0.5 + shiftPxX;
        var cy = h * 0.5 + shiftPxY;
        var tiltSx = 1.0 / (1.0 - 0.045 * Math.Abs(nx));
        var tiltSy = 1.0 / (1.0 - 0.045 * Math.Abs(ny));
        var invOrb = 16.0 / orbR;
        var glyphDx = nx * 1.25;
        var glyphDy = ny * 1.25;
        var spotX = 16.0 + nx * 10.5;
        var spotY = 16.0 + ny * 10.5;
        var shadowDrop = 1.5 + 0.9 * hv;
        var shadowAlpha = 0.30 + 0.08 * hv;

        int ss = fast ? 2 : 4;
        double invSS = 1.0 / (ss * ss);
        var state = State == "idle" && capturing ? "capture" : State;
        var spin = busyAngle;

        for (int y = 0; y < h; y++)
        {
            var row = y * w * 4;
            for (int x = 0; x < w; x++)
            {
                double sumR = 0, sumG = 0, sumB = 0, sumA = 0;
                for (int sy = 0; sy < ss; sy++)
                {
                    var py = y + (sy + 0.5) / ss;
                    var rawDy = (py - cy) * invOrb;
                    var dy = rawDy * tiltSy;
                    var oy = dy + 16.0;
                    var sdy = rawDy - shadowDrop;
                    for (int sx = 0; sx < ss; sx++)
                    {
                        var px = x + (sx + 0.5) / ss;
                        var rawDx = (px - cx) * invOrb;
                        var dx = rawDx * tiltSx;
                        var ox = dx + 16.0;
                        var dist2 = dx * dx + dy * dy;

                        if (dist2 <= 256.0)
                        {
                            // 球体底色：Fluent 蓝斜向渐变 #2B88D8 -> #0B4FA3
                            var t = Math.Clamp((ox + oy) / 64.0, 0.0, 1.0);
                            double r = 43.0 + (11.0 - 43.0) * t;
                            double g = 136.0 + (79.0 - 136.0) * t;
                            double b = 216.0 + (163.0 - 216.0) * t;

                            // 极淡内圈玻璃高光
                            var dist = Math.Sqrt(dist2);
                            if (dist > 15.1 && oy < 22.0)
                            {
                                var rim = (dist - 15.1) / 0.9 * Math.Clamp((22.0 - oy) / 22.0, 0.0, 1.0) * 0.22;
                                r += (255.0 - r) * rim;
                                g += (255.0 - g) * rim;
                                b += (255.0 - b) * rim;
                            }

                            // 悬停光标追踪高光光斑
                            if (hv > 0.01)
                            {
                                var spx = ox - spotX;
                                var spy = oy - spotY;
                                var spot = hv * 0.34 * Math.Exp(-(spx * spx + spy * spy) / 110.0);
                                r += (255.0 - r) * spot;
                                g += (255.0 - g) * spot;
                                b += (255.0 - b) * spot;
                            }

                            // 字标层应用微弱 3D 视差偏移（比球体多跟一点，增强纵深感）
                            var gx = ox - glyphDx;
                            var gy = oy - glyphDy;
                            if (state == "capture")
                            {
                                // 四角取景框：以球心 (16,16) 为原点对称，外角距中心 8.6 单位，留在球面内侧不贴边
                                if (HitCapture(gx, gy)) r = g = b = 255.0;
                            }
                            else if (state == "idle")
                            {
                                if (HitFw(gx, gy)) { r = 255.0; g = 255.0; b = 255.0; }
                                else if (HitRibbon(gx, gy))
                                {
                                    var rt = Math.Clamp((gy - 0.5) / 10.0, 0.0, 1.0);
                                    r = 255.0 + (243.0 - 255.0) * rt;
                                    g = 225.0 + (178.0 - 225.0) * rt;
                                    b = 105.0 + (41.0 - 105.0) * rt;
                                }
                            }
                            else if (state == "paused")
                            {
                                if (HitPlay(gx, gy)) { r = 255.0; g = 255.0; b = 255.0; }
                            }
                            else if (state == "busy")
                            {
                                if (HitSpinner(gx, gy, spin)) { r = 255.0; g = 255.0; b = 255.0; }
                            }

                            sumR += r;
                            sumG += g;
                            sumB += b;
                            sumA += 1.0;
                        }
                        else
                        {
                            // 球外柔和羽化投影
                            var sd = Math.Sqrt(rawDx * rawDx + sdy * sdy) - 15.6;
                            if (sd > 0 && sd < 5.0)
                            {
                                var u = 1.0 - sd / 5.0;
                                sumA += u * u * shadowAlpha;
                            }
                        }
                    }
                }

                var alpha = sumA * invSS;
                if (alpha > 0.001)
                {
                    var i = row + x * 4;
                    var aByte = (byte)Math.Clamp(Math.Round(alpha * 255.0), 0, 255);
                    pixels[i + 0] = (byte)Math.Clamp(Math.Round(sumB * invSS), 0, aByte);
                    pixels[i + 1] = (byte)Math.Clamp(Math.Round(sumG * invSS), 0, aByte);
                    pixels[i + 2] = (byte)Math.Clamp(Math.Round(sumR * invSS), 0, aByte);
                    pixels[i + 3] = aByte;
                }
            }
        }

        var screenDc = Win32.GetDC(IntPtr.Zero);
        var memDc = Win32.CreateCompatibleDC(screenDc);
        var bmi = new Win32.BITMAPINFOHEADER { biSize = Marshal.SizeOf<Win32.BITMAPINFOHEADER>(), biWidth = w, biHeight = -h, biPlanes = 1, biBitCount = 32 };
        var bitmap = Win32.CreateDIBSection(screenDc, ref bmi, 0, out var bits, IntPtr.Zero, 0);
        if (bitmap != IntPtr.Zero && bits != IntPtr.Zero)
        {
            Marshal.Copy(pixels, 0, bits, pixels.Length);
            var prev = Win32.SelectObject(memDc, bitmap);
            var size = new Win32.SIZE { Width = w, Height = h };
            var srcPt = new Win32.POINT { X = 0, Y = 0 };
            var blend = new Win32.BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = 255, AlphaFormat = 1 };
            Win32.UpdateLayeredWindow(hwnd, screenDc, IntPtr.Zero, ref size, memDc, ref srcPt, 0, ref blend, Win32.ULW_ALPHA);
            Win32.SelectObject(memDc, prev);
            Win32.DeleteObject(bitmap);
        }
        Win32.DeleteDC(memDc);
        Win32.ReleaseDC(IntPtr.Zero, screenDc);
    }

    private static bool HitFw(double px, double py)
    {
        if (px < 2.2 || px > 29.2 || py < 3.5 || py > 28.0) return false;
        const double r = 1.95;
        const double r2 = r * r;
        foreach (var s in FwSegments)
        {
            if (px < s.MinX - r || px > s.MaxX + r || py < s.MinY - r || py > s.MaxY + r) continue;
            var t = Math.Clamp(((px - s.X0) * s.Dx + (py - s.Y0) * s.Dy) / s.Len2, 0.0, 1.0);
            var ex = px - s.X0 - s.Dx * t;
            var ey = py - s.Y0 - s.Dy * t;
            if (ex * ex + ey * ey <= r2) return true;
        }
        return false;
    }

    private static bool HitRibbon(double px, double py)
    {
        if (px < 20.0 || px > 25.1 || py < -3.0 || py > 10.7) return false;
        bool inside = false;
        for (int i = 0, j = RibbonPoly.Length - 1; i < RibbonPoly.Length; j = i++)
        {
            var xi = RibbonPoly[i].X; var yi = RibbonPoly[i].Y;
            var xj = RibbonPoly[j].X; var yj = RibbonPoly[j].Y;
            if (((yi > py) != (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) inside = !inside;
        }
        return inside;
    }

    private static bool HitCapture(double px, double py)
    {
        var ax = Math.Abs(px - 16.0);
        var ay = Math.Abs(py - 16.0);
        return ax is > 6.0 and < 8.6 && ay is > 3.2 and < 8.6 || ay is > 6.0 and < 8.6 && ax is > 3.2 and < 8.6;
    }

    private static bool HitPlay(double px, double py)
    {
        if (px < 12.0 || px > 23.0 || py < 9.5 || py > 22.5) return false;
        var a = (12.6, 10.4); var b = (22.4, 16.0); var c = (12.6, 21.6);
        static double Cross((double X, double Y) u, (double X, double Y) v, double x, double y) => (v.X - u.X) * (y - u.Y) - (v.Y - u.Y) * (x - u.X);
        var c1 = Cross(a, b, px, py); var c2 = Cross(b, c, px, py); var c3 = Cross(c, a, px, py);
        return (c1 >= 0 && c2 >= 0 && c3 >= 0) || (c1 <= 0 && c2 <= 0 && c3 <= 0);
    }

    private static bool HitSpinner(double px, double py, double startAngle)
    {
        var dx = px - 16.0; var dy = py - 16.0;
        var dist = Math.Sqrt(dx * dx + dy * dy);
        if (dist < 6.4 || dist > 9.4) return false;
        var ang = Math.Atan2(dy, dx) - startAngle;
        while (ang < 0) ang += Math.PI * 2;
        while (ang >= Math.PI * 2) ang -= Math.PI * 2;
        return ang <= Math.PI * 1.35;
    }

    private static (double, double, double, double, double, double, double, double, double)[] BuildFwSegments()
    {
        var pts = new List<(double X, double Y)> { (17.5, 6.8) };
        AddCubic(pts, (17.5, 6.8), (14.8, 4.9), (10.5, 5.6), (9.7, 9.9), 24);
        pts.Add((7.4, 21.5));
        AddCubic(pts, (7.4, 21.5), (6.8, 24.8), (10.5, 25.7), (12.4, 22.8), 24);
        pts.Add((15.6, 16.8));
        AddQuad(pts, (15.6, 16.8), (16.4, 15.2), (17.2, 16.8), 14);
        pts.Add((19.3, 22.8));
        AddCubic(pts, (19.3, 22.8), (20.3, 25.6), (23.6, 25.6), (24.7, 22.5), 24);
        pts.Add((27.0, 13.8));

        var segs = new List<(double, double, double, double, double, double, double, double, double)>();
        for (int i = 0; i < pts.Count - 1; i++) AddSeg(segs, pts[i], pts[i + 1]);
        AddSeg(segs, (4.4, 13.5), (11.5, 13.5));
        return [.. segs];
    }

    private static (double X, double Y)[] BuildRibbonPoly()
    {
        // 顶部略向上延展至 -3.0，确保视差微移时书签带始终无缝衔接球面顶缘
        var pts = new List<(double X, double Y)> { (20.1, -3.0), (25.0, -3.0), (25.0, 9.8) };
        AddCubic(pts, (25.0, 9.8), (25.0, 10.35), (24.35, 10.65), (23.95, 10.25), 10);
        pts.Add((22.55, 8.75));
        pts.Add((21.15, 10.25));
        AddCubic(pts, (21.15, 10.25), (20.75, 10.65), (20.1, 10.35), (20.1, 9.8), 10);
        return [.. pts];
    }

    private static void AddCubic(List<(double X, double Y)> list, (double X, double Y) p0, (double X, double Y) p1, (double X, double Y) p2, (double X, double Y) p3, int steps)
    {
        for (int i = 1; i <= steps; i++)
        {
            double t = (double)i / steps, u = 1.0 - t;
            list.Add((
                u * u * u * p0.X + 3 * u * u * t * p1.X + 3 * u * t * t * p2.X + t * t * t * p3.X,
                u * u * u * p0.Y + 3 * u * u * t * p1.Y + 3 * u * t * t * p2.Y + t * t * t * p3.Y));
        }
    }

    private static void AddQuad(List<(double X, double Y)> list, (double X, double Y) p0, (double X, double Y) p1, (double X, double Y) p2, int steps)
    {
        for (int i = 1; i <= steps; i++)
        {
            double t = (double)i / steps, u = 1.0 - t;
            list.Add((u * u * p0.X + 2 * u * t * p1.X + t * t * p2.X, u * u * p0.Y + 2 * u * t * p1.Y + t * t * p2.Y));
        }
    }

    private static void AddSeg(List<(double, double, double, double, double, double, double, double, double)> segs, (double X, double Y) a, (double X, double Y) b)
    {
        var dx = b.X - a.X; var dy = b.Y - a.Y; var len2 = dx * dx + dy * dy; if (len2 < 1e-9) len2 = 1.0;
        segs.Add((a.X, a.Y, dx, dy, len2, Math.Min(a.X, b.X), Math.Max(a.X, b.X), Math.Min(a.Y, b.Y), Math.Max(a.Y, b.Y)));
    }

    // BallHint 鼠标停在悬浮球上时的轻量提示条（不抢焦点，随主题同步）
    private sealed class BallHint : FloatWindow
    {
        private readonly Microsoft.UI.Xaml.Controls.Border root;
        private readonly Microsoft.UI.Xaml.Controls.TextBlock label = Ui.Caption("");

        public BallHint() : base("FloWord 悬浮球提示", true, false)
        {
            root = new Microsoft.UI.Xaml.Controls.Border
            {
                Child = label,
                Padding = new Microsoft.UI.Xaml.Thickness(10, 6, 10, 6),
                Background = Ui.Res("SolidBackgroundFillColorBaseBrush"),
                BorderBrush = Ui.CardStroke,
                BorderThickness = new Microsoft.UI.Xaml.Thickness(1),
            };
            Theme.Apply(root);
            Theme.Changed += () => DispatcherQueue?.TryEnqueue(RefreshTheme);
            Content = root;
        }

        private void RefreshTheme()
        {
            Theme.Apply(root);
            root.Background = Ui.Res("SolidBackgroundFillColorBaseBrush");
            root.BorderBrush = Ui.CardStroke;
            label.Foreground = Ui.Secondary;
        }

        public void ShowBeside(Win32.RECT orb, string text)
        {
            label.Text = text;
            var (_, work, s) = Win32.MonitorAt(new Win32.POINT { X = orb.Left + orb.Width / 2, Y = orb.Top + orb.Height / 2 });
            var width = (int)Math.Round(Math.Clamp(text.Length * 13 + 28, 130, 310) * s);
            var height = (int)Math.Round(34 * s);
            var gap = (int)Math.Round(8 * s);
            var x = orb.Left + orb.Width / 2 > work.Left + work.Width / 2 ? orb.Left - gap - width : orb.Right + gap;
            var y = orb.Top + (orb.Height - height) / 2;
            ShowAt(new Windows.Graphics.RectInt32(Math.Clamp(x, work.Left + 4, Math.Max(work.Left + 4, work.Right - width - 4)), Math.Clamp(y, work.Top + 4, Math.Max(work.Top + 4, work.Bottom - height - 4)), width, height));
        }
    }
}
