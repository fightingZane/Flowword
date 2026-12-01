# 原生版端到端检查：框选 → 结果卡、查词、学习浏览器注入、模型连接错误提示；只截 FlowWord 自己的窗口
param([string]$Exe, [string]$Out, [string]$Data, [string]$Fixture)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Drawing; using System.Drawing.Imaging;
public static class Shot {
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static void Aware() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
  public static void CaptureFixture(string path) {
    using (var bitmap = new Bitmap(760, 110))
    using (var drawing = Graphics.FromImage(bitmap))
    using (var font = new Font("Arial", 25, FontStyle.Regular, GraphicsUnit.Pixel)) {
      drawing.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      drawing.Clear(Color.White);
      drawing.DrawString("Engineers take it for granted that thermal design", font, Brushes.Black, 15, 16);
      drawing.DrawString("must balance weight.", font, Brushes.Black, 15, 51);
      bitmap.Save(path, ImageFormat.Png);
    }
  }
  public static string Save(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r); int w = r.R - r.L, hh = r.B - r.T; if (w <= 0 || hh <= 0) return "empty";
    using (var bmp = new Bitmap(w, hh, PixelFormat.Format32bppArgb)) { using (var g = Graphics.FromImage(bmp)) { var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); } bmp.Save(path, ImageFormat.Png); }
    return w + "x" + hh;
  }
}
"@ -ReferencedAssemblies System.Drawing
[Shot]::Aware()
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class Locked {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  // Now 锁屏、登录页或远程桌面断开时都无法对当前用户桌面做可用的屏幕采集
  public static bool Now() {
    var fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return true;
    uint pid; GetWindowThreadProcessId(fg, out pid);
    try { using (var front = System.Diagnostics.Process.GetProcessById((int)pid)) if (front.ProcessName == "LockApp" || front.ProcessName == "LogonUI") return true; } catch { }
    using (var current = System.Diagnostics.Process.GetCurrentProcess()) {
      foreach (var process in System.Diagnostics.Process.GetProcessesByName("LogonUI"))
        using (process) { try { if (process.SessionId == current.SessionId) return true; } catch { } }
    }
    return false;
  }
}
"@
$A = [System.Windows.Automation.AutomationElement]; $C = [System.Windows.Automation.PropertyCondition]; $T = [System.Windows.Automation.TreeScope]
function Find($root, $name, $timeout = 10) { $deadline = (Get-Date).AddSeconds($timeout); while ((Get-Date) -lt $deadline) { $e = $root.FindFirst($T::Descendants, (New-Object $C($A::NameProperty, $name))); if ($e) { return $e }; Start-Sleep -Milliseconds 200 }; throw "找不到界面元素：$name" }
function FindToggle($root, $name, $timeout = 10) {
  $deadline = (Get-Date).AddSeconds($timeout)
  $cond = New-Object System.Windows.Automation.AndCondition((New-Object $C($A::NameProperty, $name)), (New-Object $C($A::IsTogglePatternAvailableProperty, $true)))
  while ((Get-Date) -lt $deadline) { $e = $root.FindFirst($T::Descendants, $cond); if ($e) { return $e }; Start-Sleep -Milliseconds 200 }
  throw "找不到开关元素：$name"
}
function Window($process, $title, $timeout = 15) { $deadline = (Get-Date).AddSeconds($timeout); while ((Get-Date) -lt $deadline) { $w = $A::RootElement.FindAll($T::Children, (New-Object $C($A::ProcessIdProperty, $process.Id))) | Where-Object { $_.Current.Name -eq $title } | Select-Object -First 1; if ($w) { return $w }; Start-Sleep -Milliseconds 200 }; throw "找不到窗口：$title" }
function Hook($command, $timeout = 40) {
  $result = Join-Path $Data 'test-result.json'; Remove-Item $result -ErrorAction SilentlyContinue
  [IO.File]::WriteAllText((Join-Path $Data 'test-command.json'), ($command | ConvertTo-Json -Depth 8 -Compress), [Text.UTF8Encoding]::new($false))
  $signal = [Threading.EventWaitHandle]::OpenExisting($(if ($env:FLOWWORD_NATIVE_TEST_SIGNAL) { $env:FLOWWORD_NATIVE_TEST_SIGNAL } else { 'FlowWord.Native.Test' })); [void]$signal.Set()
  $deadline = (Get-Date).AddSeconds($timeout); while (-not (Test-Path $result) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path $result)) { throw "测试命令超时：$($command.type)" }
  return Get-Content $result -Raw -Encoding UTF8 | ConvertFrom-Json
}
$cases = New-Object System.Collections.Generic.List[string]
New-Item -ItemType Directory -Force $Out, $Data | Out-Null
[IO.File]::WriteAllText((Join-Path $Data 'settings.json'), '{"native.onboarded":true}', [Text.UTF8Encoding]::new($false))
$env:FLOWWORD_NATIVE_DATA = $Data; $env:FLOWWORD_NATIVE_TEST = '1'; $env:FLOWWORD_NATIVE_SYNTHETIC_INPUT = '1'
$p = Start-Process -FilePath $Exe -PassThru
try {
  $main = Window $p 'FloWord' 30
  $h = [IntPtr]$main.Current.NativeWindowHandle
  Start-Sleep -Seconds 2
  $boot = Hook @{ type = 'state' } 20
  if (-not $boot.ball.visible -or $boot.ball.width -le 0) { throw "悬浮球没有显示：$($boot.ball | ConvertTo-Json -Compress)" }
  $cases.Add('启动：主窗口、悬浮球、学习引擎')

  # 语境复习后端：同一个真实词本里保留旧翻卡查询，并走新出题、FSRS 打分、重考、斩和恢复
  $reviewWord = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_SAVE'; entry = @{
    kind = 'word'; text = 'rookie'; translation = '新手'; contexts = @(
      @{ sentence = 'The rookies went home.'; translation = '新人们回家了。'; url = 'https://fixture.test/video'; time = 1 },
      @{ sentence = 'Every rookie made mistakes.'; translation = '每个新手都会犯错。'; url = 'https://fixture.test/video'; time = 7 }
    )
  } } }
  if (-not $reviewWord.ok) { throw "复习夹具收藏失败：$($reviewWord.error)" }
  $reviewId = $reviewWord.entry.id
  $legacyCards = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_REVIEW_DUE'; query = @{ limit = 1 } } }
  if (-not $legacyCards.ok -or $legacyCards.cards[0].quiz) { throw '旧翻卡查询契约发生变化' }
  $review = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_REVIEW_DUE'; query = @{ quiz = $true; limit = 1 } } }
  $quiz = $review.cards[0].quiz
  if (-not $review.ok -or $review.cards[0].entry.id -ne $reviewId -or $quiz.type -ne 'meaning' -or $quiz.options.Count -ne 4 -or
      $quiz.options[$quiz.correctIndex] -ne '新手' -or $quiz.sentence.Substring($quiz.range.start, $quiz.range.end - $quiz.range.start) -ne 'rookies') {
    throw "原句、词形范围或本机词典干扰项不正确：$($review | ConvertTo-Json -Depth 8 -Compress)"
  }
  $grade = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_REVIEW_GRADE'; id = $reviewId; result = @{ correct = $false; elapsedMs = 700 } } }
  if (-not $grade.ok -or $grade.review.lastGrade -ne 'forgot' -or -not $grade.review.fsrs) { throw "自动评分或 FSRS 失败：$($grade | ConvertTo-Json -Depth 5 -Compress)" }
  $retryQuery = @{ quiz = $true; retry = @{ entryId = $reviewId; previousContextId = $quiz.contextId } }
  $retry = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_REVIEW_DUE'; query = $retryQuery } }
  if (-not $retry.ok -or $retry.cards[0].quiz.sentence -ne 'Every rookie made mistakes.') { throw '重考没有换原句' }
  $slash = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_BATCH'; ids = @($reviewId); patch = @{ status = 'mastered' } } }
  $mastered = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_REVIEW_DUE'; query = $retryQuery } }
  $restore = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_BATCH'; ids = @($reviewId); patch = @{ status = 'learning' } } }
  $restored = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_REVIEW_DUE'; query = $retryQuery } }
  if (-not $slash.ok -or -not $mastered.ok -or $mastered.cards.Count -ne 0 -or -not $restore.ok -or $restored.cards[0].entry.review.lastGrade -ne 'forgot') { throw '斩或恢复后丢失复习状态' }
  [void](Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_BOOK_DELETE'; id = $reviewId } })
  'PASS 语境复习后端：出题、词形定位、离线词典、评分、换句重考、斩与恢复'
  $cases.Add('语境复习后端：出题、词形定位、离线词典、评分、换句重考、斩与恢复')

  # 导航重组：新功能页「视频字幕」「屏幕取词」、设置 6 分类与双向同步
  [void](Hook @{ type = 'open'; page = 'video' }); Start-Sleep -Milliseconds 500
  $null = Find $main '视频字幕全部选项' 10
  $null = Find $main '显示悬浮球' 10
  [Shot]::Save($h, "$Out\video-page.png") | Out-Null

  [void](Hook @{ type = 'open'; page = 'screen' }); Start-Sleep -Milliseconds 500
  $null = Find $main '开始框选翻译' 10
  $null = Find $main '屏幕取词全部选项' 10
  $screenToggle = FindToggle $main '划词翻译' 10
  $beforeState = $screenToggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState
  $screenToggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle(); Start-Sleep -Milliseconds 300
  $afterScreenState = $screenToggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState
  if ($afterScreenState -eq $beforeState) { throw '屏幕取词页划词开关未切换' }
  [Shot]::Save($h, "$Out\screen-page.png") | Out-Null

  [void](Hook @{ type = 'open'; page = 'settings'; parameter = 'hotkeys' }); Start-Sleep -Milliseconds 400
  $null = Find $main '快捷键 translate-clipboard' 10
  $null = Find $main '快捷键 silent-ocr' 10
  [void](Hook @{ type = 'open'; page = 'settings'; parameter = 'selection' }); Start-Sleep -Milliseconds 400
  $null = Find $main '固定框自动翻译' 10
  $null = Find $main '长文默认显示方式' 10
  $settingsToggle = FindToggle $main '划词翻译' 10
  if ($settingsToggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne $afterScreenState) { throw '设置页「功能选项」与「屏幕取词」开关未同步' }
  $settingsToggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle(); Start-Sleep -Milliseconds 300
  [Shot]::Save($h, "$Out\settings-features.png") | Out-Null
  [void](Hook @{ type = 'open'; page = 'screen' }); Start-Sleep -Milliseconds 400
  $screenToggle2 = FindToggle $main '划词翻译' 10
  if ($screenToggle2.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne $beforeState) { throw '从设置页改回后「屏幕取词」开关未反向同步' }
  [void](Hook @{ type = 'open'; page = 'wordbook' }); Start-Sleep -Milliseconds 400
  $null = Find $main '导出到 Anki / CSV' 10
  'PASS 导航与设置：视频字幕/屏幕取词页、6 分类、单词本导出入口及开关双向同步'
  $cases.Add('导航与设置：视频字幕/屏幕取词页、6 分类、单词本导出入口及开关双向同步')

  # OCR 版面切块引擎（FLOWWORD_OCR_LAYOUT）：编号标题、误认符号还原、缩进与代码行保留
  $layout = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_OCR_LAYOUT'; lines = @(
    @{ text = '1. Fix first (P0)'; left = 10; top = 10; width = 160; height = 22 },
    @{ text = '+ calstatus should not block shutdown'; left = 32; top = 40; width = 360; height = 18 },
    @{ text = 'when the worker is already idle.'; left = 48; top = 62; width = 220; height = 18 },
    @{ text = 'MainWindow.cpp:588'; left = 48; top = 88; width = 180; height = 18 },
    @{ text = '2. Stop commands can be blocked.'; left = 10; top = 122; width = 280; height = 22 },
    @{ text = '«The firmware waits for commands.json:38.'; left = 32; top = 152; width = 360; height = 18 }
  ) } } 20
  if (-not $layout.ok -or $layout.defaultMode -ne 'bilingual') { throw "OCR 切块失败：$($layout | ConvertTo-Json -Compress)" }
  if ($layout.text -match '(?m)^\+ |«' -or $layout.text -notmatch 'MainWindow\.cpp:588' -or $layout.text -notmatch '• calstatus') { throw "OCR 格式还原不对：$($layout.text)" }
  $codeBlock = $layout.units | Where-Object { $_.text -eq 'MainWindow.cpp:588' } | Select-Object -First 1
  if (-not $codeBlock -or $codeBlock.kind -ne 'code' -or $codeBlock.translatable -ne $false) { throw '代码行未标记为不翻译' }
  $cases.Add('OCR 版面切块：编号标题、圆点符号还原、缩进与代码行保留')

  # 浏览器中转副本目录：复制到版本化目录不锁发布目录
  $bridgeCopy = Hook @{ type = 'bridge-copy-test' } 20
  if (-not $bridgeCopy.ok -or -not $bridgeCopy.inBridgeRoot) { throw "中转副本复制失败：$($bridgeCopy | ConvertTo-Json -Compress)" }
  $cases.Add('浏览器中转副本：复制到独立版本目录，不占用发布目录')

  # 考点自动推荐：视频短语动词与强调句通过共用引擎即时推荐
  $tagRec = Hook @{ type = 'engine'; message = @{ type = 'FLOWWORD_STUDY_TAGS'; entry = @{ kind = 'phrase'; text = 'carry out'; lemma = 'carry out'; contexts = @(@{ source = @{ kind = 'video' }; sentence = 'Carry out the plan.' }) } } } 20
  if (-not $tagRec.ok -or -not $tagRec.recommendations.'短语动词' -or -not $tagRec.recommendations.'听力理解') { throw "考点推荐缺失：$($tagRec | ConvertTo-Json -Compress)" }
  $cases.Add('考点自动推荐：carry out 视频来源自动推荐短语动词与听力理解')

  # 查词：离线释义
  [void](Hook @{ type = 'open'; page = 'lookup'; parameter = 'resilient' }); Start-Sleep -Milliseconds 1500
  $null = Find $main '加入单词本' 10
  [Shot]::Save($h, "$Out\lookup-word.png") | Out-Null
  $cases.Add('查词：离线释义与加入按钮')

  foreach ($blocks in @($false, $true)) {
    $translationType = if ($blocks) { 'FLOWWORD_TRANSLATE_BLOCKS' } else { 'FLOWWORD_TRANSLATE' }
    $cli = Hook @{ type = 'translation-replay'; mode = 'codex-cli'; blocks = $blocks }
    if (-not $cli.ok -or ($cli.before -join ',') -ne "FLOWWORD_PROVIDER_PUBLIC,$translationType" -or
        $cli.calls[-1] -ne 'FLOWWORD_CONTEXT' -or -not $cli.atContext -or $cli.atContext -ne $cli.translation) {
      throw "本机 CLI 应先显示译文，再请求表达解析：$($cli | ConvertTo-Json -Compress)"
    }
  }
  $cloud = Hook @{ type = 'translation-replay'; mode = 'cloud' }
  if (-not $cloud.ok -or ($cloud.before -join ',') -ne 'FLOWWORD_PROVIDER_PUBLIC,FLOWWORD_CONTEXT,FLOWWORD_TRANSLATE' -or -not $cloud.translation) {
    throw "云端应仍同时请求译文和表达：$($cloud | ConvertTo-Json -Compress)"
  }
  $cancelled = Hook @{ type = 'translation-replay'; mode = 'codex-cli'; cancel = $true }
  if (-not $cancelled.ok -or -not $cancelled.cancelledTranslation -or $cancelled.calls -contains 'FLOWWORD_CONTEXT' -or $cancelled.translation) {
    throw "撤销未取消自己的请求或仍显示了旧译文：$($cancelled | ConvertTo-Json -Compress)"
  }
  $cases.Add('翻译调度：本机 CLI 单句与分块译文优先、云端并行、撤销正确请求')

  # 固定画面验证框选交接和 OCR；真实屏幕采集留给 --input
  $captureFixture = Join-Path $Data 'capture-ocr.png'
  [Shot]::CaptureFixture($captureFixture)
  [void](Hook @{ type = 'settings'; patch = @{ 'flowword.language.v1' = @{ enabled = @('en', 'ja'); primary = 'en' } } })
  $scopedOcr = Hook @{ type = 'ocr-language'; image = $captureFixture } 30
  if (-not $scopedOcr.ok -or $scopedOcr.text -notmatch 'thermal design') { throw "多语言范围下的英语 OCR 回退失败：$($scopedOcr | ConvertTo-Json -Compress)" }
  [void](Hook @{ type = 'settings'; patch = @{ 'flowword.language.v1' = $null } })
  'PASS 学习语言范围：保留范围内英语 OCR 回退'
  $cases.Add('学习语言范围：保留范围内英语 OCR 回退')
  $capture = Hook @{ type = 'capture-fixture'; image = $captureFixture } 60
  "capture: grab=$($capture.grabMs)ms overlay=$($capture.overlayMs)ms card=$($capture.cardMs)ms ocr=$($capture.ocrMs)ms bounds=$($capture.cardBounds) overlayOpen=$($capture.overlayOpen)"
  "ocr text: $($capture.text)"
  if (-not $capture.ok -or $capture.text -notmatch 'thermal design') { throw "识别文字不对：$($capture.text)" }
  $locked = [Locked]::Now()
  $card = Window $p 'FloWord 框选翻译' 5
  Start-Sleep -Milliseconds 700
  [Shot]::Save([IntPtr]$card.Current.NativeWindowHandle, "$Out\card.png") | Out-Null
  $cases.Add("固定画面框选：框选层 $($capture.overlayMs)ms、结果卡 $($capture.cardMs)ms、识别完成 $($capture.ocrMs)ms")
  if ($locked) {
    if (-not (Hook @{ type = 'result-pin-close' }).ok) { throw '结果卡钉住或关闭失败' }
    $cases.Add('结果卡：锁屏下通过原生入口验证钉住与关闭')
  } else {
    $pin = Find $card '钉住结果卡' 5; ($pin.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)).Toggle(); Start-Sleep -Milliseconds 300
    $null = Find $card '取消钉住结果卡' 5
    ($(Find $card '关闭结果卡' 5).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)).Invoke(); Start-Sleep -Milliseconds 500
    $cases.Add('结果卡：钉住与关闭')
  }

  # 模型连接失败时给出可读提示（不访问外网）
  $test = Hook @{ type = 'engine'; message = @{ type = 'DESKTOP_PROVIDER_TEST'; config = @{ mode = 'cloud'; endpoint = 'https://127.0.0.1:9/v1/chat/completions'; model = 'fixture'; apiKey = 'not-a-real-key'; protocol = 'chat-completions'; prefetch = $false } } } 60
  "provider test: ok=$($test.ok) error=$($test.error)"
  if ($test.ok) { throw '无效接口不应测试成功' }
  $cases.Add('模型连接：引擎经主程序代理请求，失败时返回中文提示')

  # 学习浏览器：网页注入划词与视频组件，选中英文出现工具条
  $script = "new Promise((done) => { const p = document.querySelector('#p'); const range = document.createRange(); range.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(range); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); setTimeout(() => { const host = document.querySelector('flowword-selection-ui'); done({ selectionHost: !!host, toolbar: !!host?.shadowRoot?.querySelector('.fw-selection'), title: document.title, desktopApi: typeof window.flowwordDesktop }); }, 900); })"
  $browser = Hook @{ type = 'browser'; url = $Fixture; script = $script; wait = 2500 } 60
  "browser: $($browser.value | ConvertTo-Json -Compress)"
  if (-not $browser.value.selectionHost -or -not $browser.value.toolbar) { throw '学习浏览器没有注入划词组件' }
  if ($browser.value.desktopApi -ne 'undefined') { throw '外部网页不应拿到主程序接口' }
  [Shot]::Save($h, "$Out\browser.png") | Out-Null
  $cases.Add('学习浏览器：注入划词组件、选中出现工具条，网页拿不到主程序接口')
  [void](Hook @{ type = 'settings'; patch = @{ 'flowword.language.v1' = @{ enabled = @('ja'); primary = 'ja' } } })
  $japanese = "new Promise((done) => { const p = document.querySelector('#p'); p.textContent = '図書館へ行きます。'; const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); setTimeout(() => done(!!document.querySelector('flowword-selection-ui')?.shadowRoot?.querySelector('.fw-selection')), 900); })"
  $browser = Hook @{ type = 'browser'; url = ($Fixture + '?language=ja'); script = $japanese; wait = 2500 } 60
  if ($browser.value -ne $true) { throw '学习浏览器没有按语言范围显示日语划词工具条' }
  [void](Hook @{ type = 'settings'; patch = @{ 'flowword.language.v1' = $null } })
  $cases.Add('学习浏览器：语言设置允许日语选区')

  [void](Hook @{ type = 'open'; page = 'pdf' }); Start-Sleep -Milliseconds 2500
  [Shot]::Save($h, "$Out\pdf.png") | Out-Null
  $state = Hook @{ type = 'state' }
  "state: $($state | ConvertTo-Json -Compress)"
  $cases.Add('PDF 阅读页加载')

  "PASS native $($cases.Count)"; $cases | ForEach-Object { " - $_" }
} finally {
  if (-not $p.HasExited) { Stop-Process -Id $p.Id }
}
