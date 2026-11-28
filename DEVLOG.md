# FlowWord 开发日志

> 每轮做了什么、结果如何、留下什么，按时间倒序记在这里。
>
> - **需求**写在 [FEATURE_LIST.md](FEATURE_LIST.md) 的「开发区」，这里不放待办
> - **方案**放在 [docs/plans/](docs/README.md)，开发区条目里有链接
> - **改动与验证**照旧记在 [CHANGELOG.md](CHANGELOG.md) 与 [TEST_REPORT.md](TEST_REPORT.md)，这里只记一句结论

---

## 2026-11-28 · 实现「悬浮球当播放键用」，全量发布并同步本机桌面版与 Chrome 扩展
- 你的要求：自动完成本机 Chrome 扩展重载，并完成工作区新任务 [ball-play-key.md](docs/plans/ball-play-key.md)
- 已完成：
  - **悬浮球当播放键用（两端）**：按方案第 6 节推荐项实现 `MediaControl.State` / `PlayerLink.PlaybackAsync` 三态、`InteractionController.resume(play)`、扩展 `play-pause` 与 `probe.paused`、`BrowserBridge` 旧扩展自动退回 `toggle-playback`、桌面左键与 `Ctrl+Alt+F8` 接入、右键菜单「翻译这一句（保持暂停）」及设置「视频已暂停时点悬浮球」（默认继续播放，平常仍保持 FW 标志、悬停提示预告操作）；
  - **回归验证**：`npm run check:brand`、`npm run typecheck`、`npm test`（61 文件 487 项）、`npm run native:build`、`npm run test:sites`（含 `play-pause` 三场景）与 `node windows/tests/run.mjs`（11 + 23 项，含 `play-pause` 与旧扩展退回）全通过；见 [测试报告](TEST_REPORT.md)
  - **本机同步**：重新发布 Release（`windows/publish`）与 Debug、更新桌面快捷方式、同步并校验 `%LOCALAPPDATA%\FlowWord\ChromeExtension` 全部 631 个文件、启动最新 Release 桌面端并刷新 `Bridge\` 副本与日常 Chrome 扩展。

## 2026-11-28 · 悬浮球平常保持 FW，点击进入框选后才显示框选图标（并修复框选图标画成「左上角白方块」）
- 你的问题与决定：悬浮球有时变成蓝球左上角一个缺角白方块；修好后你决定平常仍显示 FW，点击之后再变成框选图标
- 原因：前台窗口没有视频且「没有视频时点悬浮球」为默认「框选翻译」时，悬浮球会自动改画框选图标；`BallWindow.Render` 的框选分支对字标坐标直接取 `Math.Abs`，而字标坐标原点在球左上角（0–32，中心 16），没减去中心，四角取景框只命中了左上一块
- 已完成：
  - 新增 `BallWindow.HitCapture`，以球心 (16,16) 为原点画对称四角取景框，外角收到距中心 8.6 单位（原 11 会贴到球边）；
  - 图标不再随前台窗口自动切换（`RefreshAction` 只给悬停提示用）；新增 `BallWindow.Capture()`，左键无视频与菜单「框选翻译」从悬浮球进入框选时置位，框选期间显示四角框；`CaptureController` 新增 `IsOpen` 与 `Closed`（由 `CaptureOverlay.Hidden` 转发），框选完成、取消或没能打开时恢复 FW
- 验证：Debug x64 构建 0 错误（警告均为原有，不在改动文件）；实机在前台为无视频窗口（ChatGPT）时：待机显示 FW → 真实左键点击悬浮球进入框选，球在框选层上方显示四角框 → Esc 取消后恢复 FW；框选完成交给结果卡的路径走同一个 `Hide()`，未单独实机点；见 [测试报告](TEST_REPORT.md)

## 2026-11-28 · 修复主窗口标题栏按钮「深底黑图标」
- 你的问题：主窗口右上角最小化/最大化/关闭按钮区域是暗的，图标几乎看不见
- 原因：系统是浅色模式、FloWord 设置选了深色；窗口内容与云母按深色画，但标题栏三个按钮由系统绘制，代码没给它们配色，于是仍按 Windows 浅色用黑色图标
- 已完成：`MainWindow.ApplyCaptionTheme` 按界面实际主题设置 `AppWindow.TitleBar` 按钮前景/悬停/按下/失焦颜色（取 WinUI 文字与 Subtle 填充色同值），并用 `Win32.DarkFrame` 同步窗口边框与系统菜单深浅；监听根元素 `ActualThemeChanged`，运行中切换主题即时跟随
- 验证：Debug x64 构建 0 错误；隔离实例「启动深色 → 切浅色 → 切回深色」三张标题栏截图核对，深色为白图标、浅色为黑图标；见 [测试报告](TEST_REPORT.md)

## 2026-11-28 · 完成开发区剩余定案项：考点自动推荐、无视频悬浮球、深色浮动窗口、UI 截图测试、桥接防锁与品牌统一
- 你的要求：开发区与方案待定项均已定案（仅「分批提交」暂不定），继续开工完成剩余条目
- 已完成：
  - **收藏时自动推荐考点分类**（两端，已验收并移入功能区）：核实随包 ECDICT 词典分片（`public/dictionary/*.json`）已包含 `cet4`/`cet6`/`ky`/`ielts`/`toefl` 考试标签，无需额外下载外部文件；完善 `src/services/study-tags.ts`（目标考试多选、未设目标按收藏历史推断、无历史不推荐考试级别、句型/易混词/短语动词/搭配/写作/听力规则与连续取消 3 次静音），扩展 `SaveEntryForm` 显示推荐理由，原生 `SentenceView` 收藏自动套用并提供行内「修改分类」，`FeatureOptions` 新增单词本推荐设置；
  - **没有视频时点悬浮球**（原生桌面版）：新增 `NoVideoAction` 三档模式（默认框选、弹出操作菜单、只提示），悬浮球图标随前台视频状态自动切换并带不抢焦点的 `BallHint` 悬停预告，`HomePage` 明确说明快捷键仍只做单一动作；
  - **大段文字段落对照翻译 2 处复查修复**：`learning-background.ts` 单条补译门槛从 6 提到 12，扩展/Electron/原生三端单批失败跳过继续翻并在失败组上提供「重试」按钮，同步补充 `docs/ACCEPTANCE.md`；
  - **深色主题浮动窗口与高亮色**：`Theme.Changed` 实时刷新所有复用浮动窗口与 Win32 右键菜单，`LearningViews.cs` 高亮色改为深浅两套高对比方案，补充 `docs/ACCEPTANCE.md`；
  - **首页「今日复习」错位修复**（已移入功能区）：数字与文案同行对齐，深浅主题截图核对通过；
  - **界面截图核对固化成测试**（已移入功能区）：新增 `FLOWWORD_NATIVE_NO_ACTIVATE=1`、`resize-main` 与 `windows/tests/ui-shots.ps1`（`npm run native:test:ui`），无焦点干扰产出 38 张截图；
  - **浏览器中转进程防锁发布目录**：`BrowserBridge.PrepareBridgeExe()` 将中转副本复制到 `%LOCALAPPDATA%\FlowWord\Bridge\<版本>-<哈希>\` 并更新 HKCU 登记，仅保留最近 2 份；
  - **下一轮优化第二、三期**：核实扩展空闲自动重载（`reload-extension`）与 `CaptureOverlay` 隐藏释放截图缓存均已到位；新增 `src/core/brand.ts`、`Core/Brand.cs` 与 `npm run check:brand`，对外文案统一为 `FloWord`（不改内部标识）。
- 验证：`npm run check:brand`、`npm run typecheck`、`npm test`（61 文件 486 项）、`npm run native:build`、`node windows/tests/run.mjs`（`native-e2e.ps1` 11 项 + `native-global-hooks.ps1` 23 项）与 `npm run native:test:ui`（38 张截图并目检）全部通过；见 [测试报告](TEST_REPORT.md)
- 发布与中转切换（已完成）：释放旧中转进程后执行 `npm run native:publish` 0 错误完成，启动新版 Release 桌面端后 HKCU 登记已切至 `%LOCALAPPDATA%\FlowWord\Bridge\0.11.0-47b91d37\FlowWord.exe`，Chrome 自动接回新副本；在 Chrome 中转持续运行下复测 Release 发布 0 错误不再锁目录，对应条目「本轮界面改动：重新构建、发布与回归」「浏览器中转进程锁住发布目录」已移入功能区。
- 提交与同步：已获授权，按 [下一轮优化方案](docs/plans/next-optimization.md) 第 4.4 节分 5 批提交并推送到 GitHub `origin/codex/flowword-093`（`promo-video/` 与 `test-results/` 按方案不提交）。

## 2026-11-27 · 实现截屏保留格式、段落对照翻译与导航重组（关闭 Debug 版后完整构建验证）
- 你的要求：检查开发区，关闭当前运行的 Debug 版，严格按照定案的任务要求开始开发
- 已完成：
  - 关闭了被占用的 Debug 进程（保留 Chrome 原生消息桥接进程不动）；
  - **截屏翻译保留原有格式**（两端）：新增 `src/core/ocr-layout.ts` 与 `FLOWWORD_OCR_LAYOUT`，利用 OCR 行坐标切出标题、段落、嵌套列表和代码行，还原被误认的 `+`/`«` 等圆点符号，代码行原样保留不翻译；两端卡片按块排版并保留复制格式；
  - **大段文字按段落对照翻译**（两端）：在 `src/core/sentence.ts` 新增避开缩写/文件名/版本号的 `splitSentences`，新增 `FLOWWORD_TRANSLATE_BLOCKS`（云端一次按编号批量翻译 + 缺失单独补译，MyMemory/CLI 逐条翻译），支持「对照 / 仅原文 / 仅译文」切换并记住选择（`flowword.captureDisplay.v1`）、首屏优先分批填充、「复制对照」与每组「收藏这几句」；
  - **功能从设置移进导航栏**（原生桌面版）：左侧导航按「积累 / 取词」分组，新增「视频字幕」「屏幕取词」功能页与共用同步组件 `FeatureOptions.cs`，设置合并为 5 类（「功能选项」按功能页分小节且与功能页开关双向同步），单词本工具栏整合「导出到 Anki / CSV」与设置入口，首页/悬浮球/托盘菜单补充直达入口（已移入功能区）；
  - 顺手修复 `src/storage/archive.ts` 中 `recordStudyActivity` 写入 `meta` 表时的主键冲突 Bug（原导致 `wordbook-db.test.ts` 与 `test:ocr` 保存词条失败）。
- 验证：`tsc --noEmit` 0 错误、`npm test` 60 文件 481 项全过、`npm run native:build` 0 错误、`npm run test:ocr` 通过、原生 E2E（`native-e2e.ps1` 9 项 + `native-global-hooks.ps1` 23 项）全过并截图目检新页面与设置页；见 [测试报告](TEST_REPORT.md)
- 未发布到 `windows/publish`（Chrome 桥接进程仍在使用原发布目录），最新改动已在 Debug 构建里就绪；未提交

## 2026-11-27 · 深色主题重做；对照规则、页面名与「功能选项」定案
- 你的要求：深色主题有点丑，重新设计；对照翻译的默认规则和两个新页面名由我定；保留「功能选项」并写进方案
- 深色问题的根源：代码里取系统颜色时用的是跟随系统的应用主题，不是你选的主题。系统是浅色、你选深色时，卡片拿到浅色底，文字却是白色。这次修了三处：
  - 启动时按你选的主题定下应用主题，所有颜色一致；
  - 运行中切换主题时，改用一份明暗两套的 Fluent 配色表，并重建主窗口页面，学习浏览器和 PDF 页保留不动；
  - 结果卡等两处直接读取颜色的地方，也改走同一套取色。
- 重新设计：
  - 强调色改为和图标一致的品牌蓝。深色下不再是刺眼的青色，换成柔和的浅蓝；浅色和原来几乎一样。
  - 深色内容区换成中性偏冷的深灰，不再透出壁纸的棕灰；左侧导航保留云母质感。
- 验证：在隔离实例里截图核对首页、设置、单词本、查词页的深色效果，以及浅色首页和设置；运行中从浅色切到深色后，和启动即深色一致。见 [测试报告](TEST_REPORT.md)
- 定案（写进了 [方案](docs/plans/capture-format-nav.md) 和开发区）：
  - 对照翻译：切出 2 组及以上时默认对照，并记住你手动切换过的选择；
  - 新页面叫「视频字幕」「屏幕取词」，导航分组叫「积累」「取词」；
  - 设置合并为 5 类，其中「功能选项」按功能页分小节，和功能页双向同步
- 未发布：你正在用 Debug 版（从资源管理器启动），文件被占用，新改动目前在测试用的单独构建里，关掉后再重新构建即可。未提交

## 2026-11-27 · 修复复习页、设置分类与搜索；截屏格式、对照翻译、导航重组方案
- 你的要求：
  - 复习界面有问题，直接修；
  - 设置全在一列不好找，设计并实现导览或分类；
  - 截屏翻译要保留原有格式，大段文字要分段穿插翻译；
  - 藏在设置里的功能放进导航栏。
  - 后两项只出方案；上一轮的方案也写进开发区
- 已修：
  - **复习页**：内容右移并超出窗口。原因是滚动区先按内容自身的宽度居中，再拉到最大宽度；改为在页面框架 `Ui.PageScroll` 里直接按可见宽度算内容宽度，所有页面通用；
  - **设置页**：顶部加了分类栏（8 类）和搜索框，一次只显示一个分类，搜索时跨分类显示命中项；
  - 隔离实例截图和搜索核对都已通过，见 [测试报告](TEST_REPORT.md)
- 方案：[截屏翻译保留格式与段落对照、功能移进导航栏方案](docs/plans/capture-format-nav.md)，开发区新增 3 条
- 上一轮的 3 条（截屏首次异常、自动推荐考点、无视频时点悬浮球）早已在开发区，其中「截屏首次异常」已经有人在做
- 未发布：你正在用的 `windows/publish` 版本还在运行，覆盖不了，新改动目前只在 Debug 构建里；未提交

## 2026-11-27 · 截屏首次异常、自动推荐考点、无视频时点悬浮球方案（未改代码）
- 你的要求：给出截屏翻译第一次使用时「画面变大 / 大白边」的解决方案；收藏时每次自动推荐考点分类；说明没有视频时点悬浮球现在怎么处理，并评估「轻触改成截屏」
- 截屏首次异常：
  - 你的两块屏缩放不同。预先建好的框选层第一次搬到另一块屏时只设了一次大小（`CaptureOverlay.cs:157`），又用旧屏的缩放换算截图（`:132`、`:166`），于是画面被放大或露出白底；
  - 结果卡先显示、后量高度，也可能闪出白底
- 自动推荐：
  - 现在表单完全靠手选，桌面版收藏的考点为空；
  - 离线词典 ECDICT 本来有考试标签，但导入时被丢掉了
- 无视频时：现在仍会截屏，在网页上随便找一行英文当字幕。建议改为有视频取整句、没视频进入框选，图标提前提示；快捷键保持只做一件事
- 方案：[截屏首次异常、自动推荐考点、无视频时点悬浮球方案](docs/plans/capture-tags-tap.md)，开发区新增 3 条，待你确认 4 项

## 2026-11-27 · 现状核对与下一轮优化方案（未改代码）
- 你的要求：给交接文档里列出的优化点出方案，并查看当前状态，确认功能是否完全实现
- 现状：
  - 浏览器连接已部署并连上：扩展已更新且 ID 不变，原生消息已自动登记，Chrome 启动的中转进程在运行；
  - 16 像素图标、原生版标志、概念图都已处理；
  - 中转进程只占约 9 MB 私有内存
- 结论：除「整体对标」的 P2 和 P3 外，开发区每一条代码都已完成、自动化通过，但都没做完实机验收，还不能算完全实现
- 方案：[下一轮优化方案](docs/plans/next-optimization.md)，包括扩展自动更新与安装向导、一键授权网站、媒体会话按窗口匹配、防干扰验收、名字统一、分批提交。已在开发区新增一条，待你确认 5 项
- 顺手发现：悬浮球在扩展没连上时，仍提示「请先开启连接桌面版」（`SubtitleController.cs:255`），已列入方案

## 2026-11-27 · 日常 Chrome 部署和连接验证
- 备份原扩展的 630 个程序文件，逐文件校验 SHA-256。原目录更新后，使用 Windows UI 自动化重载日常 Chrome 里的 FloWord，扩展 ID 仍为 `jnpbhdjdjdggfgndjamccclckfeimbmj`。
- 启动 Release 桌面版，核对 Chrome 和 Edge 的 HKCU 登记及允许来源。日常 Chrome 启动了原生消息中转，扩展总设置显示「已连接桌面版」。
- 真实视频整句、重读和完整原生输入回归待验。见 [测试报告](TEST_REPORT.md) 和 [免手动连接交接文档](docs/plans/desktop-bridge-autoconnect.md)。

## 2026-11-27 · 浏览器扩展免手动连接（部署前记录）
- 你的要求：检查进度。原来需要手动连接浏览器扩展，要改成直接可以用；再看看还有什么可以优化。中途你叫停测试，要求写好方案和进度，交给另一个 agent 继续
- 改动：
  - 两端默认开启：扩展的原生消息权限改为必选，不再弹框；
  - 桌面版自动在本机浏览器里找到 FloWord 扩展并登记；
  - 中转程序一直等桌面版，桌面版后开或重启都自动接上；
  - 去掉会改变扩展 ID 的固定 `key`，避免你 Chrome 里的单词本数据看不到
- 验证：
  - 构建、类型检查、470 项单测、`test:settings` 和 `test:e2e` 都通过；
  - 隔离环境里桥接 3 项检查通过；「先开中转、后开桌面版、重启两轮」也都自动接上；
  - 在本机 Chrome 找到已装扩展 `jnpb…`；
  - 已发布 `windows/publish/FlowWord.exe`
- 未完成：
  - Chrome 加载的扩展文件夹还没更新，实机连接也没测；
  - 原生测试第 174 行「继续学习回跳」失败，疑似抓到了你自己的媒体会话，与本轮改动无关
- 交接：[免手动连接交接文档](docs/plans/desktop-bridge-autoconnect.md)，含剩余步骤和 8 条优化建议。未提交

## 2026-11-27 · 悬浮球整句识别逻辑全四档实现与 OCR `I/|` 修复
- 完成 [悬浮球整句识别方案](docs/plans/desktop-subtitle-source.md) 阶段一至阶段四，并同步修复画面识别兜底把「So I bought more」误认成「SO | bought more」或「So《bought more」的问题
- 扩展端：新增可选权限 `nativeMessaging` 与固定 `key`（稳定 ID `gccfbhngfcmcnllnbbpjhomlhlpcennl`），新增 `src/services/desktop-bridge.ts`、`src/core/subtitle-assemble.ts`（`FLOWWORD_ASSEMBLE`）及设置页「连接桌面版」开关，同步推送面板阶段到桌面悬浮球
- 桌面原生版：新增 `Program.cs`（`--bridge` / `chrome-extension://` 纯 stdio 无窗转发）、`Core/BrowserBridge.cs`（当前用户限定命名管道 + HKCU 登记）、`Core/SubtitleFiles.cs`（SRT/VTT/ASS 双语去中文 + MKV/MP4 内嵌文字轨道 + 进程参数/最近文件定位）、`Core/PlayerLink.cs`（mpv/MPC/VLC/PotPlayer/SMTC 统一控制）；升级 `LiveCaptionMode.cs` 支持每句媒体时间记录与默认关闭的后台自动听写；重构 `SubtitleController.cs` 按「扩展 → 本地字幕 → 实时字幕 → 画面识别」四档调度，统一卡片来源标注与精确「重读本句」
- OCR 兜底修复：`OcrService.Score` 计入单字母 `I`/`a` 并对 `|`、CJK 符号扣分，`Tesseract` 复核增加深底白字字幕反相/留白边/2 倍放大，并在评分前修复无衬线体 `|`→`I`；同时修复 `SubtitleController.Neighbors()` 重复挂载 `Expander` 的 WinUI 异常
- 验证：`tsc --noEmit`、57 文件 470 项单测、18 项桥接测试、5 组扩展核心 E2E（`e2e`/`sites`/`settings`/`scope`/`scope-style`）与 `npm run native:test`（原生 8 + 20 项，覆盖四档全部新增断言）全部通过，已发布 `windows/publish/FlowWord.exe`；实机 YouTube / PotPlayer / 实时语音流待常规桌面复验

## 2026-11-27 · 悬浮球整句识别方案（未改代码）
- 你的要求：悬浮球识别效果不如插件，要直接拿到完整的这一句、能重读本句，不靠截取屏幕字幕
- 原因：插件在网页里直接读字幕数据和视频时间；桌面版只截屏做 OCR，只能读到暂停那一刻屏幕上的字（YouTube 自动字幕往往只有半句），还会把画面里的其他字认进来
- 方案：浏览器视频交给扩展（原生消息连接）→ 本地视频读字幕文件 → 实时辅助字幕 → 最后才截屏。详见 [悬浮球整句识别方案](docs/plans/desktop-subtitle-source.md)，需求写入 [开发区](FEATURE_LIST.md#开发区)
- 待你确认：方案第 10 节 6 项

## 2026-11-27 · 全局功能补齐与 P1 实现
- 本轮已确认 P1、备份 v5、Anki 默认字段和小图，以及剪贴板翻译 / 静默识别默认热键。自动同步默认关闭。
- 补齐原生字幕卡、全局划词与悬停查词，接入 Windows 实时辅助字幕、剪贴板与静默 OCR、Anki 和 CSV。
- 回归记录见 [测试报告](TEST_REPORT.md)。各条的实机条件和 P2 / P3 分期确认保留在 [开发区](FEATURE_LIST.md#开发区)。

## 2026-11-27 · 日志与开发区分开，写入 6 项需求的修改方案（未改代码）
- 你的要求：日志和开发区分开，需求写到开发区；把「字幕卡、划词、悬停查词」三处与扩展的差距，以及「实时辅助字幕、剪贴板翻译与静默识别、导出到 Anki」三项新功能，加入修改方案；不改代码
- 调整：原 `TODO.md` 改为本日志 `DEVLOG.md`，只记日志；需求移入开发区
- 开发区新增 6 条：悬浮球字幕卡补齐扩展视频面板、全局划词补齐扩展划词框、全局悬浮查词补齐扩展悬浮查词、接入 Windows 实时辅助字幕、剪贴板翻译与静默识别、导出到 Anki；「整体对标」一条更新了进度与卡点
- 详细方案：[桌面版全局功能补齐与新功能方案](docs/plans/desktop-global-parity.md)，含涉及文件、验收方式、其余 30 条候选建议（第 7 节）和需要你确认的事项（第 8 节）
- 待你确认：桌面来源与备份 v5、实时辅助字幕的系统设置、Anki 字段与自动同步、两个新快捷键

## 2026-11-27 · 功能差距梳理与新功能调研（未改代码）
- 你的要求：桌面版功能比扩展少，对照扩展找出缺的，再参考 GitHub 上的同类项目给出新功能建议
- 结论：主窗口「学习浏览器」功能完整；缺的是三个原生重写的全局入口，对照扩展共缺 22 项；新功能建议 18 条
- 调研：LiveCaptions-Translator、Pot、STranslate、Easydict、asbplayer、Yomitan、沙拉查词、FSRS、双语字幕类扩展、PDFMathTranslate、Umi-OCR、跟读听写类项目（链接见方案文档第 9 节）

## 2026-11-27 · 原生版第二轮：悬浮球全局化
- 完成你提的 5 项：悬停发虚（只放大卡片底板）、框选卡大小（每次自适应、可拖边改）、悬浮球修好（跨不同缩放显示器尺寸正确、点击不抢焦点）、悬浮球全局化（左键暂停并翻译任意播放器字幕，全局划词翻译、全局悬浮查词）、首页快捷键键帽显示实际组合
- 实测中又修了 6 项：浏览器小对话框抢前台时识别错窗口、字幕底框边缘被认成「l」「|」、复核后丢大写、悬浮球拖不动、卡片高度少算一行、托盘退出后进程残留
- 验证：`npm run native:test` 16 项、`npm run native:test:input`（真实鼠标）11 项通过；已发布到 `windows/publish`
- 遗留：真实视频网站、本地播放器、Word / PDF 阅读器 / 聊天软件里的实测；两轮改动尚未提交

## 2026-11-26 · 原生 WinUI 3 桌面版上线
- Electron 预览版换成 WinUI 3 + .NET 10 原生版：主窗口左侧导航、首次引导、框选翻译、托盘与快捷键、悬浮球、学习浏览器、PDF；学习逻辑复用扩展代码，旧版数据自动迁入
- 同日完成全面优化方案第一期（P0）与功能检查报告的 5 项修复
