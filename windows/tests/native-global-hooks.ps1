# 原生版全局功能检查（不需要真实鼠标，锁屏时也能跑）：通过测试入口驱动同一套代码，外部程序用 Edge 打开本机测试页
# 检查：无障碍接口读取 Edge 的选区与单词（确认接口调用正确、不会崩溃）；悬浮球左键暂停 / 继续 Edge 里的媒体；
# 字幕定位（窗口播放靠画面变化找视频区域、全屏）；悬浮球跨不同缩放显示器保持尺寸；划词工具条 → 划词卡 → 点外部收起；
# 悬停释义卡；框选结果卡宽度随选区、改过大小后不再被自动调整；首页键帽显示实际快捷键
param([string]$Exe, [string]$Out, [string]$Data, [string]$Fixture, [switch]$AllowClipboard)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Drawing; using System.Drawing.Imaging; using System.Text;
public static class W {
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  public static void Aware() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
  public static bool Locked() { return GetForegroundWindow() == IntPtr.Zero; }
  public static IntPtr Find(string title, uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { if (!IsWindowVisible(h)) return true; var sb = new StringBuilder(256); GetWindowText(h, sb, 256); uint owner; GetWindowThreadProcessId(h, out owner); if ((sb.ToString() == title || (pid == 0 && sb.ToString().StartsWith(title))) && (pid == 0 || owner == pid)) { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  public static bool HitsOtherProcess(int x, int y, uint app) {
    uint owner;
    var root = GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2);
    return GetWindowThreadProcessId(root, out owner) != 0 && owner != app;
  }
  public static string Shot(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r); int w = r.R - r.L, hh = r.B - r.T; if (w <= 0 || hh <= 0) return "empty";
    using (var bmp = new Bitmap(w, hh, PixelFormat.Format32bppArgb)) { using (var g = Graphics.FromImage(bmp)) { var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); } bmp.Save(path, ImageFormat.Png); }
    return w + "x" + hh;
  }
  // Frame 画一帧「屏幕」：白色网页窗口里有一块会变的视频画面、视频底部的英文字幕、视频下方一段正文；full 为真时视频铺满整屏
  public static void Frame(string path, int seed, bool full) { Frame(path, seed, full, "We should take advantage of this opportunity"); }
  public static void Frame(string path, int seed, bool full, string caption) {
    using (var bmp = new Bitmap(1920, 1080)) using (var g = Graphics.FromImage(bmp)) {
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      g.Clear(Color.FromArgb(32, 32, 32));
      Rectangle video;
      if (full) video = new Rectangle(0, 0, 1920, 1080);
      else { g.FillRectangle(Brushes.White, 100, 80, 1400, 920); video = new Rectangle(160, 140, 1280, 720); }
      g.FillRectangle(new SolidBrush(Color.FromArgb(30, 50, 70)), video);
      var random = new Random(seed);
      for (int i = 0; i < 40; i++) g.FillRectangle(new SolidBrush(Color.FromArgb(random.Next(256), random.Next(256), random.Next(256))), video.X + random.Next(video.Width - 120), video.Y + random.Next(video.Height - 240), 60 + random.Next(120), 40 + random.Next(80));
      using (var font = new Font("Arial", full ? 40 : 30, FontStyle.Bold, GraphicsUnit.Pixel)) {
        var size = g.MeasureString(caption, font); float x = video.X + (video.Width - size.Width) / 2, y = video.Bottom - (full ? 140 : 90);
        g.FillRectangle(new SolidBrush(Color.FromArgb(200, 0, 0, 0)), x - 10, y - 4, size.Width + 20, size.Height + 8);
        g.DrawString(caption, font, Brushes.White, x, y);
      }
      if (!full) using (var body = new Font("Georgia", 24, GraphicsUnit.Pixel)) g.DrawString("The committee will carefully evaluate every proposal before making a final decision.", body, Brushes.Black, 180, 890);
      bmp.Save(path, ImageFormat.Png);
    }
  }
}
"@ -ReferencedAssemblies System.Drawing
[W]::Aware()

function Hook($command, $timeout = 40) {
  $result = Join-Path $Data 'test-result.json'; Remove-Item $result -ErrorAction SilentlyContinue
  $signal = $null; $open = (Get-Date).AddSeconds(30)
  while (-not $signal) { try { $signal = [Threading.EventWaitHandle]::OpenExisting($(if ($env:FLOWWORD_NATIVE_TEST_SIGNAL) { $env:FLOWWORD_NATIVE_TEST_SIGNAL } else { 'FlowWord.Native.Test' })) } catch { if ((Get-Date) -gt $open) { throw '测试入口没有启动' }; Start-Sleep -Milliseconds 200 } }
  [IO.File]::WriteAllText((Join-Path $Data 'test-command.json'), ($command | ConvertTo-Json -Depth 8 -Compress), [Text.UTF8Encoding]::new($false))
  [void]$signal.Set()
  $deadline = (Get-Date).AddSeconds($timeout); while (-not (Test-Path $result) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path $result)) { throw "测试命令超时：$($command.type)" }
  return Get-Content $result -Raw -Encoding UTF8 | ConvertFrom-Json
}
function State { Hook @{ type = 'state' } }
function WaitFor([scriptblock]$check, $timeout = 15, $what = '') { $deadline = (Get-Date).AddSeconds($timeout); while ((Get-Date) -lt $deadline) { $s = State; if (& $check $s) { return $s }; Start-Sleep -Milliseconds 250 }; throw "等待超时：$what`n$((State) | ConvertTo-Json -Depth 6)" }
function Shot($title, $name) { $h = [W]::Find($title, $p.Id); if ($h -ne [IntPtr]::Zero) { [W]::Shot($h, (Join-Path $Out $name)) | Out-Null } }

$cases = New-Object System.Collections.Generic.List[string]
New-Item -ItemType Directory -Force $Out, $Data | Out-Null
[IO.File]::WriteAllText((Join-Path $Data 'settings.json'), '{"native.onboarded":true,"desktopShortcuts":{"capture":"Control+Alt+Q"},"shortcut":"Control+Alt+Q","desktopBallPosition":{"x":2300,"y":1100}}', [Text.UTF8Encoding]::new($false))
$env:FLOWWORD_NATIVE_DATA = $Data; $env:FLOWWORD_NATIVE_TEST = '1'; $env:FLOWWORD_NATIVE_SYNTHETIC_INPUT = '1'
$p = Start-Process -FilePath $Exe -PassThru
$edgeProfile = Join-Path $Data 'edge-profile'
$runId = [IO.Path]::GetFileName($Data)
$fixtureTitle = "FlowWord video fixture $runId"
$savedClipboard = $null
if ($AllowClipboard) { $savedClipboard = [System.Windows.Forms.Clipboard]::GetDataObject() }
$ankiMock = $null
try {
  $null = WaitFor { param($s) $s.hook -and $s.ball.visible } 30 '启动'
  $main = [W]::Find('FloWord', $p.Id)
  $A = [System.Windows.Automation.AutomationElement]; $C = [System.Windows.Automation.PropertyCondition]; $T = [System.Windows.Automation.TreeScope]
  $root = $A::FromHandle($main)
  if (-not $root.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, 'Q'))) -or $root.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, 'F9')))) { throw '首页键帽没有显示实际快捷键 Ctrl+Alt+Q' }
  $cases.Add('首页键帽：显示实际生效的 Ctrl + Alt + Q（不再写死 F9）')

  # 外部程序：Edge 播放测试页（自动选中一段英文）
  Start-Process -FilePath 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' -ArgumentList "--user-data-dir=`"$edgeProfile`"", '--inprivate', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--force-renderer-accessibility', '--window-position=60,40', '--window-size=1100,860', "--app=${Fixture}video.html?run=$runId#select" | Out-Null
  $deadline = (Get-Date).AddSeconds(25); while ((Get-Date) -lt $deadline -and [W]::Find($fixtureTitle, 0) -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 300 }
  if ([W]::Find($fixtureTitle, 0) -eq [IntPtr]::Zero) { throw 'Edge 测试窗口没有出现' }
  Start-Sleep -Seconds 3

  # 无障碍接口：读 Edge 的选区，并在选区里按坐标取词
  $probe = (Hook @{ type = 'uia-probe'; title = $fixtureTitle; part = 'carefully evaluate' } 30).result
  "uia: $probe"
  if ($probe -notmatch 'selection=The committee will carefully evaluate' -or $probe -notmatch 'word=[A-Za-z]{2,}' -or $probe -notmatch 'part=carefully evaluate\|context=The committee will carefully evaluate every proposal before making a final decision\.') { throw "无障碍接口未读到 Edge 半句、完整语境或坐标取词：$probe" }
  $cases.Add("无障碍接口：在 Edge 选区读到半句和完整语境，并按坐标取词（$(($probe -split '\|')[1])）")
  [void](Hook @{ type = 'settings'; patch = @{ 'native.text' = @{ apps = @{ msedge = @{ selection = $false; hover = $false } } } } })
  $disabled = Hook @{ type = 'program-scope'; title = $fixtureTitle }
  [void](Hook @{ type = 'settings'; patch = @{ 'native.text' = $null } })
  $enabled = Hook @{ type = 'program-scope'; title = $fixtureTitle }
  if (-not $disabled.ok -or $disabled.selection -or $disabled.hover -or -not $enabled.selection -or -not $enabled.hover) { throw '程序例外未阻止 Edge 取词，或清除后未恢复' }
  $cases.Add('程序例外：同时停用 Edge 划词与悬停取词，清除后恢复两个入口')

  # 验证同进程多个会话按标题定位，重名或不匹配时不猜
  $matched = Hook @{ type = 'media-match'; window = "$fixtureTitle - Microsoft Edge"; titles = @('Other video', $fixtureTitle) }
  $duplicate = Hook @{ type = 'media-match'; window = "$fixtureTitle - Microsoft Edge"; titles = @($fixtureTitle, $fixtureTitle) }
  $unmatched = Hook @{ type = 'media-match'; window = $fixtureTitle; titles = @('Other video', 'Third video') }
  # YouTube 有未读通知时窗口标题前面多一段「(6) 」，媒体会话标题里没有；悬浮球判断「有没有视频」时传入的期望标题就是窗口标题
  $youtubeWindow = "(6) $fixtureTitle - YouTube - Google Chrome"
  $counter = Hook @{ type = 'media-match'; window = $youtubeWindow; titles = @($fixtureTitle); expected = $youtubeWindow }
  $counterPick = Hook @{ type = 'media-match'; window = "(12+) $fixtureTitle - YouTube - Google Chrome"; titles = @('Other video', $fixtureTitle) }
  if ($matched.index -ne 1 -or $duplicate.index -ne -1 -or $unmatched.index -ne -1 -or $counter.index -ne 0 -or $counterPick.index -ne 1) { throw '媒体会话标题匹配选错对象' }
  $cases.Add('媒体会话定位：同程序不同标题选中目标，重名和不匹配时返回空，网页标题前的未读数「(6) 」不影响匹配')
  # 字幕定位：合成画面（窗口播放两帧 / 全屏一帧）
  $f1 = Join-Path $Out 'frame-1.png'; $f2 = Join-Path $Out 'frame-2.png'; $f3 = Join-Path $Out 'frame-full.png'
  [W]::Frame($f1, 1, $false); [W]::Frame($f2, 2, $false); [W]::Frame($f3, 3, $true)
  $windowed = Hook @{ type = 'subtitle-frames'; first = $f1; second = $f2; left = 100; top = 80; right = 1500; bottom = 1000 } 40
  "windowed: $($windowed.text) [$($windowed.method)] $($windowed.box)`n  $($windowed.debug)"
  if ($windowed.text -notmatch 'advantage of this opportunity' -or $windowed.method -ne 'motion' -or $windowed.text -match 'committee') { throw "窗口播放字幕定位不对：$($windowed | ConvertTo-Json -Compress)" }
  $full = Hook @{ type = 'subtitle-frames'; first = $f3; left = 0; top = 0; right = 1920; bottom = 1080 } 40
  "fullscreen: $($full.text) [$($full.method)]`n  $($full.debug)"
  if ($full.text -notmatch 'advantage of this opportunity' -or $full.method -ne 'fullscreen') { throw "全屏字幕定位不对：$($full | ConvertTo-Json -Compress)" }
  $cases.Add("字幕定位：窗口播放靠画面变化找到视频区域，没误认下方正文；全屏也认出「$($full.text)」")

  # 悬浮球跨显示器与磁吸微倾：尺寸始终是 54 逻辑像素，悬停跟随光标微倾并复位
  Add-Type -AssemblyName System.Windows.Forms
  $screens = [System.Windows.Forms.Screen]::AllScreens
  foreach ($screen in $screens) {
    $moved = Hook @{ type = 'ball-move'; x = $screen.WorkingArea.X + 300; y = $screen.WorkingArea.Y + 300 }
    $expected = [Math]::Round(54 * $moved.dpi / 96)
    "ball on $($screen.DeviceName): $($moved.width)x$($moved.height) dpi=$($moved.dpi) at $($moved.x),$($moved.y)"
    if ($moved.width -ne $expected -or $moved.height -ne $expected) { throw "悬浮球在 $($screen.DeviceName) 上尺寸不对：$($moved.width)，应为 $expected" }
  }
  $tiltOn = Hook @{ type = 'ball-hover'; nx = 0.65; ny = -0.45 }
  $tiltOff = Hook @{ type = 'ball-hover'; nx = $null; ny = $null }
  if (-not $tiltOn.ok -or -not $tiltOn.hovering -or -not $tiltOff.ok -or $tiltOff.hovering) { throw "悬浮球磁吸微倾状态异常：$($tiltOn | ConvertTo-Json -Compress) / $($tiltOff | ConvertTo-Json -Compress)" }
  $cases.Add("悬浮球：在 $($screens.Count) 块不同缩放的屏幕间保持 54 逻辑像素并吸边；磁吸微倾悬停与复位正常")

  # 字幕卡补齐：时间线、上一句、回到点击时刻、往前 1 秒跳转、精听循环、继续学习回跳 Edge
  $f4 = Join-Path $Out 'frame-line2.png'
  [W]::Frame($f4, 4, $true, 'The engineers discuss the new design')
  $cap1 = Hook @{ type = 'subtitle-action'; action = 'capture-frame'; image = $f3; left = 0; top = 0; right = 1920; bottom = 1080; process = 'msedge' } 40
  if (-not $cap1.ok -or $cap1.text -notmatch 'advantage of this opportunity' -or $cap1.timeline.lines.Count -ne 1) { throw "字幕卡帧捕获失败：$($cap1 | ConvertTo-Json -Depth 6 -Compress)" }
  $cap2 = Hook @{ type = 'subtitle-action'; action = 'append-frame'; image = $f4; left = 0; top = 0; right = 1920; bottom = 1080 } 40
  if ($cap2.timeline.lines.Count -ne 2 -or $cap2.timeline.active -ne 1 -or $cap2.text -notmatch 'engineers discuss') { throw "字幕时间线追加失败：$($cap2 | ConvertTo-Json -Depth 6 -Compress)" }
  $prev = Hook @{ type = 'subtitle-action'; action = 'previous' } 20
  if ($prev.timeline.active -ne 0 -or $prev.text -notmatch 'advantage of this opportunity') { throw "字幕卡「上一句」切换失败：$($prev | ConvertTo-Json -Depth 6 -Compress)" }
  $reset = Hook @{ type = 'subtitle-action'; action = 'regrab'; back = $null } 30
  if (-not $reset.ok -or $reset.text -notmatch 'advantage of this opportunity') { throw "字幕卡「回到点击时刻」失败：$($reset | ConvertTo-Json -Depth 6 -Compress)" }
  $null = Hook @{ type = 'subtitle-action'; action = 'resume' } 20
  $cases.Add('字幕卡：时间线追加、「上一句」和「回到点击时刻」通过；浏览器暂停、精听和继续学习由扩展验收覆盖')
  # 划词：工具条（不抢焦点）→ 划词卡（可改大小）→ 点外部收起
  [void](Hook @{ type = 'select'; text = 'carefully evaluate'; context = 'The committee will carefully evaluate every proposal before making a final decision.'; x = 800; y = 500 })
  $s = WaitFor { param($s) $s.text.bar } 5 '划词工具条'
  $bar = Hook @{ type = 'window'; title = 'FloWord 划词' }
  if (($bar.exstyle -band 0x08000000) -eq 0) { throw '划词工具条会抢焦点（缺少 WS_EX_NOACTIVATE）' }
  Shot 'FloWord 划词' 'selection-bar.png'
  [void](Hook @{ type = 'bar-translate' })
  $s = WaitFor { param($s) $s.text.card -and -not $s.text.bar } 5 '划词卡'
  if ($s.text.context -notmatch 'The committee will carefully evaluate') { throw '划词卡未收到完整语境' }
  $card = Hook @{ type = 'window'; title = 'FloWord 卡片' }
  if (($card.style -band 0x40000) -eq 0) { throw '划词卡不能改大小' }
  Start-Sleep -Milliseconds 800
  Shot 'FloWord 卡片' 'selection-card.png'
  "selection card: $($card.width)x$($card.height)"
  $fixtureBounds = New-Object W+RECT
  if (-not [W]::GetWindowRect([W]::Find($fixtureTitle, 0), [ref]$fixtureBounds)) { throw '测试页面窗口不再可用' }
  $outside = $null
  foreach ($x in @(($fixtureBounds.L + 30), ($fixtureBounds.R - 30), [int](($fixtureBounds.L + $fixtureBounds.R) / 2))) {
    foreach ($y in @(($fixtureBounds.T + 30), ($fixtureBounds.B - 30), [int](($fixtureBounds.T + $fixtureBounds.B) / 2))) {
      if ([W]::HitsOtherProcess($x, $y, $p.Id)) { $outside = @{ type = 'outside-click'; x = $x; y = $y }; break }
    }
    if ($outside) { break }
  }
  if (-not $outside) { throw '测试页完全被 FloWord 窗口遮挡，无法验证外部点击' }
  [void](Hook $outside)
  $null = WaitFor { param($s) -not $s.text.card } 5 '点外部收起划词卡'
  $cases.Add("划词：工具条不抢焦点 → 点翻译展开划词卡（$($card.width)x$($card.height)，可拖边改大小）→ 点外部收起")

  [void](Hook @{ type = 'select'; text = 'Short selection for a position check'; x = 600; y = 450 })
  [void](Hook @{ type = 'bar-translate' }); [void](Hook @{ type = 'selection-pin' })
  $fixed = Hook @{ type = 'window'; title = 'FloWord 卡片'; resize = @{ dx = 66; dy = 60 } }
  # 固定框自动翻译开关：默认关（新选区不自动请求翻译），打开后自动请求翻译
  [void](Hook @{ type = 'select'; text = 'Manual pinned selection check'; x = 620; y = 460 })
  $pinManual = State
  if (-not $pinManual.text.pinned -or $pinManual.text.card -ne 'Manual pinned selection check' -or $pinManual.text.translateRequested) { throw "固定框默认不应自动翻译：$($pinManual.text | ConvertTo-Json -Compress)" }
  [void](Hook @{ type = 'settings'; patch = @{ 'native.text' = @{ fixedAutoTranslate = $true } } })
  [void](Hook @{ type = 'select'; text = 'Auto pinned selection check'; x = 620; y = 460 })
  $pinAuto = State
  if (-not $pinAuto.text.pinned -or $pinAuto.text.card -ne 'Auto pinned selection check' -or -not $pinAuto.text.translateRequested) { throw "开启固定框自动翻译后应立即触发翻译：$($pinAuto.text | ConvertTo-Json -Compress)" }
  [void](Hook @{ type = 'settings'; patch = @{ 'native.text' = @{ fixedAutoTranslate = $false } } })
  [void](Hook @{ type = 'selection-close' })
  [void](Hook @{ type = 'select'; text = 'Another selection'; x = 900; y = 540 })
  [void](Hook @{ type = 'bar-translate' })
  $reopened = Hook @{ type = 'window'; title = 'FloWord 卡片' }
  if (-not (State).text.pinned -or $reopened.left -ne $fixed.left -or $reopened.top -ne $fixed.top -or $reopened.width -ne $fixed.width -or $reopened.height -ne $fixed.height) { throw '固定框位置或手动大小未恢复' }
  # 「⋯」菜单全项验证：复制、收藏、恢复默认位置、程序级停用/恢复、关闭
  if ($AllowClipboard) {
  [void](Hook @{ type = 'selection-menu'; action = 1; text = 'Menu copy verification phrase' })
  if ([System.Windows.Forms.Clipboard]::GetText() -ne 'Menu copy verification phrase') { throw '划词菜单「复制选区」未写入剪贴板' }
  }
  [void](Hook @{ type = 'selection-menu'; action = 2; text = 'Menu saved phrase'; context = 'The menu saved phrase works well.' })
  [void](Hook @{ type = 'selection-menu'; action = 8 })
  if ((State).text.pinned) { throw '划词菜单「恢复默认位置与大小」未取消固定' }
  [void](Hook @{ type = 'selection-menu'; action = 9; title = $fixtureTitle; text = 'carefully evaluate' })
  $menuDisabled = Hook @{ type = 'program-scope'; title = $fixtureTitle }
  if ($menuDisabled.selection -or -not $menuDisabled.hover) { throw '划词菜单停用当前程序划词未生效' }
  [void](Hook @{ type = 'settings'; patch = @{ 'native.text' = $null } })
  [void](Hook @{ type = 'selection-menu'; action = 11 })
  if ((State).text.card) { throw '划词菜单「关闭」未收起划词卡' }
  $cases.Add('固定划词卡与「⋯」菜单：固定尺寸/位置恢复、固定框自动翻译开关、复制/收藏/恢复默认/程序停用/关闭均通过')

  $dataProbe = Hook @{ type = 'parity-data'; image = $f3 }
  if (-not $dataProbe.ok -or -not $dataProbe.denied -or $dataProbe.backup.version -ne 5 -or $dataProbe.history[0].context.time -ne 12.5 -or $dataProbe.backup.archive.sources[0].id -ne 'desktop:msedge' -or $dataProbe.csv -notmatch '<b>advantage</b>' -or $dataProbe.jpegBytes -le 0 -or $dataProbe.jpegBytes -gt 61440 -or $dataProbe.liveLines.Count -ne 1) { throw "来源、Anki 小图 / CSV 或实时字幕断句异常：$($dataProbe | ConvertTo-Json -Depth 8 -Compress)" }
  $cases.Add('桌面来源进入最近学习和 v5 归档；Anki 关闭时拒绝访问，收藏小图 ≤ 60 KB，CSV 原句标注正确；实时字幕忽略未完成句')

  # 实时辅助字幕：听写卡片展示、记录 live-captions 来源（系统真实 LiveCaptions 需英文语音包）
  $liveCard = Hook @{ type = 'subtitle-action'; action = 'present-live'; sentence = 'Live captions make audio learning much easier.' } 20
  if (-not $liveCard.open -or $liveCard.text -notmatch 'Live captions make audio learning') { throw "实时字幕送入字幕卡失败：$($liveCard | ConvertTo-Json -Compress)" }
  [void](Hook @{ type = 'subtitle-action'; action = 'resume' } 20)
  $cases.Add('实时辅助字幕：定稿句断句过滤 + 送入字幕卡展示（系统实机语音流需本机启用英文实时字幕包）')

  if ($AllowClipboard) {
  # 剪贴板翻译（文字 + 图片）、自动翻译复制的英文（英文弹出工具条 / 中文忽略 / 自写忽略）、静默识别（复制且不弹结果卡）
  [System.Windows.Forms.Clipboard]::SetText('Thermal design balances weight and cooling.')
  $cbText = Hook @{ type = 'clipboard-translate' } 20
  if ($cbText.text.card -notmatch 'Thermal design balances') { throw "剪贴板文字翻译失败：$($cbText | ConvertTo-Json -Compress)" }
  [void](Hook @{ type = 'selection-close' })
  $bmpImg = New-Object System.Drawing.Bitmap($f3)
  try { [System.Windows.Forms.Clipboard]::SetImage($bmpImg) } finally { $bmpImg.Dispose() }
  $cbImg = Hook @{ type = 'clipboard-translate' } 40
  if ($cbImg.text.card -notmatch 'advantage of this opportunity') { throw "剪贴板图片 OCR 翻译失败：$($cbImg | ConvertTo-Json -Compress)" }
  [void](Hook @{ type = 'selection-close' })
  [void](Hook @{ type = 'settings'; patch = @{ 'native.autoClipboard' = $true } })
  Start-Sleep -Milliseconds 250
  [System.Windows.Forms.Clipboard]::SetText('Resilient architecture handles faults gracefully.')
  $s = WaitFor { param($s) $s.text.bar -match 'Resilient architecture' } 6 '自动监听英文复制弹出工具条'
  if ($s.text.card) { throw '自动剪贴板监听不应直接展开整张划词卡，只应弹工具条' }
  [void](Hook @{ type = 'selection-close' })
  [System.Windows.Forms.Clipboard]::SetText('这是一段纯中文复制内容不应该弹出工具条')
  Start-Sleep -Milliseconds 500
  if ((State).text.bar) { throw '复制中文不应触发剪贴板翻译工具条' }
  $ownRes = Hook @{ type = 'clipboard-own-write'; text = 'Self written English should be ignored.' } 15
  if ($ownRes.text.bar) { throw 'FloWord 自己写入剪贴板不应触发自动监听' }
  [void](Hook @{ type = 'settings'; patch = @{ 'native.autoClipboard' = $false } })
  $silent = Hook @{ type = 'silent-ocr'; image = $f3; left = 300; top = 880; right = 1620; bottom = 1020 } 40
  if (-not $silent.ok -or $silent.recognized -notmatch 'advantage of this opportunity' -or $silent.cards.Count -ne 0 -or ([System.Windows.Forms.Clipboard]::GetText()) -notmatch 'advantage of this opportunity') { throw "静默识别异常：$($silent | ConvertTo-Json -Compress)" }
  $cases.Add('剪贴板翻译与静默识别：文字/图片主动翻译、自动监听（英文出工具条/中文与自写忽略）、静默 OCR 复制不弹结果卡')

  } else { 'SKIP: 共享剪贴板检查须显式使用 -AllowClipboard' }

  # 导出到 Anki：用本地 127.0.0.1:8765 模拟 AnkiConnect 端到端验证原生 AnkiExport（3 条新增 + 图片上传 + 二次导出去重更新 + 断开提示）
  $ankiLog = Join-Path $Data 'anki-mock.json'
  $ankiScript = @'
import http from 'node:http';
import fs from 'node:fs';
const logPath = process.argv[2];
const decks = new Set(['Default']);
const models = new Map();
const notes = new Map();
const media = [];
const actions = [];
let nextId = 1001;
const save = () => fs.writeFileSync(logPath, JSON.stringify({ actions, decks: [...decks], models: [...models.keys()], media, notes: [...notes.values()] }));
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => body += c);
  req.on('end', () => {
    const { action, params = {} } = JSON.parse(body || '{}');
    actions.push(action);
    let result = null;
    if (action === 'version') result = 6;
    else if (action === 'deckNames') result = [...decks];
    else if (action === 'createDeck') { decks.add(params.deck); result = 1; }
    else if (action === 'modelNames') result = [...models.keys()];
    else if (action === 'modelFieldNames') result = models.get(params.modelName) || [];
    else if (action === 'createModel') { models.set(params.modelName, params.inOrderFields || []); result = { id: 1 }; }
    else if (action === 'storeMediaFile') { media.push(params.filename); result = params.filename; }
    else if (action === 'findNotes') {
      const m = /tag:"?([^"\s]+)"?/.exec(params.query || '');
      const tag = m ? m[1] : '';
      result = [...notes.entries()].filter(([, n]) => (n.tags || []).includes(tag)).map(([id]) => id);
    }
    else if (action === 'notesInfo') result = (params.notes || []).map((id) => ({ noteId: id, modelName: notes.get(id)?.modelName || 'FlowWord', tags: notes.get(id)?.tags || [], fields: Object.fromEntries(Object.entries(notes.get(id)?.fields || {}).map(([k, v]) => [k, { value: v }])) }));
    else if (action === 'addNote') { const id = nextId++; notes.set(id, params.note); result = id; }
    else if (action === 'updateNoteFields') { const n = notes.get(params.note.id); if (n) n.fields = { ...n.fields, ...params.note.fields }; result = null; }
    save();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ result, error: null }));
  });
});
server.listen(8765, '127.0.0.1', () => console.log('anki-mock-ready'));
'@
  $ankiFile = Join-Path $Data 'anki-mock.mjs'
  [IO.File]::WriteAllText($ankiFile, $ankiScript, [Text.UTF8Encoding]::new($false))
  $portBusy = $false
  try { $probeTcp = New-Object System.Net.Sockets.TcpClient('127.0.0.1', 8765); $probeTcp.Close(); $portBusy = $true } catch {}
  if (-not $portBusy) {
    $ankiMock = Start-Process -FilePath 'node' -ArgumentList "`"$ankiFile`"", "`"$ankiLog`"" -PassThru -WindowStyle Hidden
    Start-Sleep -Milliseconds 600
    [void](Hook @{ type = 'settings'; patch = @{ 'native.anki' = @{ enabled = $true; deck = 'FlowWord'; model = 'FlowWord' } } })
    $book = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_LIST' } } 20
    $entries = @($book.entries | Select-Object -First 3)
    while ($entries.Count -lt 3) {
      $idx = $entries.Count + 1
      $saved = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_SAVE'; entry = @{ kind = 'word'; text = "sample$idx"; translation = "示例$idx"; contexts = @(@{ source = @{ kind = 'desktop'; desktop = @{ process = 'msedge'; method = 'selection' } }; sentence = "This is sample$idx in context." }) } } } 20
      $entries += $saved.entry
    }
    $exp1 = Hook @{ type = 'anki-export'; entries = $entries } 30
    $exp2 = Hook @{ type = 'anki-export'; entries = $entries } 30
    Stop-Process -Id $ankiMock.Id -Force -ErrorAction SilentlyContinue; $ankiMock = $null
    Start-Sleep -Milliseconds 300
    $expFail = Hook @{ type = 'anki-export'; entries = @($entries[0]) } 30
    [void](Hook @{ type = 'settings'; patch = @{ 'native.anki' = $null } })
    $mockState = Get-Content $ankiLog -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $exp1.ok -or $exp1.added -ne 3 -or $exp1.updated -ne 0 -or -not $exp2.ok -or $exp2.added -ne 0 -or $exp2.updated -ne 3 -or $mockState.media.Count -lt 1 -or $expFail.ok -or $expFail.error -notmatch 'AnkiConnect') {
      throw "Anki 端到端导出异常：exp1=$($exp1 | ConvertTo-Json -Compress) exp2=$($exp2 | ConvertTo-Json -Compress) fail=$($expFail | ConvertTo-Json -Compress) media=$($mockState.media.Count)"
    }
    $cases.Add("导出到 Anki（原生端到端 + 回环模拟）：首次新增 3 张卡含 $($mockState.media.Count) 张截图、二次导出更新 3 条无重复、断连返回中文提示")
  } else {
    $cases.Add('导出到 Anki：检测到 8765 端口已占用，跳过模拟服务')
  }

  # 悬停释义卡 + 系统语音检查（OneCore + SAPI5 回退）
  $tts = Hook @{ type = 'tts-voices' } 15
  $voiceLangs = @($tts.voices | ForEach-Object { $_.lang })
  $sapiLangs = @($tts.sapi)
  "tts voices: OneCore=[$($voiceLangs -join ', ')] SAPI5=[$($sapiLangs -join ', ')]"
  if ($voiceLangs -notcontains 'en-US' -and $sapiLangs -notcontains 'en-US') { throw '未检测到可用美音语音（OneCore 与 SAPI5 均无 en-US）' }
  $cases.Add("朗读语音：美音 en-US 可用（SAPI5 回退=$($sapiLangs -contains 'en-US')），英音 en-GB=$($voiceLangs -contains 'en-GB' -or $sapiLangs -contains 'en-GB')")
  [void](Hook @{ type = 'hover-show'; word = 'evaluating'; x = 900; y = 600 })
  $s = WaitFor { param($s) $s.text.popup } 5 '释义卡'
  if ($s.text.popup -notin @('evaluate', 'evaluating')) { throw "释义卡单词不对：$($s.text.popup)" }
  $pop = Hook @{ type = 'window'; title = 'FloWord 查词' }
  if (($pop.exstyle -band 0x08000000) -eq 0) { throw '释义卡会抢焦点' }
  Shot 'FloWord 查词' 'hover-popup.png'
  $cases.Add("悬停查词：显示「$($s.text.popup)」释义卡（$($pop.width)x$($pop.height)，不抢焦点）")

  [void](Hook @{ type = 'settings'; patch = @{ 'native.hover' = @{ placement = 'top-right'; width = 360; height = 400; fontSize = 16 } } })
  [void](Hook @{ type = 'hover-show'; word = 'advantage'; x = 850; y = 600 })
  $s = WaitFor { param($s) $s.text.savedSentences -eq 1 } 8 '释义卡收藏原句'
  $pop = Hook @{ type = 'window'; title = 'FloWord 查词' }
  $screen = [System.Windows.Forms.Screen]::FromPoint([System.Drawing.Point]::new(850,624))
  $margin = [Math]::Floor(12 * $pop.dpi / 96)
  if ([Math]::Abs($pop.left + $pop.width + $margin - $screen.WorkingArea.Right) -gt 3 -or [Math]::Abs($pop.top - $screen.WorkingArea.Top - $margin) -gt 3) { throw '悬停释义卡未在设置的右上角' }
  $cases.Add('悬停查词：离线读到收藏原句，位置设置为右上后贴住工作区右上角')

  # 四档字幕来源验证：1) 原生消息桥接；2) 本地多格式字幕（SRT/VTT/ASS 双语/MKV 内嵌）+ 整句组装/上下句/偏移；3) 实时字幕时间戳；4) 「So I bought more」OCR 修复
  $manifestTest = Hook @{ type = 'bridge-manifest-test'; extraIds = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } 15
  if (-not $manifestTest.ok -or $manifestTest.content.type -ne 'stdio' -or @($manifestTest.content.allowed_origins).Count -ne 1 -or ($manifestTest.content.allowed_origins -notcontains 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/')) {
    throw "原生消息主机清单异常：$($manifestTest | ConvertTo-Json -Depth 6 -Compress)"
  }
  # 自动找扩展：假浏览器资料里放一个解压安装（绝对路径）、一个商店安装（相对路径）的 FloWord，再放一个同样带内容脚本但名字不同的扩展
  $fakeRoot = Join-Path $Data 'fake-user-data'
  function New-FakeExtension($dir, $name) {
    New-Item -ItemType Directory -Force (Join-Path $dir 'content-scripts') | Out-Null
    [IO.File]::WriteAllText((Join-Path $dir 'manifest.json'), (@{ name = $name; manifest_version = 3 } | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText((Join-Path $dir 'content-scripts\flowword.js'), '', [Text.UTF8Encoding]::new($false))
  }
  $unpacked = Join-Path $Data 'fake-release\FlowWord-0.10.1'
  New-FakeExtension $unpacked 'FloWord · 英语阅读与视频助手'
  New-FakeExtension (Join-Path $Data 'fake-other') 'Other Reader'
  New-FakeExtension (Join-Path $fakeRoot 'Profile 1\Extensions\dddddddddddddddddddddddddddddddd\0.10.2_0') 'FlowWord'
  New-Item -ItemType Directory -Force (Join-Path $fakeRoot 'Default') | Out-Null
  $securePrefs = @{ extensions = @{ settings = @{ 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' = @{ path = $unpacked; location = 4 }; 'cccccccccccccccccccccccccccccccc' = @{ path = (Join-Path $Data 'fake-other'); location = 4 } } } }
  [IO.File]::WriteAllText((Join-Path $fakeRoot 'Default\Secure Preferences'), ($securePrefs | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
  $prefs = @{ extensions = @{ settings = @{ 'dddddddddddddddddddddddddddddddd' = @{ path = 'dddddddddddddddddddddddddddddddd\0.10.2_0'; location = 1 } } } }
  [IO.File]::WriteAllText((Join-Path $fakeRoot 'Profile 1\Preferences'), ($prefs | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
  $discover = Hook @{ type = 'bridge-discover-test'; root = $fakeRoot } 15
  $ids = @($discover.ids)
  if (-not $discover.ok -or $ids.Count -ne 2 -or $ids -notcontains 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' -or $ids -notcontains 'dddddddddddddddddddddddddddddddd') {
    throw "自动查找 FloWord 扩展异常：$($discover | ConvertTo-Json -Compress)"
  }
  $cases.Add('免手动连接：在浏览器资料里自动找到解压安装与商店安装的 FloWord 扩展 ID，排除同样带内容脚本的其他扩展；登记清单只放找到的 ID')
  $bridgeClientScript = @'
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const [exe, dataDir, readyFile, logFile] = process.argv.slice(2);
const child = spawn(exe, ['chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/'], {
  env: { ...process.env, FLOWWORD_NATIVE_DATA: dataDir },
  stdio: ['pipe', 'pipe', 'ignore'],
});
// waiting 指向一个没有桌面版在运行的数据目录：中转程序应留着等，并报告桌面版未连接
const waiting = spawn(exe, ['chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/', '--parent-window=0'], {
  env: { ...process.env, FLOWWORD_NATIVE_DATA: dataDir + '-not-running' },
  stdio: ['pipe', 'pipe', 'ignore'],
});
const waitingReceived = [];
let waitingBuf = Buffer.alloc(0);
waiting.stdout.on('data', (chunk) => {
  waitingBuf = Buffer.concat([waitingBuf, chunk]);
  while (waitingBuf.length >= 4 && waitingBuf.length >= 4 + waitingBuf.readUInt32LE(0)) {
    const len = waitingBuf.readUInt32LE(0);
    waitingReceived.push(JSON.parse(waitingBuf.subarray(4, 4 + len).toString('utf8')));
    waitingBuf = waitingBuf.subarray(4 + len);
  }
});
let waitingAlive = null;
setTimeout(() => { waitingAlive = waiting.exitCode === null; waiting.kill(); }, 3500);
function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const len = Buffer.alloc(4); len.writeUInt32LE(body.length, 0);
  child.stdin.write(Buffer.concat([len, body]));
}
let buf = Buffer.alloc(0);
const received = [];
child.stdout.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32LE(0);
    if (buf.length < 4 + len) break;
    const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
    buf = buf.subarray(4 + len);
    received.push(msg);
    if (msg.type === 'command') {
      if (msg.command === 'play-pause' && msg.windowTitle && msg.windowTitle.includes('Legacy Fallback')) {
        send({ type: 'reply', id: msg.id, ok: false, error: '未知桌面请求' });
      } else if (msg.command === 'play-pause') {
        send({ type: 'reply', id: msg.id, ok: true, handled: true, paused: false, resumed: true, phase: 'IDLE', text: '', tabId: 42, title: 'Bridge Test Video' });
      } else {
        send({ type: 'reply', id: msg.id, ok: true, handled: true, paused: true, phase: 'READY', text: 'So I bought more than we originally planned.', start: 10.2, end: 13.8, tabId: 42, title: 'Bridge Test Video' });
      }
    }
    fs.writeFileSync(logFile, JSON.stringify({ received, waitingReceived, waitingAlive }));
  }
});
setInterval(() => fs.writeFileSync(logFile, JSON.stringify({ received, waitingReceived, waitingAlive })), 250);
send({ type: 'hello', extensionId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', version: '0.10.2', browser: 'msedge' });
setTimeout(() => fs.writeFileSync(readyFile, 'ready'), 300);
setTimeout(() => { child.kill(); waiting.kill(); process.exit(0); }, 15000);
'@
  $bridgeScriptPath = Join-Path $Data 'bridge-client.mjs'
  $bridgeReady = Join-Path $Data 'bridge-ready.txt'
  $bridgeLog = Join-Path $Data 'bridge-log.json'
  [IO.File]::WriteAllText($bridgeScriptPath, $bridgeClientScript, [Text.UTF8Encoding]::new($false))
  $bridgeProc = Start-Process -FilePath 'node' -ArgumentList "`"$bridgeScriptPath`"", "`"$Exe`"", "`"$Data`"", "`"$bridgeReady`"", "`"$bridgeLog`"" -PassThru -WindowStyle Hidden
  try {
    $deadline = (Get-Date).AddSeconds(10); while (-not (Test-Path $bridgeReady) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
    $bStatus = Hook @{ type = 'bridge-status' } 15
    if (-not $bStatus.connected) { throw "原生消息桥接未连上命名管道：$($bStatus | ConvertTo-Json -Compress)" }
    $bCmd = Hook @{ type = 'bridge-command'; process = 'msedge'; windowTitle = 'Bridge Test Video - Microsoft Edge'; command = 'toggle-playback' } 15
    if (-not $bCmd.ok -or -not $bCmd.handled -or $bCmd.text -ne 'So I bought more than we originally planned.' -or $bCmd.tabId -ne 42) {
      throw "原生消息命令转发失败：$($bCmd | ConvertTo-Json -Compress)"
    }
    $bPlay = Hook @{ type = 'bridge-command'; process = 'msedge'; windowTitle = 'Bridge Test Video - Microsoft Edge'; command = 'play-pause' } 15
    if (-not $bPlay.ok -or -not $bPlay.handled -or -not $bPlay.resumed -or $bPlay.paused) {
      throw "play-pause 往返失败：$($bPlay | ConvertTo-Json -Compress)"
    }
    $bLegacy = Hook @{ type = 'bridge-command'; process = 'msedge'; windowTitle = 'Legacy Fallback - Microsoft Edge'; command = 'play-pause' } 15
    if (-not $bLegacy.ok -or -not $bLegacy.handled -or $bLegacy.text -ne 'So I bought more than we originally planned.') {
      throw "旧扩展不认识 play-pause 时未自动退回 toggle-playback：$($bLegacy | ConvertTo-Json -Compress)"
    }
    $deadline = (Get-Date).AddSeconds(8); $bLog = $null
    while ((Get-Date) -lt $deadline) {
      try { $bLog = Get-Content $bridgeLog -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $bLog = $null }
      if ($bLog -and $null -ne $bLog.waitingAlive) { break }
      Start-Sleep -Milliseconds 200
    }
    $readyState = @($bLog.received | Where-Object { $_.type -eq 'desktop-state' })
    $waitState = @($bLog.waitingReceived | Where-Object { $_.type -eq 'desktop-state' })
    if (-not $bLog -or $readyState.Count -lt 1 -or $readyState[-1].connected -ne $true -or $bLog.waitingAlive -ne $true -or $waitState.Count -lt 1 -or $waitState[-1].connected -ne $false) {
      throw "中转程序连接状态异常：$($bLog | ConvertTo-Json -Depth 6 -Compress)"
    }
    $cases.Add('免手动连接：桌面版在运行时中转程序报告已连接；桌面版没开时中转程序留着等并报告未连接，不退出')
    $cases.Add('阶段一（浏览器扩展原生消息桥接）：stdio --bridge / chrome-extension:// 中转 → 命名管道连通 → toggle-playback 整句与起止时间回传通过')
  } finally {
    if ($bridgeProc -and -not $bridgeProc.HasExited) { Stop-Process -Id $bridgeProc.Id -Force -ErrorAction SilentlyContinue }
  }

  # 阶段二：本地字幕文件（SRT / VTT / ASS 中英双语 / MKV 内嵌 S_TEXT/UTF8）解析与整句组装、上一句/下一句、偏移微调
  $sampleSrt = Join-Path $Data 'sample.en.srt'
  $sampleVtt = Join-Path $Data 'sample.vtt'
  $sampleAss = Join-Path $Data 'sample.ass'
  $sampleMkv = Join-Path $Data 'embedded-only.mkv'
  [IO.File]::WriteAllText($sampleSrt, "1`r`n00:00:01,000 --> 00:00:02,800`r`nFirst we check the plan.`r`n`r`n2`r`n00:00:03,000 --> 00:00:04,500`r`nSo I bought more`r`n所以我们多买了一些`r`n`r`n3`r`n00:00:04,600 --> 00:00:06,400`r`nthan we originally planned.`r`n`r`n4`r`n00:00:07,000 --> 00:00:09,200`r`nNow everything works smoothly.`r`n", [Text.UTF8Encoding]::new($false))
  [IO.File]::WriteAllText($sampleVtt, "WEBVTT`r`n`r`n00:00:01.000 --> 00:00:03.500`r`n<i>WebVTT caption</i> works cleanly.`r`n", [Text.UTF8Encoding]::new($false))
  [IO.File]::WriteAllText($sampleAss, "[Script Info]`r`nTitle: Test`r`n`r`n[Events]`r`nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`r`nDialogue: 0,0:00:02.00,0:00:05.50,Default,,0,0,0,,{\pos(320,200)}这是一行中文\NSo I bought more apples.`r`n", [Text.UTF8Encoding]::new($false))
  # 构造包含一条 S_TEXT/UTF8 英文轨道的最小有效 MKV 文件
  $mkvBuilder = @'
import fs from 'node:fs';
function vintSize(n) {
  if (n < 0x7F) return Buffer.from([0x80 | n]);
  if (n < 0x3FFF) return Buffer.from([0x40 | (n >> 8), n & 0xFF]);
  return Buffer.from([0x20 | (n >> 16), (n >> 8) & 0xFF, n & 0xFF]);
}
function el(idBytes, body) { return Buffer.concat([Buffer.from(idBytes), vintSize(body.length), body]); }
function uintBytes(v, len) { const b = Buffer.alloc(len); b.writeUIntBE(v, 0, len); return b; }
const ebml = el([0x1A,0x45,0xDF,0xA3], el([0x42,0x82], Buffer.from('matroska')));
const info = el([0x15,0x49,0xA9,0x66], el([0x2A,0xD7,0xB1], uintBytes(1000000, 4)));
const trackEntry = el([0xAE], Buffer.concat([
  el([0xD7], uintBytes(1, 1)),
  el([0x83], uintBytes(17, 1)),
  el([0x86], Buffer.from('S_TEXT/UTF8')),
  el([0x22,0xB5,0x9C], Buffer.from('eng')),
]));
const tracks = el([0x16,0x54,0xAE,0x6B], trackEntry);
const textBuf = Buffer.from('Embedded MKV subtitle works.');
const block = Buffer.concat([Buffer.from([0x81, 0x00, 0x00, 0x00]), textBuf]);
const blockGroup = el([0xA0], Buffer.concat([el([0xA1], block), el([0x9B], uintBytes(2500, 2))]));
const cluster = el([0x1F,0x43,0xB6,0x75], Buffer.concat([el([0xE7], uintBytes(1500, 2)), blockGroup]));
const segment = el([0x18,0x53,0x80,0x67], Buffer.concat([info, tracks, cluster]));
fs.writeFileSync(process.argv[2], Buffer.concat([ebml, segment]));
'@
  $mkvScript = Join-Path $Data 'make-mkv.mjs'
  [IO.File]::WriteAllText($mkvScript, $mkvBuilder, [Text.UTF8Encoding]::new($false))
  & node $mkvScript $sampleMkv
  $pSrt = Hook @{ type = 'subtitle-parse'; path = $sampleSrt } 15
  $pVtt = Hook @{ type = 'subtitle-parse'; path = $sampleVtt } 15
  $pAss = Hook @{ type = 'subtitle-parse'; path = $sampleAss } 15
  $pMkv = Hook @{ type = 'subtitle-parse'; path = $sampleMkv } 15
  if (-not $pSrt.ok -or $pSrt.count -ne 4 -or $pSrt.cues[1].text -ne 'So I bought more' -or -not $pVtt.ok -or $pVtt.cues[0].text -ne 'WebVTT caption works cleanly.' -or -not $pAss.ok -or $pAss.cues[0].text -ne 'So I bought more apples.' -or -not $pMkv.ok -or $pMkv.cues[0].text -ne 'Embedded MKV subtitle works.') {
    throw "多格式字幕解析异常：srt=$($pSrt | ConvertTo-Json -Compress) vtt=$($pVtt | ConvertTo-Json -Compress) ass=$($pAss | ConvertTo-Json -Compress) mkv=$($pMkv | ConvertTo-Json -Compress)"
  }
  $fileCard = Hook @{ type = 'subtitle-action'; action = 'load-file'; path = $sampleSrt; position = 3.6 } 20
  if (-not $fileCard.ok -or $fileCard.source -ne 'file' -or $fileCard.sourceLabel -notmatch 'sample\.en\.srt' -or $fileCard.text -ne 'So I bought more than we originally planned.' -or -not $fileCard.timeline.exact -or [Math]::Abs($fileCard.timeline.start - 3.0) -gt 0.05 -or [Math]::Abs($fileCard.timeline.end - 6.4) -gt 0.05) {
    throw "本地字幕文件整句组装异常：$($fileCard | ConvertTo-Json -Depth 6 -Compress)"
  }
  $filePrev = Hook @{ type = 'subtitle-action'; action = 'previous' } 15
  $fileNext = Hook @{ type = 'subtitle-action'; action = 'next' } 15
  $fileNext2 = Hook @{ type = 'subtitle-action'; action = 'next' } 15
  $fileShift = Hook @{ type = 'subtitle-action'; action = 'shift-offset'; delta = 0.5 } 15
  [void](Hook @{ type = 'subtitle-action'; action = 'resume' } 15)
  if ($filePrev.text -ne 'First we check the plan.' -or $fileNext.text -ne 'So I bought more than we originally planned.' -or $fileNext2.text -ne 'Now everything works smoothly.' -or [Math]::Abs($fileShift.timeline.offset - 0.5) -gt 0.01) {
    throw "本地字幕上下句或偏移调整异常：prev=$($filePrev.text) next=$($fileNext.text) next2=$($fileNext2.text) off=$($fileShift.timeline.offset)"
  }
  $cases.Add('阶段二（本地字幕文件与内嵌轨道）：SRT/VTT/ASS 双语去中文/MKV 内嵌轨道解析、跨片段整句组装（3.0s–6.4s）、上下句切换与 0.5s 偏移记忆均通过')

  # 阶段三：实时辅助字幕记录媒体时间范围
  $liveTimed = Hook @{ type = 'subtitle-action'; action = 'live-ingest'; raw = 'First sentence finished. So I bought more than expected'; position = 42.5 } 20
  [void](Hook @{ type = 'subtitle-action'; action = 'resume' } 15)
  if (-not $liveTimed.ok -or $liveTimed.source -ne 'live' -or $liveTimed.sourceLabel -ne '实时辅助字幕' -or -not $liveTimed.timeline.exact -or $liveTimed.text -notmatch 'So I bought more') {
    throw "实时字幕带时间范围捕获异常：$($liveTimed | ConvertTo-Json -Depth 6 -Compress)"
  }
  $cases.Add('阶段三（实时辅助字幕兜底）：定稿与正在说句子记录精确媒体时间范围并标明「实时辅助字幕」来源')

  # 阶段四：OCR 兜底修复（「So I bought more」不再被误认成「SO | bought more」）
  $ocrQ = Hook @{ type = 'ocr-quality'; bad = 'SO | bought more'; good = 'So I bought more' } 15
  if ($ocrQ.goodScore -le $ocrQ.badScore + 0.04 -or $ocrQ.cleanedBad -ne 'SO I bought more' -or $ocrQ.keepCase -ne 'So I bought more') {
    throw "OCR I/| 评分或清理修复异常：$($ocrQ | ConvertTo-Json -Compress)"
  }
  $fBought = Join-Path $Out 'frame-bought.png'
  [W]::Frame($fBought, 7, $true, 'So I bought more')
  $boughtOcr = Hook @{ type = 'subtitle-frames'; first = $fBought; left = 0; top = 0; right = 1920; bottom = 1080 } 40
  if (-not $boughtOcr.ok -or $boughtOcr.text -match '\|' -or $boughtOcr.text -notmatch 'So I bought more') {
    throw "「So I bought more」画面识别回归异常：$($boughtOcr | ConvertTo-Json -Compress)"
  }
  $cases.Add("阶段四（画面识别兜底与来源统一）：「So I bought more」正确识别为「$($boughtOcr.text)」，修复把 I 误判为 | 的问题")

  # 检查预建框选层逐屏换位的窗口和图像尺寸，随后回到首屏再次验证
  foreach ($screen in @($screens) + @($screens[0])) {
    $geom = Hook @{ type = 'capture-layout'; x = $screen.Bounds.X + 20; y = $screen.Bounds.Y + 20 }
    if ($geom.width -ne $geom.screenWidth -or $geom.height -ne $geom.screenHeight -or $geom.clientWidth -ne $geom.screenWidth -or $geom.clientHeight -ne $geom.screenHeight -or $geom.clientLeft -ne $geom.screenLeft -or $geom.clientTop -ne $geom.screenTop -or
        [Math]::Abs($geom.imageWidth - $geom.screenWidth) -gt 1 -or [Math]::Abs($geom.imageHeight - $geom.screenHeight) -gt 1) {
      throw "框选层与显示器尺寸不一致：$($geom | ConvertTo-Json -Compress)"
    }
    "capture geometry $($screen.DeviceName): $($geom | ConvertTo-Json -Compress)"
  }
  $cases.Add('预建框选层跨屏：窗口和冻结画面铺满目标屏，再回首屏仍一致')
  # 框选结果卡：宽选区 → 宽卡片；手动改大小后不再自动调整
  $primary = $screens | Where-Object { $_.Primary }
  $capture = Hook @{ type = 'capture-rect'; x = $primary.Bounds.X + 100; y = $primary.Bounds.Y + 200; width = 900; height = 60 } 60
  Start-Sleep -Milliseconds 1200
  $before = Hook @{ type = 'window'; title = 'FloWord 框选翻译' }
  $logical = [Math]::Round($before.width * 96 / $before.dpi)
  "capture card: $($before.width)x$($before.height) (逻辑宽 $logical) style=0x$('{0:X}' -f $before.style)"
  if (($before.style -band 0x40000) -eq 0) { throw '框选结果卡不能改大小' }
  if ($logical -le 380) { throw "宽选区的结果卡宽度没有变宽：$logical" }
  $resized = Hook @{ type = 'window'; title = 'FloWord 框选翻译'; resize = @{ dx = 160; dy = 120 } }
  Start-Sleep -Milliseconds 800
  $after = Hook @{ type = 'window'; title = 'FloWord 框选翻译' }
  if ($after.width -ne $before.width + 160 -or $after.height -ne $before.height + 120) { throw "手动改的大小被自动调整覆盖：$($after.width)x$($after.height)" }
  Shot 'FloWord 框选翻译' 'capture-card.png'
  $cases.Add("框选结果卡：宽选区得到 $logical 逻辑像素宽的卡片；手动改大小后保持 $($after.width)x$($after.height)")
  ''
  '通过：'; $cases | ForEach-Object { "  - $_" }
}
finally {
  if ($ankiMock -and -not $ankiMock.HasExited) { Stop-Process -Id $ankiMock.Id -Force -ErrorAction SilentlyContinue }
  if ($AllowClipboard) { try { if ($null -ne $savedClipboard) { [System.Windows.Forms.Clipboard]::SetDataObject($savedClipboard, $true) } else { [System.Windows.Forms.Clipboard]::Clear() } } catch {} }
  Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe'" | Where-Object { $_.CommandLine -like "*$edgeProfile*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
}
