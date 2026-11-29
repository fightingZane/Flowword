# 界面截图核对脚本（隔离实例、不抢键盘焦点）：覆盖深浅两套主题 × 宽/窄两种窗口宽度 × 全部主页面 + 设置搜索 + 深色浮动窗口
param(
  [string]$Exe = '',
  [string]$Out = 'test-results/native/ui'
)
$ErrorActionPreference = 'Stop'
if (-not $Exe) {
  $debugExe = Join-Path $PSScriptRoot '..\FlowWord\bin\x64\Debug\net10.0-windows10.0.19041.0\win-x64\FlowWord.exe'
  $pubExe = Join-Path $PSScriptRoot '..\publish\FlowWord.exe'
  $Exe = if (Test-Path $debugExe) { (Resolve-Path $debugExe).Path } else { (Resolve-Path $pubExe).Path }
}
$Out = [IO.Path]::GetFullPath($Out)
$Data = Join-Path ([IO.Path]::GetTempPath()) ("flowword-ui-shots-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$SignalName = "FlowWord.Native.UiShots." + [Guid]::NewGuid().ToString('N')

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Drawing; using System.Drawing.Imaging;
public static class UiShot {
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static void Aware() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
  public static string Save(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r); int w = r.R - r.L, hh = r.B - r.T; if (w <= 0 || hh <= 0) return "empty";
    using (var bmp = new Bitmap(w, hh, PixelFormat.Format32bppArgb)) { using (var g = Graphics.FromImage(bmp)) { var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); } bmp.Save(path, ImageFormat.Png); }
    return w + "x" + hh;
  }
}
"@ -ReferencedAssemblies System.Drawing
[UiShot]::Aware()

$A = [System.Windows.Automation.AutomationElement]; $C = [System.Windows.Automation.PropertyCondition]; $T = [System.Windows.Automation.TreeScope]
function Find($root, $name, $timeout = 10) {
  $deadline = (Get-Date).AddSeconds($timeout)
  while ((Get-Date) -lt $deadline) {
    $e = $root.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, $name)))
    if ($e) { return $e }
    Start-Sleep -Milliseconds 150
  }
  throw "找不到界面元素：$name"
}
function Window($process, $title, $timeout = 20) {
  $deadline = (Get-Date).AddSeconds($timeout)
  while ((Get-Date) -lt $deadline) {
    $w = $A::RootElement.FindAll($T::Children, (New-Object $C($A::ProcessIdProperty, $process.Id))) | Where-Object { $_.Current.Name -eq $title } | Select-Object -First 1
    if ($w) { return $w }
    Start-Sleep -Milliseconds 150
  }
  throw "找不到窗口：$title"
}
function Hook($command, $timeout = 30) {
  $result = Join-Path $Data 'test-result.json'; Remove-Item $result -ErrorAction SilentlyContinue
  [IO.File]::WriteAllText((Join-Path $Data 'test-command.json'), ($command | ConvertTo-Json -Depth 8 -Compress), [Text.UTF8Encoding]::new($false))
  $signal = [Threading.EventWaitHandle]::OpenExisting($SignalName); [void]$signal.Set()
  $deadline = (Get-Date).AddSeconds($timeout)
  while (-not (Test-Path $result) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path $result)) { throw "测试命令超时：$($command.type)" }
  return Get-Content $result -Raw -Encoding UTF8 | ConvertFrom-Json
}

New-Item -ItemType Directory -Force $Out, $Data | Out-Null
[IO.File]::WriteAllText((Join-Path $Data 'settings.json'), '{"native.onboarded":true,"native.theme":"light"}', [Text.UTF8Encoding]::new($false))
$env:FLOWWORD_NATIVE_DATA = $Data
$env:FLOWWORD_NATIVE_TEST = '1'
$env:FLOWWORD_NATIVE_NO_ACTIVATE = '1'
$env:FLOWWORD_NATIVE_TEST_SIGNAL = $SignalName

$p = Start-Process -FilePath $Exe -PassThru
$count = 0
try {
  $main = Window $p 'FloWord' 30
  $h = [IntPtr]$main.Current.NativeWindowHandle
  Start-Sleep -Seconds 2
  $dpi = [UiShot]::GetDpiForWindow($h); $scale = if ($dpi -gt 0) { $dpi / 96.0 } else { 1.0 }

  # 写入几条样例词句，确保单词本与复习页内容完整
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  foreach ($sample in @(
    @{ kind = 'word'; text = 'resilient'; lemma = 'resilient'; translation = '有韧性的；能迅速恢复的'; partOfSpeech = '形容词'; examTags = @('六级'); tags = @('样例'); createdAt = $now; updatedAt = $now; contexts = @() },
    @{ kind = 'phrase'; text = 'carry out'; lemma = 'carry out'; translation = '执行；实施'; partOfSpeech = '短语'; examTags = @('短语动词'); tags = @('样例'); createdAt = $now; updatedAt = $now; contexts = @() },
    @{ kind = 'sentence'; text = 'It is the details that matter.'; lemma = 'It is the details that matter.'; translation = '真正重要的是细节。'; partOfSpeech = '句子'; examTags = @('语法结构'); tags = @('样例'); createdAt = $now; updatedAt = $now; contexts = @() }
  )) {
    [void](Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_SAVE'; entry = $sample } })
  }

  $pages = @('home', 'lookup', 'wordbook', 'review', 'video', 'screen', 'settings', 'help')
  $widths = @(
    @{ tag = 'wide'; w = [int][Math]::Round(1112 * $scale); h = [int][Math]::Round(791 * $scale) },
    @{ tag = 'narrow'; w = [int][Math]::Round(741 * $scale); h = [int][Math]::Round(760 * $scale) }
  )

  foreach ($theme in @('light', 'dark')) {
    [void](Hook @{ type = 'theme'; value = $theme })
    foreach ($sz in $widths) {
      # 连续设两次窗口尺寸，避免跨 DPI 时系统二次缩放
      [void](Hook @{ type = 'resize-main'; width = $sz.w; height = $sz.h })
      [void](Hook @{ type = 'resize-main'; width = $sz.w; height = $sz.h })
      foreach ($pg in $pages) {
        $paramValue = if ($pg -eq 'lookup') { 'resilient' } else { $null }
        [void](Hook @{ type = 'open'; page = $pg; parameter = $paramValue }); Start-Sleep -Milliseconds 350
        $file = Join-Path $Out "$theme-$($sz.tag)-$pg.png"
        [void][UiShot]::Save($h, $file)
        $count++
      }
    }
  }

  # 深色宽屏下验证设置页跨分类搜索（用 UIA ValuePattern 直接填值，不模拟键盘）
  [void](Hook @{ type = 'resize-main'; width = [int][Math]::Round(1112 * $scale); height = [int][Math]::Round(791 * $scale) })
  [void](Hook @{ type = 'open'; page = 'settings' }); Start-Sleep -Milliseconds 350
  $searchBox = Find $main '搜索设置' 10
  $edit = $searchBox.FindFirst($T::Descendants, (New-Object $C($A::IsValuePatternAvailableProperty, $true)))
  if (-not $edit) { $edit = $searchBox }
  $vp = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  foreach ($pair in @(
    @{ q = '快捷'; name = 'dark-search-hotkey.png' },
    @{ q = '字幕'; name = 'dark-search-subtitle.png' },
    @{ q = '更新'; name = 'dark-search-update.png' },
    @{ q = '不存在的词xyz'; name = 'dark-search-empty.png' }
  )) {
    $vp.SetValue($pair.q); Start-Sleep -Milliseconds 300
    [void][UiShot]::Save($h, (Join-Path $Out $pair.name))
    $count++
  }
  $vp.SetValue('')

  # 深色主题浮动窗口核对（悬停查词卡 + 划词工具条 + 划词卡）
  [void](Hook @{ type = 'hover-show'; word = 'resilient'; x = 320; y = 320 })
  $hoverWin = Window $p 'FloWord 查词' 10
  [void][UiShot]::Save([IntPtr]$hoverWin.Current.NativeWindowHandle, (Join-Path $Out 'dark-float-hover.png')); $count++

  [void](Hook @{ type = 'select'; text = 'It is the details that matter.'; x = 360; y = 360 })
  $barWin = Window $p 'FloWord 划词' 10
  [void][UiShot]::Save([IntPtr]$barWin.Current.NativeWindowHandle, (Join-Path $Out 'dark-float-bar.png')); $count++

  [void](Hook @{ type = 'bar-translate' })
  $cardWin = Window $p 'FloWord 卡片' 10
  [void][UiShot]::Save([IntPtr]$cardWin.Current.NativeWindowHandle, (Join-Path $Out 'dark-float-card.png')); $count++
  [void](Hook @{ type = 'selection-close' })

  "PASS ui-shots: 已产出 $count 张截图到 $Out"
} finally {
  if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force }
  Remove-Item -Recurse -Force $Data -ErrorAction SilentlyContinue
}
