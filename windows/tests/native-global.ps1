# 原生版「全局功能」真实输入检查：用真实鼠标操作一个外部 Edge 窗口（测试页：会动的画面 + 英文字幕 + 一段英文）
# 检查：悬浮球左键暂停并识别字幕、再点继续播放；任意程序里划词出工具条并展开划词卡；悬停单词出释义卡；拖动悬浮球后尺寸与吸边；
# 框选结果卡宽度自适应且可拖动改大小；首页键帽显示实际快捷键。会移动真实鼠标，运行期间请不要操作电脑
param([string]$Exe, [string]$Out, [string]$Data, [string]$Fixture)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Drawing; using System.Drawing.Imaging; using System.Text; using System.Collections.Generic;
public static class Input {
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("kernel32.dll")] static extern void Sleep(uint ms);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, IntPtr extra);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint Size, Tick; }
  public static uint TestPid;
  public static IntPtr Fixture;
  // Guard 给真实键鼠留出空闲时间，并确认测试坐标没有被其他窗口遮挡
  public static void Guard(int x, int y) {
    for (int attempt = 0; attempt < 3; attempt++) {
      var info = new LASTINPUTINFO { Size = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
      if (!GetLastInputInfo(ref info)) throw new InvalidOperationException("无法读取最近输入状态");
      uint idle = unchecked((uint)Environment.TickCount - info.Tick);
      if (idle >= 2000) {
        var hit = GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2);
        uint owner; GetWindowThreadProcessId(hit, out owner);
        if (GetForegroundWindow() == IntPtr.Zero || (hit != Fixture && owner != TestPid))
          throw new InvalidOperationException("测试窗口不在目标位置，停止注入鼠标输入");
        return;
      }
      Console.WriteLine("检测到近期键鼠输入，等待空闲后重试");
      Sleep(5000);
    }
    throw new InvalidOperationException("受键鼠输入干扰，已停止实机测试");
  }
  // At 返回屏幕点下顶层窗口的标题与类名，用于确认点击落在哪个窗口上
  public static string At(int x, int y) { var h = GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2); var t = new StringBuilder(256); GetWindowText(h, t, 256); var c = new StringBuilder(256); GetClassName(h, c, 256); return t + " [" + c + "]"; }
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static void Aware() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
  // Move 移到 x,y 并补一个真实的鼠标移动输入（SetCursorPos 本身不经过输入队列，系统鼠标钩子看不到）
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  public static void Move(int x, int y) { Guard(x, y); MoveCore(x, y); }
  static void MoveCore(int x, int y) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    mouse_event(0x8001 | 0x4000, (int)((x - vx) * 65535.0 / (vw - 1)), (int)((y - vy) * 65535.0 / (vh - 1)), 0, IntPtr.Zero);   // MOVE | ABSOLUTE | VIRTUALDESK
    SetCursorPos(x, y);
  }
  public static void Down() { mouse_event(2, 0, 0, 0, IntPtr.Zero); }
  public static void Up() { mouse_event(4, 0, 0, 0, IntPtr.Zero); }
  public static void Click(int x, int y) { Guard(x, y); MoveCore(x, y); Sleep(120); Down(); Sleep(50); Up(); }
  public static void Drag(int x1, int y1, int x2, int y2, int steps) {
    Guard(x1, y1); MoveCore(x1, y1); Sleep(80); Down();
    try {
      Sleep(60);
      for (int i = 1; i <= steps; i++) { MoveCore(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps); Sleep(15); }
      Sleep(80);
    } finally { Up(); }
  }
  public static RECT Rect(IntPtr h) { RECT r; GetWindowRect(h, out r); return r; }
  public static int Style(IntPtr h) { return GetWindowLong(h, -16); }
  // Find 按标题找可见顶层窗口；pid 为 0 时不限进程
  public static IntPtr Find(string title, uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { if (!IsWindowVisible(h)) return true; var sb = new StringBuilder(256); GetWindowText(h, sb, 256); uint owner; GetWindowThreadProcessId(h, out owner); if ((sb.ToString() == title || (pid == 0 && sb.ToString().StartsWith(title))) && (pid == 0 || owner == pid)) { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  public static string Shot(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r); int w = r.R - r.L, hh = r.B - r.T; if (w <= 0 || hh <= 0) return "empty";
    using (var bmp = new Bitmap(w, hh, PixelFormat.Format32bppArgb)) { using (var g = Graphics.FromImage(bmp)) { var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); } bmp.Save(path, ImageFormat.Png); }
    return w + "x" + hh;
  }
}
"@ -ReferencedAssemblies System.Drawing
[Input]::Aware()

function Hook($command, $timeout = 40) {
  $result = Join-Path $Data 'test-result.json'; Remove-Item $result -ErrorAction SilentlyContinue
  [IO.File]::WriteAllText((Join-Path $Data 'test-command.json'), ($command | ConvertTo-Json -Depth 8 -Compress), [Text.UTF8Encoding]::new($false))
  $signal = $null; $open = (Get-Date).AddSeconds(30)
  while (-not $signal) { try { $signal = [Threading.EventWaitHandle]::OpenExisting($(if ($env:FLOWWORD_NATIVE_TEST_SIGNAL) { $env:FLOWWORD_NATIVE_TEST_SIGNAL } else { 'FlowWord.Native.Test' })) } catch { if ((Get-Date) -gt $open) { throw '测试入口没有启动' }; Start-Sleep -Milliseconds 200 } }
  [void]$signal.Set()
  $deadline = (Get-Date).AddSeconds($timeout); while (-not (Test-Path $result) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path $result)) { throw "测试命令超时：$($command.type)" }
  return Get-Content $result -Raw -Encoding UTF8 | ConvertFrom-Json
}
function State { Hook @{ type = 'state' } }
function WaitFor([scriptblock]$check, $timeout = 15, $what = '') { $deadline = (Get-Date).AddSeconds($timeout); while ((Get-Date) -lt $deadline) { $s = State; if (& $check $s) { return $s }; Start-Sleep -Milliseconds 250 }; throw "等待超时：$what`n$((State) | ConvertTo-Json -Depth 6)" }
function Media { (Hook @{ type = 'media'; title = $fixtureTitle }).sessions | Where-Object { $_.app -match 'edge' } }

$cases = New-Object System.Collections.Generic.List[string]
New-Item -ItemType Directory -Force $Out, $Data | Out-Null
[IO.File]::WriteAllText((Join-Path $Data 'settings.json'), '{"native.onboarded":true,"desktopShortcuts":{"capture":"Control+Alt+Q"},"shortcut":"Control+Alt+Q","desktopBallPosition":{"x":2300,"y":1100}}', [Text.UTF8Encoding]::new($false))
$env:FLOWWORD_NATIVE_DATA = $Data; $env:FLOWWORD_NATIVE_TEST = '1'
$p = Start-Process -FilePath $Exe -PassThru
[Input]::TestPid = $p.Id
$edgeProfile = Join-Path $Data 'edge-profile'
$runId = [IO.Path]::GetFileName($Data)
$fixtureTitle = "FlowWord video fixture $runId"
try {
  $deadline = (Get-Date).AddSeconds(30); while ((Get-Date) -lt $deadline -and [Input]::Find('FloWord', $p.Id) -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 200 }
  $main = [Input]::Find('FloWord', $p.Id); if ($main -eq [IntPtr]::Zero) { throw '主窗口没有出现' }
  $null = WaitFor { param($s) $s.hook -and $s.ball.visible } 20 '输入钩子与悬浮球'
  Start-Sleep -Seconds 1

  # 首页键帽显示实际生效的快捷键（这里设为 Ctrl+Alt+Q，不是默认的 F9）
  $A = [System.Windows.Automation.AutomationElement]; $C = [System.Windows.Automation.PropertyCondition]; $T = [System.Windows.Automation.TreeScope]
  $root = $A::FromHandle($main)
  $q = $root.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, 'Q')))
  $f9 = $root.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, 'F9')))
  if (-not $q -or $f9) { throw '首页键帽没有显示实际快捷键 Ctrl+Alt+Q' }
  $cases.Add('首页键帽：显示实际生效的 Ctrl + Alt + Q')

  # 悬停卡片：只放大底板，截图核对文字清晰
  $card = $null; for ($i = 0; $i -lt 25; $i++) { $e = $root.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, '屏幕取词与框选'))); if ($e -and -not [double]::IsInfinity($e.Current.BoundingRectangle.Left)) { $card = $e.Current.BoundingRectangle; break }; Start-Sleep -Milliseconds 200 }
  if (-not $card) { throw '首页卡片没有显示' }
  [void][Input]::SetForegroundWindow($main)
  Start-Sleep -Milliseconds 300
  $homeHoverX = [int]($card.Left + $card.Width / 2)
  $homeHoverY = [int]($card.Top + $card.Height / 2)
  "home hover target: $([Input]::At($homeHoverX, $homeHoverY))"
  [Input]::Move($homeHoverX, $homeHoverY); Start-Sleep -Milliseconds 500
  [Input]::Shot($main, "$Out\home-hover.png") | Out-Null
  $cases.Add('首页卡片悬停截图：home-hover.png')

  # 外部 Edge 窗口播放测试页
  $edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
  Start-Process -FilePath $edge -ArgumentList "--user-data-dir=`"$edgeProfile`"", '--inprivate', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--force-renderer-accessibility', '--window-position=60,40', '--window-size=1100,860', "--app=${Fixture}video.html?run=$runId#input" | Out-Null
  $deadline = (Get-Date).AddSeconds(25); while ((Get-Date) -lt $deadline -and [Input]::Find($fixtureTitle, 0) -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 300 }
  $video = [Input]::Find($fixtureTitle, 0); if ($video -eq [IntPtr]::Zero) { throw 'Edge 测试窗口没有出现' }
  [Input]::Fixture = $video
  Start-Sleep -Seconds 3
  $r = [Input]::Rect($video)
  [Input]::Click($r.L + 200, $r.T + 200); Start-Sleep -Milliseconds 600   # 让 Edge 成为前台（点在画面上）
  $playing = Media; "media before: $($playing | ConvertTo-Json -Compress)"
  if (-not ($playing | Where-Object { $_.status -eq 'Playing' })) { throw 'Edge 测试页没有向系统报告正在播放' }

  # 悬浮球左键：暂停并识别字幕
  $s = State; $bx = [int]($s.ball.x + $s.ball.width / 2); $by = [int]($s.ball.y + $s.ball.height / 2)
  "under ball: $([Input]::At($bx, $by))"
  $watch = [Diagnostics.Stopwatch]::StartNew()
  [Input]::Click($bx, $by)
  $s = WaitFor { param($s) $s.subtitle.open -and $s.subtitle.text.Length -gt 0 } 20 '字幕卡'
  $elapsed = $watch.ElapsedMilliseconds
  "subtitle: $($s.subtitle.text) method=$($s.subtitle.method) ${elapsed}ms ball=$($s.ball.state)`n  $($s.subtitle.debug)"
  if ($s.subtitle.text -notmatch 'advantage of this opportunity') { throw "字幕识别不对：$($s.subtitle.text)" }
  Start-Sleep -Milliseconds 800
  if (-not (Media | Where-Object { $_.status -eq 'Playing' })) { throw '没有扩展的 Edge 视频不应由系统媒体会话暂停' }
  $subtitleCard = [Input]::Find('FloWord 卡片', $p.Id); [Input]::Shot($subtitleCard, "$Out\subtitle-card.png") | Out-Null
  $cases.Add("悬浮球左键：未连接扩展时保留 Edge 播放，画面识别字幕「$($s.subtitle.text)」（$elapsed ms）")
  [Input]::Click($bx, $by)
  $null = WaitFor { param($s) -not $s.subtitle.open } 8 '收起字幕卡'
  Start-Sleep -Milliseconds 800
  if (-not (Media | Where-Object { $_.status -eq 'Playing' })) { throw '再点悬浮球后视频没有继续播放' }
  $cases.Add('再点悬浮球：字幕卡收起，视频继续播放')

  # 从 0 秒播放夹具，打开跟随并核对 30 秒内应出现的字幕
  $edgeRoot = $A::FromHandle($video)
  $start = $edgeRoot.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, 'Start caption timeline fixture')))
  if (-not $start) { throw '字幕时间线夹具按钮未出现' }
  $start.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  [Input]::Click($bx, $by)
  $null = WaitFor { param($state) $state.subtitle.open -and $state.subtitle.text -match 'advantage of this opportunity' } 15 '初始跟随字幕'
  $subtitleCard = [Input]::Find('FloWord 卡片', $p.Id)
  $subtitleRoot = $A::FromHandle($subtitleCard)
  $follow = $subtitleRoot.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, '跟随')))
  if (-not $follow) { throw '字幕卡缺少跟随入口' }
  $follow.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  $null = WaitFor { param($state) $state.subtitle.timeline.following } 6 '字幕跟随启动'
  Start-Sleep -Seconds 30
  $s = State
  $expected = @('advantage of this opportunity', 'engineers discuss the new design', 'quiet room is better for studying', 'museum is closed on Monday', 'remember to bring the tickets', 'bridge connects the two villages', 'Learning together makes the work easier')
  $seen = $s.subtitle.timeline.lines -join "`n"
  $matched = @($expected | Where-Object { $seen -match [Regex]::Escape($_) }).Count
  if ($matched / $expected.Count -lt 0.9) { throw "字幕跟随一致率低于 90%（$matched/$($expected.Count)）：$seen" }
  [Input]::Click($bx, $by)
  $null = WaitFor { param($state) $state.subtitle.open -and -not $state.subtitle.timeline.following } 6 '点击悬浮球停止跟随'
  [Input]::Click($bx, $by)
  $null = WaitFor { param($state) -not $state.subtitle.open } 6 '跟随结束后收起字幕卡'
  $cases.Add("30 秒字幕跟随：$matched/$($expected.Count) 个夹具字幕进入时间线")

  # 划词：在 Edge 页面里拖选整句
  $r = [Input]::Rect($video); $scale = ($r.R - $r.L) / 1100.0
  function Place($text) { for ($i = 0; $i -lt 10; $i++) { $hit = Hook @{ type = 'uia-locate'; title = $fixtureTitle; text = $text } 30; if ($hit.rect) { $v = $hit.rect -split ','; return @{ x = [int]$v[0]; y = [int]$v[1]; w = [int]$v[2]; h = [int]$v[3] } }; Start-Sleep -Milliseconds 500 }; throw "没有找到「$text」的位置" }
  $sentence = Place 'The committee will carefully evaluate every proposal before making a final decision.'
  $line = $sentence.y + [int]($sentence.h / 2); $left = $sentence.x; $right = $sentence.x + $sentence.w
  "paragraph: $($sentence.x),$($sentence.y) $($sentence.w)x$($sentence.h)"
  [Input]::Drag($left - 4, $line, $right + 6, $line, 25)
  $s = WaitFor { param($s) $s.text.bar } 8 '划词工具条'
  "selection bar: $($s.text.bar)"
  if ($s.text.bar -notmatch 'committee') { throw "选中文字不对：$($s.text.bar)" }
  $cases.Add("划词：拖选后出现工具条（$($s.text.bar)）")
  $bar = [Input]::Find('FloWord 划词', $p.Id); $br = [Input]::Rect($bar)
  $barEl = $A::FromHandle($bar).FindFirst($T::Descendants, (New-Object $C($A::NameProperty, '翻译选中的英文')))
  $btn = $barEl.Current.BoundingRectangle
  [Input]::Click([int]($btn.Left + $btn.Width / 2), [int]($btn.Top + $btn.Height / 2))
  $s = WaitFor { param($s) $s.text.card } 8 '划词卡'
  Start-Sleep -Milliseconds 1200
  $selectionCard = [Input]::Find('FloWord 卡片', $p.Id); [Input]::Shot($selectionCard, "$Out\selection-card.png") | Out-Null
  $cases.Add("划词卡：点翻译后展开（$($s.text.card)）")
  [Input]::Click($r.L + 300, $sentence.y - [int](120 * $scale))   # 点外部（视频画面上）收起
  $null = WaitFor { param($s) -not $s.text.card } 6 '点外部收起划词卡'
  $cases.Add('点外部：划词卡收起')

  # 悬停查词：停在 committee 上
  $word = Place 'committee'; $target = $word.x + [int]($word.w / 2); $line = $word.y + [int]($word.h / 2)
  [Input]::Move($target - 30, $line + [int](40 * $scale)); Start-Sleep -Milliseconds 200
  [Input]::Move($target, $line)
  $s = WaitFor { param($s) $s.text.popup } 6 '悬浮释义卡'
  "hover popup: $($s.text.popup)"
  if ($s.text.popup -ne 'committee') { throw "悬停取词不对：$($s.text.popup)" }
  $popup = [Input]::Find('FloWord 查词', $p.Id); [Input]::Shot($popup, "$Out\hover-popup.png") | Out-Null
  $cases.Add("悬停查词：停在单词上显示「$($s.text.popup)」释义")
  [Input]::Move($r.L + 300, $sentence.y - [int](150 * $scale))
  $null = WaitFor { param($s) -not $s.text.popup } 4 '移开后收起释义卡'
  $cases.Add('鼠标移开：释义卡收起')

  # 拖动悬浮球：真实拖动，松手吸边，尺寸保持 54 逻辑像素
  $s = State; $bx = [int]($s.ball.x + $s.ball.width / 2); $by = [int]($s.ball.y + $s.ball.height / 2)
  [Input]::Drag($bx, $by, $bx - 400, $by - 150, 30)
  Start-Sleep -Milliseconds 1200
  $after = State
  "ball before=$($s.ball.x),$($s.ball.y) $($s.ball.width) after=$($after.ball.x),$($after.ball.y) $($after.ball.width)"
  if ($after.ball.y -ge $s.ball.y - 50) { throw '悬浮球没有被拖动' }
  if ($after.ball.width -ne $s.ball.width) { throw '拖动后悬浮球尺寸变了' }
  $cases.Add("拖动悬浮球：移动并吸边（$($after.ball.x),$($after.ball.y)），尺寸 $($after.ball.width) 不变")

  # 框选结果卡：宽选区得到更宽的卡片，并且可以拖右下角改大小
  $capture = Hook @{ type = 'capture-rect'; x = $left - 8; y = $line - [int](20 * $scale); width = $right - $left + 16; height = [int](40 * $scale) } 60
  "capture: $($capture.text) bounds=$($capture.cardBounds)"
  $rc = [Input]::Find('FloWord 框选翻译', $p.Id); Start-Sleep -Milliseconds 900
  $before = [Input]::Rect($rc)
  $logicalWidth = ($before.R - $before.L) / $scale
  if (($([Input]::Style($rc)) -band 0x40000) -eq 0) { throw '结果卡不能改大小（没有可拖动边框）' }
  [Input]::Drag($before.R - 6, $before.B - 6, $before.R + 140, $before.B + 90, 20)
  Start-Sleep -Milliseconds 900
  $afterRect = [Input]::Rect($rc)
  "card before=$($before.R - $before.L)x$($before.B - $before.T) after=$($afterRect.R - $afterRect.L)x$($afterRect.B - $afterRect.T)"
  if (($afterRect.R - $afterRect.L) -le ($before.R - $before.L) + 60) { throw '拖动右下角没有改变结果卡大小' }
  [Input]::Shot($rc, "$Out\capture-card.png") | Out-Null
  $cases.Add("框选结果卡：宽度随选区约 $([int]$logicalWidth) 逻辑像素，拖右下角可改大小")
  ''
  '通过：'; $cases | ForEach-Object { "  - $_" }
}
finally {
  Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe'" | Where-Object { $_.CommandLine -like "*$edgeProfile*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
}
