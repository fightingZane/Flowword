# AI 讲解卡截图与状态核对（隔离实例、只认测试钩子的合成输入，不受真实鼠标影响）
# -Mode fake：用本机模拟后端走一遍划词工具条 → 讲解卡 → 逐字生成 → 表格 → 追问 → 停止 → 悬停查词（含词典未收录）→ 深色 → 设置页 / 查词页 / 屏幕取词页
# -Mode real：使用本机 HTTPS 夹具验证真实引擎、流式、取消和缓存，不调用付费模型
# -Mode card：只看划词卡（回归）。各步状态写在输出目录的 states.txt
param(
  [string]$Exe = '',
  [string]$Out = 'test-results/native/ask',
  [ValidateSet('fake', 'real', 'card')][string]$Mode = 'fake'
)
$ErrorActionPreference = 'Stop'
if (-not $Exe) {
  $debugExe = Join-Path $PSScriptRoot '..\FlowWord\bin\x64\Debug\net10.0-windows10.0.19041.0\win-x64\FlowWord.exe'
  $pubExe = Join-Path $PSScriptRoot '..\publish\FlowWord.exe'
  $Exe = if (Test-Path $debugExe) { (Resolve-Path $debugExe).Path } else { (Resolve-Path $pubExe).Path }
}
$Out = [IO.Path]::GetFullPath($Out)
$Data = Join-Path ([IO.Path]::GetTempPath()) ("flowword-ask-shots-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$SignalName = "FlowWord.Native.AskShots." + [Guid]::NewGuid().ToString('N')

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
$env:FLOWWORD_EXPLAIN_FAKE = if ($Mode -eq 'real') { '' } else { '1' }
$env:FLOWWORD_NATIVE_SYNTHETIC_INPUT = '1'
$log = Join-Path $Out 'states.txt'
Set-Content $log '' -Encoding UTF8
function Shot($title, $name) { $w = Window $p $title 10; [void][UiShot]::Save([IntPtr]$w.Current.NativeWindowHandle, (Join-Path $Out $name)) }
function Log($label, $value) { ("== $label`n" + ($value | ConvertTo-Json -Depth 8)) | Add-Content $log -Encoding UTF8 }
function Require($condition, $message) { if (-not $condition) { throw $message } }

$fixture = $null
$p = $null
try {
  if ($Mode -eq 'real') {
    $openssl = (Get-Command openssl.exe -ErrorAction SilentlyContinue).Source
    if (-not $openssl) {
      $git = (Get-Command git.exe).Source
      $openssl = Join-Path (Split-Path -Parent (Split-Path -Parent $git)) 'usr\bin\openssl.exe'
    }
    Require (Test-Path -LiteralPath $openssl) '找不到 OpenSSL，无法创建本机测试证书'
    $cert = Join-Path $Data 'fixture.pem'
    $key = Join-Path $Data 'fixture.key'
    $ready = Join-Path $Data 'fixture-port'
    $certArgs = @('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', ('"' + $key + '"'), '-out', ('"' + $cert + '"'))
    $generated = Start-Process -FilePath $openssl -ArgumentList $certArgs -RedirectStandardError (Join-Path $Data 'openssl.log') -WindowStyle Hidden -Wait -PassThru
    Require ($generated.ExitCode -eq 0) '无法生成临时 HTTPS 测试证书'
    $env:FLOWWORD_NATIVE_TEST_CERT_SHA256 = ((& $openssl x509 -in $cert -noout -fingerprint -sha256) -split '=')[1].Replace(':', '')
    $node = (Get-Command node.exe).Source
    $server = Join-Path $PSScriptRoot 'fixture-server.mjs'
    $fixtureArgs = @($server, '--explain-tls', $cert, $key, $ready) | ForEach-Object { '"' + $_ + '"' }
    $fixture = Start-Process -FilePath $node -ArgumentList $fixtureArgs -WindowStyle Hidden -PassThru
    $deadline = (Get-Date).AddSeconds(10)
    while (-not (Test-Path -LiteralPath $ready) -and -not $fixture.HasExited -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
    Require (Test-Path -LiteralPath $ready) '本机 HTTPS 夹具未启动'
    $endpoint = "https://127.0.0.1:$(Get-Content -LiteralPath $ready)/chat"
  }

  $p = Start-Process -FilePath $Exe -PassThru
  $main = Window $p 'FloWord' 30
  $h = [IntPtr]$main.Current.NativeWindowHandle
  Start-Sleep -Seconds 3
  $ctx = 'Unlike recurrent networks, the Transformer architecture relies entirely on self-attention to model the whole sentence at once.'
  if ($Mode -eq 'card') {
    [void](Hook @{ type = 'select'; text = 'It is the details that matter.'; x = 360; y = 360 })
    [void](Hook @{ type = 'bar-translate' })
    Shot 'FloWord 卡片' 'selection-card.png'
    "PASS card"; return
  }
  if ($Mode -eq 'real') {
    [void](Hook @{ type = 'explain-open'; term = 'Transformer'; context = $ctx; x = 420; y = 300 })
    $s = Hook @{ type = 'explain-ask'; preset = 'what'; delay = 500 }; Log 'offline' $s
    Require ($s.turns[-1].code -eq 'offline') '联网关闭未提示 offline'
    Shot 'FloWord 讲解' 'real-1-offline.png'
    [void](Hook @{ type = 'settings'; patch = @{ 'flowword.onlineTranslation.v1' = $true } })
    [void](Hook @{ type = 'explain-open'; term = 'Transformer'; context = $ctx; x = 420; y = 300 })
    $s = Hook @{ type = 'explain-ask'; preset = 'what'; delay = 500 }; Log 'unconfigured' $s
    Require ($s.turns[-1].code -eq 'unconfigured') '未配置模型未提示 unconfigured'
    Shot 'FloWord 讲解' 'real-2-unconfigured.png'
    $provider = Hook @{ type = 'engine'; message = @{ type = 'DESKTOP_PROVIDER_SAVE'; config = @{ mode = 'cloud'; protocol = 'chat-completions'; endpoint = $endpoint; model = 'fixture'; apiKey = 'fixture-only' } } }
    Require $provider.ok "测试服务配置失败：$($provider.error)"
    [void](Hook @{ type = 'explain-open'; term = 'Interrupted'; context = $ctx; x = 420; y = 300 })
    $s = Hook @{ type = 'explain-ask'; preset = 'what'; delay = 0 }; Log 'network interruption' $s
    Require ($s.turns[-1].code -eq 'failed') '中断流没有返回失败'
    Shot 'FloWord 讲解' 'real-3-error.png'
    [void](Hook @{ type = 'explain-open'; term = 'Transformer'; context = $ctx; x = 420; y = 300 })
    $s = Hook @{ type = 'explain-ask'; preset = 'what'; wait = $false; delay = 260 }; Log 'stream in progress' $s
    Require ($s.turns[-1].status -eq 'streaming') '未获得中间流式状态'
    Shot 'FloWord 讲解' 'real-4-streaming.png'
    Start-Sleep -Milliseconds 700
    $s = Hook @{ type = 'explain-state' }; Log 'stream completed' $s
    $turn = $s.turns[-1]
    Require ($turn.status -eq 'done' -and $turn.updates -ge 3 -and $turn.text.StartsWith('一句话：注意力模型。') -and $turn.text.EndsWith('讲解结束。')) '流式完成、增量计数或 UTF-8 解码错误'
    [void](Hook @{ type = 'explain-open'; term = 'Transformer'; context = $ctx; x = 420; y = 300 })
    $s = Hook @{ type = 'explain-ask'; preset = 'what'; delay = 0 }; Log 'cache hit' $s
    Require ($s.turns[-1].cached -and $s.turns[-1].updates -eq 0 -and $s.turns[-1].text -eq $turn.text) '缓存命中未返回完整回答'
    [void](Hook @{ type = 'explain-open'; term = 'Cancellation'; context = $ctx; x = 420; y = 300 })
    [void](Hook @{ type = 'explain-ask'; preset = 'what'; wait = $false; delay = 120 })
    [void](Hook @{ type = 'explain-close' })
    $stats = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_METRICS_READ' } }; Log 'explain metrics' $stats
    $metrics = @($stats.rows | Where-Object { $_.task -eq 'explain' })
    Require ($metrics.Count -eq 1 -and $metrics[0].success -eq 1 -and $metrics[0].failed -eq 1 -and $metrics[0].cancelled -eq 1) '请求统计未分别记录成功、失败、取消'
    $denied = Hook @{ type = 'explain-content-denied' }
    Require (-not $denied.ok -and $denied.error -eq '此网页操作未授权') '网页讲解请求没有被阻止'
    [void](Hook @{ type = 'settings'; patch = @{ 'flowword.language.v1' = @{ enabled = @('en', 'fr', 'ja'); primary = 'ja'; detect = 'auto'; target = 'zh-TW' } } })
    $fr = Hook @{ type = 'selection-language'; text = 'Le café est très près.' }
    $ja = Hook @{ type = 'selection-language'; text = '図書館へ行きます。' }
    $ru = Hook @{ type = 'selection-language'; text = 'Это русское предложение.' }
    $zh = Hook @{ type = 'selection-language'; text = '这是一段中文。' }
    Require ($fr.language -eq 'fr' -and $ja.language -eq 'ja' -and -not $ru.language -and -not $zh.language) '原生划词语言范围不匹配'
    $translation = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_TRANSLATE'; sentence = $fr.text } }
    Require ($translation.ok -and $translation.language -eq 'fr' -and $translation.translation -eq '這是一句測試譯文') "法语繁体翻译失败：$($translation.error)"
    $entry = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_SAVE'; entry = @{ kind = 'word'; text = 'café'; translation = '咖啡'; contexts = @(@{ sentence = $fr.text }) } } }
    Require ($entry.ok -and $entry.entry.id -eq 'word:fr:café' -and $entry.entry.language -eq 'fr') '原生收藏没有根据原句识别语言'
    $summary = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_SUMMARY' } }
    $page = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_QUERY'; query = @{ language = 'fr'; groupByLanguage = $true } } }
    Require ($summary.languages[0].code -eq 'fr' -and $summary.languages[0].count -eq 1 -and $page.entries[0].id -eq $entry.entry.id) '语言汇总与筛选不一致'
    Log 'native languages' @{ selection = $fr; translation = $translation; languages = $summary.languages; id = $entry.entry.id }
    $provider = Hook @{ type = 'engine'; message = @{ type = 'DESKTOP_PROVIDER_SAVE'; config = @{ mode = 'mymemory' } } }
    Require $provider.ok "测试机译配置失败：$($provider.error)"
    [void](Hook @{ type = 'explain-open'; term = 'Transformer'; x = 420; y = 300 })
    $s = Hook @{ type = 'explain-ask'; preset = 'what'; delay = 0 }; Log 'unsupported provider' $s
    Require ($s.turns[-1].code -eq 'unsupported') '机译服务未提示 unsupported'
    "PASS real"
    return
  }
  [void](Hook @{ type = 'select'; text = 'Transformer'; context = $ctx; x = 420; y = 300 })
  Shot 'FloWord 划词' 'light-1-bar.png'
  $s = Hook @{ type = 'bar-ask' }; Log 'bar-ask' $s
  Start-Sleep -Milliseconds 500
  Shot 'FloWord 讲解' 'light-2-card-open.png'
  $askWin = [IntPtr](Window $p "FloWord 讲解" 10).Current.NativeWindowHandle
  $s = Hook @{ type = 'explain-ask'; preset = 'what'; wait = $false; delay = 1100 }
  [void][UiShot]::Save($askWin, (Join-Path $Out 'light-3-streaming.png')); Log 'streaming' $s
  Start-Sleep -Seconds 4
  $s = Hook @{ type = 'explain-state' }; Log 'what-done' $s
  Shot 'FloWord 讲解' 'light-4-what-done.png'
  $s = Hook @{ type = 'explain-ask'; preset = 'diff'; delay = 500 }; Log 'diff' $s
  Shot 'FloWord 讲解' 'light-5-diff.png'
  $s = Hook @{ type = 'explain-ask'; question = '和 RNN 比呢？'; delay = 500 }; Log 'custom' $s
  Shot 'FloWord 讲解' 'light-6-custom.png'
  [void](Hook @{ type = 'explain-ask'; preset = 'usage'; wait = $false; delay = 1300 })
  $s = Hook @{ type = 'explain-stop' }; Log 'stopped' $s
  Shot 'FloWord 讲解' 'light-7-stopped.png'
  $s = Hook @{ type = 'explain-close' }; Log 'closed' $s
  $s = Hook @{ type = 'hover-show'; word = 'resilient'; x = 320; y = 320 }; Log 'hover' $s; Log 'state' (Hook @{ type = 'state' })
  Shot 'FloWord 查词' 'light-8-hover.png'
  [void](Hook @{ type = 'hover-show'; word = 'RLHF'; x = 320; y = 320 }); Start-Sleep -Milliseconds 500
  Shot 'FloWord 查词' 'light-9-hover-unknown.png'
  [void](Hook @{ type = 'theme'; value = 'dark' })
  [void](Hook @{ type = 'explain-open'; term = 'Transformer'; context = $ctx; x = 420; y = 300 })
  $s = Hook @{ type = 'explain-ask'; preset = 'diff'; delay = 500 }; Log 'dark-diff' $s
  Shot 'FloWord 讲解' 'dark-1-diff.png'
  [void](Hook @{ type = 'explain-close' })
  [void](Hook @{ type = 'theme'; value = 'light' })
  Add-Type 'using System;using System.Runtime.InteropServices;public static class WinShow{[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);}'
  [void][WinShow]::ShowWindow($h, 4); Start-Sleep -Milliseconds 600
  [void](Hook @{ type = 'resize-main'; width = 1300; height = 1000 })
  [void](Hook @{ type = 'open'; page = 'settings'; parameter = 'explain' }); Start-Sleep -Milliseconds 1200
  [void][UiShot]::Save($h, (Join-Path $Out 'light-10-settings.png'))
  [void](Hook @{ type = 'open'; page = 'lookup'; parameter = 'Transformer' }); Start-Sleep -Milliseconds 1500
  [void][UiShot]::Save($h, (Join-Path $Out 'light-11-lookup.png'))
  [void](Hook @{ type = 'open'; page = 'screen' }); Start-Sleep -Milliseconds 800
  [void][UiShot]::Save($h, (Join-Path $Out 'light-12-screen.png'))
  "PASS fake"
} finally {
  if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force }
  if ($fixture -and -not $fixture.HasExited) { Stop-Process -Id $fixture.Id -Force }
  $resolved = Resolve-Path -LiteralPath $Data -ErrorAction SilentlyContinue
  $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
  if ($resolved -and $resolved.Path.StartsWith($tempRoot + 'flowword-ask-shots-', [StringComparison]::OrdinalIgnoreCase)) {
    Remove-Item -LiteralPath $resolved.Path -Recurse -Force -ErrorAction SilentlyContinue
  }
}
