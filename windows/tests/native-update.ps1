# 应用内更新检查：本机仿 GitHub 发布源 → 手动检查找到新版本 → SHA-256 不符的包被拒 → 下载并安装 → 重启后文件已替换；
# 自动更新：后台检查并下载 → 下次启动时安装；有已下载的新版本时退出即安装。程序复制到临时目录运行，不碰原发布目录与真实数据
param([string]$Exe, [string]$Out, [string]$Data, [string]$Fixture)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Drawing; using System.Drawing.Imaging;
public static class UpdateShot {
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static void Aware() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
  public static string Save(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r); int w = r.R - r.L, hh = r.B - r.T; if (w <= 0 || hh <= 0) return "empty";
    using (var bmp = new Bitmap(w, hh, PixelFormat.Format32bppArgb)) { using (var g = Graphics.FromImage(bmp)) { var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); } bmp.Save(path, ImageFormat.Png); }
    return w + "x" + hh;
  }
}
"@ -ReferencedAssemblies System.Drawing
[UpdateShot]::Aware()
$A = [System.Windows.Automation.AutomationElement]; $C = [System.Windows.Automation.PropertyCondition]; $T = [System.Windows.Automation.TreeScope]
function Find($root, $name, $timeout = 10) { $deadline = (Get-Date).AddSeconds($timeout); while ((Get-Date) -lt $deadline) { $e = $root.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, $name))); if ($e) { return $e }; Start-Sleep -Milliseconds 200 }; throw "找不到界面元素：$name" }
function Window($process, $title, $timeout = 15) { $deadline = (Get-Date).AddSeconds($timeout); while ((Get-Date) -lt $deadline) { $w = $A::RootElement.FindAll($T::Children, (New-Object $C($A::ProcessIdProperty, $process.Id))) | Where-Object { $_.Current.Name -eq $title } | Select-Object -First 1; if ($w) { return $w }; Start-Sleep -Milliseconds 200 }; throw "找不到窗口：$title" }
function Press($element) { $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
function Hook($command, $timeout = 40) {
  $result = Join-Path $Data 'test-result.json'; Remove-Item $result -ErrorAction SilentlyContinue
  [IO.File]::WriteAllText((Join-Path $Data 'test-command.json'), ($command | ConvertTo-Json -Depth 8 -Compress), [Text.UTF8Encoding]::new($false))
  $signal = [Threading.EventWaitHandle]::OpenExisting($(if ($env:FLOWWORD_NATIVE_TEST_SIGNAL) { $env:FLOWWORD_NATIVE_TEST_SIGNAL } else { 'FlowWord.Native.Test' })); [void]$signal.Set()
  $deadline = (Get-Date).AddSeconds($timeout); while (-not (Test-Path $result) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path $result)) { throw "测试命令超时：$($command.type)" }
  return Get-Content $result -Raw -Encoding UTF8 | ConvertFrom-Json
}
function WaitFor($what, [scriptblock]$check, $timeout = 60) { $deadline = (Get-Date).AddSeconds($timeout); while ((Get-Date) -lt $deadline) { $value = & $check; if ($value) { return $value }; Start-Sleep -Milliseconds 300 }; throw "等待超时：$what" }
function Installed($except) { Get-Process FlowWord -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installExe -and $_.Id -ne $except } | Select-Object -First 1 }
function Copy-Tree($from, $to) { robocopy $from $to /E /NFL /NDL /NJH /NJS /NP /R:2 /W:1 | Out-Null; if ($LASTEXITCODE -ge 8) { throw "复制目录失败（robocopy $LASTEXITCODE）：$from" } }
$utf8 = [Text.UTF8Encoding]::new($false)

$cases = New-Object System.Collections.Generic.List[string]
$feed = $env:FLOWWORD_UPDATE_FIXTURE_ROOT
if (-not $feed) { throw '缺少 FLOWWORD_UPDATE_FIXTURE_ROOT（请通过 node windows/tests/run.mjs 运行）' }
$pack = Join-Path $PSScriptRoot '..\..\scripts\package-native.mjs'
$work = Join-Path ([IO.Path]::GetTempPath()) ('flowword-update-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$install = Join-Path $work 'install'; $next = Join-Path $work 'next'; $installExe = Join-Path $install 'FlowWord.exe'
New-Item -ItemType Directory -Force $Out, $Data, $work | Out-Null
$source = Split-Path -Parent (Resolve-Path $Exe)
$processes = New-Object System.Collections.Generic.List[object]
try {
  # 旧安装：带旧版文件清单；stale-old.txt 只在旧清单里（应被清理），user-note.txt 是清单外的用户文件（应保留）
  Copy-Tree $source $install
  [IO.File]::WriteAllText((Join-Path $install 'stale-old.txt'), 'old', $utf8)
  node $pack --source $install --manifest-only --version 0.0.1 | Out-Null; if ($LASTEXITCODE -ne 0) { throw '写旧版清单失败' }
  [IO.File]::WriteAllText((Join-Path $install 'user-note.txt'), 'mine', $utf8)
  # 新版本：同一份程序加一个标记文件，打包成 99.0.0
  Copy-Tree $source $next
  Remove-Item (Join-Path $next 'app-files.json') -ErrorAction SilentlyContinue
  [IO.File]::WriteAllText((Join-Path $next 'update-marker.txt'), '99.0.0', $utf8)
  node $pack --source $next --out $feed --version 99.0.0 --notes "测试更新：新增标记文件" | Out-Null; if ($LASTEXITCODE -ne 0) { throw '打包测试更新失败' }
  $manifestPath = Join-Path $feed 'floword-update.json'
  $good = Get-Content $manifestPath -Raw -Encoding UTF8
  $bad = $good -replace '"sha256":\s*"[0-9a-f]{64}"', ('"sha256": "' + ('0' * 64) + '"')
  [IO.File]::WriteAllText($manifestPath, $bad, $utf8)
  $cases.Add("打包：文件清单与 99.0.0 安装包（$([Math]::Round((Get-Item (Join-Path $feed 'FloWord-99.0.0-win-x64.zip')).Length / 1MB, 1)) MB）")

  [IO.File]::WriteAllText((Join-Path $Data 'settings.json'), '{"native.onboarded":true,"native.update.mode":"manual"}', $utf8)
  $env:FLOWWORD_NATIVE_DATA = $Data; $env:FLOWWORD_NATIVE_TEST = '1'; $env:FLOWWORD_UPDATE_FEED = "${Fixture}update/releases"
  $p = Start-Process -FilePath $installExe -PassThru; $processes.Add($p)
  $main = Window $p 'FloWord' 30
  $h = [IntPtr]$main.Current.NativeWindowHandle
  Start-Sleep -Seconds 2
  $state = Hook @{ type = 'update-state' }
  if (-not $state.manual -or $state.scheduled -or $state.state -ne 'Idle') { throw "手动更新不应安排后台检查：$($state | ConvertTo-Json -Compress)" }
  $cases.Add('手动更新：启动后不在后台联网检查')

  # 手动检查：跳过草稿和没有更新清单的发布，找到 99.0.0
  [void](Hook @{ type = 'open'; page = 'settings'; parameter = 'update' }); Start-Sleep -Milliseconds 600
  $null = Find $main '更新方式' 10
  Press (Find $main '检查更新' 10)
  $null = Find $main '发现新版本 99.0.0' 20
  $null = Find $main '更新内容' 5
  [UpdateShot]::Save($h, "$Out\update-available.png") | Out-Null
  $cases.Add('检查更新：跳过草稿与无清单的发布，显示新版本、大小与更新内容')

  # 清单里的 SHA-256 与安装包不符：下载后丢弃，不进入待安装
  Press (Find $main '下载并安装' 10)
  $null = Find $main '更新没有完成' 60
  $state = Hook @{ type = 'update-state' }
  if ($state.error -notmatch 'SHA-256' -or $state.ready -or (Test-Path (Join-Path $Data 'Updates\staged-99.0.0*'))) { throw "校验失败的安装包没有被丢弃：$($state | ConvertTo-Json -Compress)" }
  $cases.Add("校验：SHA-256 不符的安装包被丢弃（$($state.error)）")

  # 正确的清单：下载 → 跟随跳转 → 核对 → 解压并逐个文件复核 → 待安装
  [IO.File]::WriteAllText($manifestPath, $good, $utf8)
  Press (Find $main '检查更新' 10)
  Press (Find $main '下载并安装' 20)
  $null = Find $main '新版本 99.0.0 已准备好' 90
  $state = Hook @{ type = 'update-state' }
  if (-not $state.ready -or -not (Test-Path (Join-Path $Data 'Updates\staged-99.0.0*\update-marker.txt'))) { throw "下载后没有进入待安装：$($state | ConvertTo-Json -Compress)" }
  [UpdateShot]::Save($h, "$Out\update-ready.png") | Out-Null
  $cases.Add('下载：跟随下载跳转、核对大小与 SHA-256，解压后逐个文件复核，进入待安装')

  # 立即重启并更新：旧进程退出 → 新版本的安装步骤替换文件 → 重新打开
  $restart = Find $main '立即重启并更新' 10
  try { Press $restart } catch [System.Runtime.InteropServices.COMException] { }   # 程序在点击过程中就退出了，UIA 会报 E_UNEXPECTED
  if (-not $p.WaitForExit(30000)) { throw '点「立即重启并更新」后旧版本没有退出' }
  $p2 = WaitFor '更新后重新打开' { Installed $p.Id } 90; $processes.Add($p2)
  $marker = Join-Path $install 'update-marker.txt'
  if (-not (Test-Path $marker) -or (Get-Content $marker -Raw) -ne '99.0.0') { throw '新版本文件没有装进安装目录' }
  if (Test-Path (Join-Path $install 'stale-old.txt')) { throw '旧清单里有、新清单里没有的文件没有清理' }
  if (-not (Test-Path (Join-Path $install 'user-note.txt'))) { throw '清单以外的用户文件被误删' }
  if ((Get-Content (Join-Path $install 'app-files.json') -Raw | ConvertFrom-Json).version -ne '99.0.0') { throw '安装目录的文件清单没有更新' }
  if (Test-Path (Join-Path $Data 'Updates\ready.json')) { throw '安装后待安装记录没有清除' }
  $main = Window $p2 'FloWord' 30
  Start-Sleep -Seconds 2
  $after = Hook @{ type = 'update-state' }
  if ($after.outcome -notmatch '更新到 99\.0\.0') { throw "重新打开后没有报告更新结果：$($after | ConvertTo-Json -Compress)" }
  $cases.Add("安装：旧版本退出后替换文件并重新打开（$($after.outcome)），清理旧文件、保留用户文件")

  # 自动更新：后台检查直接下载
  [void](Hook @{ type = 'settings'; patch = @{ 'native.update.mode' = 'auto' } })
  $auto = Hook @{ type = 'update-auto-now' } 120
  if ($auto.state -ne 'Ready' -or -not $auto.ready) { throw "自动更新没有下载到待安装：$($auto | ConvertTo-Json -Compress)" }
  $cases.Add('自动更新：后台检查发现新版本后直接下载，进入待安装')

  # 启动时安装：进程被直接结束（像关机），下次启动先安装再打开
  Stop-Process -Id $p2.Id -Force; [void]$p2.WaitForExit(10000)
  Remove-Item $marker
  $p3 = Start-Process -FilePath $installExe -PassThru; $processes.Add($p3)
  if (-not $p3.WaitForExit(30000)) { throw '启动时有待安装的新版本，但没有先交给安装步骤' }
  $p4 = WaitFor '启动时安装后重新打开' { Installed $p3.Id } 90; $processes.Add($p4)
  if (-not (Test-Path $marker)) { throw '启动时安装没有替换文件' }
  $null = Window $p4 'FloWord' 30
  Start-Sleep -Seconds 2
  $cases.Add('启动时安装：上次已下载好的新版本在显示界面前装好，然后自动打开')

  # 退出时安装：有已下载的新版本时，从托盘退出后安装，不再自动打开
  $auto = Hook @{ type = 'update-auto-now' } 120
  if ($auto.state -ne 'Ready') { throw "第二次自动下载失败：$($auto | ConvertTo-Json -Compress)" }
  Remove-Item $marker
  [void](Hook @{ type = 'quit' })
  if (-not $p4.WaitForExit(30000)) { throw '退出命令后进程没有结束' }
  $null = WaitFor '退出后安装' { Test-Path $marker } 60
  $null = WaitFor '安装步骤结束' { -not (Test-Path (Join-Path $Data 'Updates\ready.json')) } 30
  Start-Sleep -Seconds 3
  if (Installed 0) { throw '退出时安装不应重新打开程序' }
  $log = Get-Content (Join-Path $Data 'Updates\update.log') -Raw -Encoding UTF8
  if (([regex]::Matches($log, '已安装 \d+ 个文件')).Count -lt 3) { throw "安装日志次数不对：$log" }
  $cases.Add('退出时安装：退出后替换文件，不再自动打开；安装日志记录 3 次')

  "PASS update $($cases.Count)"; $cases | ForEach-Object { " - $_" }
} finally {
  foreach ($process in $processes) { try { if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force } } catch { } }
  Get-Process FlowWord -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path.StartsWith($work, [StringComparison]::OrdinalIgnoreCase) -or $_.Path.StartsWith($Data, [StringComparison]::OrdinalIgnoreCase)) } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 800
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  $env:FLOWWORD_UPDATE_FEED = $null
}
