# 桌面版全局功能补齐与新功能方案

> 2026-11-27 · 只出方案，未改代码。开工前在 [FEATURE_LIST.md](../../FEATURE_LIST.md) 开发区点名对应条目
>
> 本轮已确认桌面来源与 v5、Anki 默认字段与小图（自动同步默认关闭），以及 Ctrl+Alt+F10 / F11。各项实现与待验收状态见 [开发区](../../FEATURE_LIST.md#开发区) 和 [测试报告](../../TEST_REPORT.md)。
>
> 范围：原生 Windows 版（[windows/](../../windows/README.md)）的三个全局入口——悬浮球字幕卡、全局划词、全局悬浮查词——对照扩展补齐；再加三项新功能：实时辅助字幕、剪贴板翻译与静默识别、导出到 Anki。主窗口里的「学习浏览器」本身就是扩展的完整组件，不在补齐范围

## 目录

1. [悬浮球字幕卡补齐扩展视频面板](#1-悬浮球字幕卡补齐扩展视频面板)
2. [全局划词补齐扩展划词框](#2-全局划词补齐扩展划词框)
3. [全局悬浮查词补齐扩展悬浮查词](#3-全局悬浮查词补齐扩展悬浮查词)
4. [没有字幕的声音也能学：接入 Windows 实时辅助字幕](#4-没有字幕的声音也能学接入-windows-实时辅助字幕)
5. [剪贴板翻译与静默识别](#5-剪贴板翻译与静默识别)
6. [导出到 Anki](#6-导出到-anki)
7. [其余候选建议（未列入开发区）](#7-其余候选建议未列入开发区)
8. [等你确认的事项](#8-等你确认的事项)
9. [参考的开源项目](#9-参考的开源项目)

---

## 1. 悬浮球字幕卡补齐扩展视频面板

**现状**：悬浮球左键只认出点击那一刻的一句，卡片有旁注、译文、重点表达、重听、继续观看、框选字幕位置。扩展视频面板（`src/ui/FloatingApp.tsx`）还有上下句、跟随、上一条、句子结构、精听、字幕时间微调、最近学习。

### 1.1 上下句与「跟随」
- **做法**：第一次识别成功后，记下字幕所在的那条横带（`SubtitleLocator` 返回的字幕框向上下各放宽半行）。字幕卡底部加「跟随」开关：开启后继续播放，每 0.6 秒只截这条横带、只用 Windows 识别（不做英文复核，求快），去掉边缘噪声后与上一句比较，相似度低于 0.8 就记为新的一句，形成本次观看的字幕时间线
- **显示**：当前句大号、带旁注；上一句、上上句缩小置灰，点开显示中文（与扩展一致）。新句出现时自动翻译；重点表达只对当前句请求，避免频繁调用模型
- **停止**：关闭字幕卡、再次点悬浮球暂停、或 5 分钟没有新字幕时自动停止
- **代价**：一条横带约 1500×120 像素，单次识别约 30–60ms，开启跟随时平均占用一个核心约 10%；只截字幕带，只在内存里处理
- **涉及**：`UI/SubtitleController.cs`（时间线、计时器、底部按钮）、`Core/SubtitleLocator.cs`（返回横带位置、提供快速识别）、新建 `UI/SubtitleTimeline.cs`（上下句视图）

### 1.2 上一句
- 时间线里有上一句时直接切过去，显示它的译文与表达
- 没有时间线时：系统媒体控制往回跳 3 秒 → 播放约 0.4 秒让画面刷新 → 暂停 → 按已知横带重新识别
- 底部加「上一句」按钮；全局快捷键可选（默认不绑）

### 1.3 句子结构
- 复用引擎已有的 `FLOWWORD_ANALYZE`（查词页在用），把查词页里的结构渲染提出来成 `LearningViews.Analysis`，字幕卡、划词卡、框选卡共用
- 默认折叠成「句子结构」一行，点开才请求，不额外消耗额度

### 1.4 精听
- 多数播放器不允许外部改倍速，所以默认做「循环重放」：回退到句首附近 → 播放 → 估算句长后暂停，重复 1 / 3 / 5 次（可选），中途可停
- 系统媒体控制报告支持倍速时（`IsPlaybackRateEnabled`），额外提供 0.5 / 0.65 / 0.8 / 1 / 1.25 倍速，与扩展选项一致
- 句长估算：跟随时间线里有这一句的出现与消失时刻时用它，否则按单词数估（每词约 0.35 秒，至少 1.5 秒）
- **涉及**：`Core/MediaControl.cs` 加 `Rate`、`Loop`；字幕卡底部「精听」按钮与次数选择

### 1.5 字幕时间微调
- 底部加「往前 0.5 / 1 / 2 秒」下拉：跳进度（保持暂停）→ 等 0.3 秒画面刷新 → 按已知横带重新识别；「回到点击时刻」用点击时保存的那一帧重新识别
- 播放器不支持跳进度时按钮置灰并说明原因

### 1.6 记入「最近学习」并能继续学习（需确认）
- **前提**：学习记录和收藏语境目前只接受带网址的网页 / 视频来源（`src/storage/data-validation.ts`）。要新增来源类型「桌面」
  - 记录：程序名（如 `msedge`、`PotPlayerMini64`）、媒体或窗口标题（≤300 字）、媒体时间（拿得到时）、识别方式；不存网址、截图、窗口内容
  - 改动：`src/core/types.ts`（`SourceKind` 加 `desktop`）、`src/storage/data-validation.ts`（桌面来源的校验规则）、`src/storage/archive.ts`（备份 v5，导入兼容 v1–v4）、`src/services/learning-history-messages.ts`（记录去重键）、单词本来源导航显示「桌面 · 程序名」
- **继续学习 / 回到原处**：原生版收到 `FLOWWORD_CONTINUE_SOURCE` / `FLOWWORD_REPLAY_SOURCE` 时，找到该程序的窗口并切到前台；系统媒体会话还在且标题一致时跳到当时的时间点。扩展里显示桌面来源但不提供「继续」
- **写入时机**：字幕卡认出一句、划词卡翻译完成、框选卡识别完成，各写一条学习记录；收藏时把这句和来源一起作为语境
- **影响**：两端共用的数据格式升级，需要补单元测试（校验、备份 v5 往返、旧备份导入）

**验收**：在 Edge 测试页开启跟随连续播放 30 秒，时间线列出的句子与画面一致（≥ 90%）；上一句、精听循环 3 次、往前 1 秒重抓都可用；首页「最近学习」出现刚才的字幕句，点「继续学习」切回 Edge 并跳到当时进度

---

## 2. 全局划词补齐扩展划词框

**现状**：选中英文后出现「翻译 / 收藏」工具条，点翻译展开划词卡（可钉住、可改大小）。扩展划词框（`src/ui/SelectionApp.tsx`）还会带语境翻译、点词完整查词、「⋯」菜单、固定位置记忆、网站范围。

### 2.1 翻译时带前后文
- 扩展规则（`src/core/selection.ts`）：选区只是句子的一部分时，把所在整句（前后各最多 250 字）作为一条语境，长度不超过 600 字
- 桌面做法：用无障碍接口取到选区后，复制一份范围扩到所在段落，读出段落文字，按同一规则切出所在整句，作为 `FLOWWORD_TRANSLATE` / `FLOWWORD_CONTEXT` 的 `context` 发送
- 模拟复制取到的选区没有段落信息，保持只发选区
- **涉及**：`Core/Uia.cs`（补 `Clone`，段落单位扩展）、`UI/GlobalText.cs`（取语境）、`UI/SentenceView.cs`（新增 `Context` 属性并随请求发送）

### 2.2 点原句单词看完整查词
- 现在：只有离线释义小弹框
- 改为与扩展 `WordLookup` 一致的三段：① 离线释义、音标、朗读（立即显示）；② 我收藏过的含该词原句（`FLOWWORD_LOOKUP_LOCAL`，不联网）；③ AI 双语例句（`FLOWWORD_LOOKUP`，联网开启时才请求）
- 把查词页的单词结果渲染提成 `LearningViews.WordDetails`，查词页、卡片弹框、悬浮释义卡「详细」共用
- 「加入单词本」时把当前句作为语境（1.6 完成后带来源）

### 2.3 「⋯」菜单
- 工具条和划词卡标题栏各加「⋯」，用系统原生菜单（工具条不抢焦点，系统菜单已在悬浮球上验证过）
- 菜单项与扩展一致：复制选区、收藏选区、打开单词本、粘贴翻译、划词设置、模型设置、固定 / 取消固定、恢复默认位置与大小、关闭
- 「粘贴翻译」：打开一张划词卡，内容取自剪贴板里的英文（与第 5 节共用）
- 「划词设置」「模型设置」：打开主窗口设置页并滚到对应分组

### 2.4 固定框记位置、固定框自动翻译
- 钉住时把位置保存到 `native.selectionCard`；用户拖过大小才保存大小，否则仍按内容自适应
- 新选区到来时，钉住的卡片原地更新内容（现在已有）；「固定框自动翻译」单独开关，对应扩展的 `fixedAutoTranslate`
- 「恢复默认位置与大小」清掉保存的几何信息

### 2.5 程序范围（对应扩展的网站范围）
- 设置：`native.text.apps = { 程序名: { selection, hover } }`，默认全部开启；内置不取词名单保持（终端、资源管理器、桌面）
- 入口：①「⋯」菜单「在 xxx 里停用划词 / 悬停查词」；② 设置页「划词与悬浮查词」下列出已停用的程序，可恢复；③ 悬浮球菜单「暂停取词 1 小时」（`native.text.pausedUntil`）
- 判断：按鼠标所在顶层窗口的进程名，结果按窗口缓存，避免每次都查进程

**验收**：在 Edge 测试页划选句子中间的半句，请求里带上整句语境；点原句单词出现三段式查词；「⋯」各项可用；钉住后关掉再划词，卡片回到上次位置；把 Edge 加入停用名单后划词与悬停都不再出现，恢复后正常

---

## 3. 全局悬浮查词补齐扩展悬浮查词

### 3.1 显示收藏过的原句
- 释义卡先显示离线释义，随后追加「收藏原句」最多 3 条（`FLOWWORD_LOOKUP_LOCAL`，不联网），每条显示来源；「全部」打开查词页
- 追加内容后释义卡按内容重新贴合高度（已有机制）

### 3.2 位置与大小可设
- 沿用扩展的配置名和取值（`src/core/hover-panel.ts`）：位置 `follow`（跟随单词，桌面默认）/ 右上 / 左上 / 右下 / 左下 / 居中 / 自定义；宽度、高度上限；另加字号
- 设置保存为 `native.hover`，设置页「悬浮查词」行展开后可调，旁边给预览

### 3.3 美音 / 英音
- 朗读按钮左键美音、右键英音，提示文字写明；与扩展表达卡一致
- 抽出统一的 `Ui.SpeakButton`，字幕卡、划词卡、框选卡、释义卡的朗读按钮都换成它；系统没有英音时右键提示去系统设置安装

**验收**：停在已收藏过的词上，释义卡出现收藏原句；改成「右上」后释义卡固定在屏幕右上；右键朗读听到英音

---

## 4. 没有字幕的声音也能学：接入 Windows 实时辅助字幕

**灵感**：[LiveCaptions-Translator](https://github.com/SakiRinn/LiveCaptions-Translator) 在后台运行 Windows 11 自带的「实时辅助字幕」，读出识别文字再翻译。

- **要求**：Windows 11 22H2 及以上；用户在系统里开启过一次实时辅助字幕并下载英文语音识别。检测不到时给引导（打开系统的实时辅助字幕设置）
- **启动**：悬浮球菜单加「听写模式」。开启时启动系统自带的实时辅助字幕（`LiveCaptions.exe`，也可 Win+Ctrl+L），把它的窗口移出屏幕；关闭听写模式时恢复它原来的状态
- **取字**：用无障碍接口找到实时辅助字幕窗口里的字幕文字元素，每 300ms 读一次（元素标识参考 LiveCaptions-Translator，以实测为准）。需要给 `Core/Uia.cs` 补「按条件查找元素」「读名称」两个接口方法
- **断句**：实时字幕是滚动的几行文字，自带标点。按句末标点切句；一句后面又出现新句时，这一句视为「已定稿」，只翻译定稿的句子，减少重复请求
- **显示**：屏幕下方一条可拖动、可点穿的字幕条，显示最近两句原文（可选带译文）；点悬浮球 = 暂停正在播放的媒体（有的话）+ 把最近一句定稿送进字幕卡，字幕卡标明「来源：实时辅助字幕」
- **隐私**：声音由 Windows 在本机识别；只有识别出的文字在联网翻译开启后发给翻译服务
- **涉及**：新建 `Core/LiveCaptions.cs`（启动、取字、断句）、`UI/CaptionStrip.cs`（字幕条）、`UI/SubtitleController.cs`（来源切换）、悬浮球菜单、设置页

**验收**：播放一段没有字幕的英文视频，开启听写模式后字幕条出现英文；点悬浮球后视频暂停，字幕卡显示最近一句并给出译文；关闭听写模式后实时辅助字幕恢复原样

---

## 5. 剪贴板翻译与静默识别

**灵感**：[Pot](https://github.com/pot-app/pot-desktop) 与 [STranslate](https://github.com/STranslate/STranslate) 的剪贴板监听、静默 OCR，[Easydict](https://github.com/tisfeng/Easydict) 的静默截图识别。

### 5.1 剪贴板翻译
- 新快捷键「翻译剪贴板」（建议 Ctrl+Alt+F10，可改）：读取剪贴板——是英文文字就在光标旁打开划词卡并翻译；是图片就先本机识别再翻译
- 可选「自动翻译复制的英文」，默认关闭：主程序监听剪贴板变化（系统剪贴板通知），只处理 2–1500 字的英文；FlowWord 自己写入剪贴板的内容（复制译文、模拟复制取词时的还原）一律忽略；不打开整张卡，只在光标旁出现「翻译 / 收藏」工具条
- **涉及**：`Core/HotkeyManager.cs` 加动作、`Core/HostWindow.cs` 处理剪贴板通知、`UI/GlobalText.cs` 复用工具条和划词卡、设置页

### 5.2 静默识别
- 新快捷键「静默识别」（建议 Ctrl+Alt+F11，可改）：进入框选层（框选层已有「只返回区域」模式）→ 松手后识别 → 把文字复制到剪贴板，不弹结果卡；光标旁出现小提示「已复制 N 字」，提示上带「翻译」按钮
- 识别沿用「Windows 识别 + 英文复核」；可选「合并成段落 / 保留换行」
- **涉及**：`UI/CaptureOverlay.cs`（复用取区域模式）、新建小提示窗口、设置页

**验收**：复制一段英文后按快捷键出现划词卡并翻译；开启自动翻译后复制英文出现工具条、复制中文不出现；静默识别后剪贴板里是识别出的文字，结果卡不出现

---

## 6. 导出到 Anki

**灵感**：[asbplayer](https://github.com/asbplayer/asbplayer)、[Yomitan](https://github.com/yomidevs/yomitan)、[沙拉查词](https://github.com/crimx/ext-saladict) 都通过 AnkiConnect 制卡。

- **连接**：AnkiConnect 是 Anki 的本机插件（`http://127.0.0.1:8765`），数据不出本机。原生版网络代理目前只放行 HTTPS 和 Codex 桥接，需要在用户开启 Anki 功能后放行这个本机地址
- **笔记类型**：首次使用时自动创建「FlowWord」笔记类型，字段：词语、原句（词语加粗）、译文、语境释义、来源、图片、备注；也可映射到用户已有的笔记类型。正面显示原句和加粗词，背面显示释义、译文、图片
- **图片**：框选卡的选区图、字幕卡的字幕画面条。目前单词本不存图片，改为收藏时把一张压缩小图（约 60KB 以内）存进本机数据目录的 `media` 文件夹、按词条记录对应关系，不改两端共用的词条格式
- **入口**：单词本多选后「导出到 Anki」；设置里「Anki」分组：检测连接、选牌组、笔记类型与字段映射、是否「收藏时自动同步」
- **去重**：每条笔记带 FlowWord 词条编号，导出前查重，已有的只更新不重复添加
- **没装 Anki 时**：退回导出 CSV（Anki「导入文本」可直接用）
- **两端共用**：字段映射与笔记生成写在共用的 TS 代码（新建 `src/services/anki.ts`），桌面版通过引擎调用；扩展以后加本机权限即可复用

**验收**：装好 Anki 与 AnkiConnect 后，单词本选 3 条导出，Anki 里出现 3 张卡（字幕和框选来源的带图片）；再导出一次不重复；关掉 Anki 时提示并可导出 CSV

---

## 7. 其余候选建议（未列入开发区）

需要时挑出来写进开发区。

| 编号 | 建议 | 优先级 | 说明 |
| --- | --- | --- | --- |
| A10 | 收藏前可改类型、词性、释义、标签 | P2 | 复用单词本详情编辑控件 |
| A11 | 重点表达按「认识 / 不认识」个性化排序并上色 | P2 | 规则在 TS 里，引擎多返回一个排序结果 |
| A16 | 阅读主题（9 套）与各卡片字号 | P2 | 先做字号，主题第二步 |
| A17 | 悬浮球外观：颜色、磨砂 / 纯色 / 线框、不透明度、大小 | P2 | 与扩展选项一致 |
| A18 | 设置里查看请求统计 | P2 | 引擎已有统计消息 |
| A19 | 单词本按来源浏览、卡片视图、来源封面 | P2 | 依赖 1.6 的桌面来源 |
| A20 | 悬浮球菜单「快捷词本」 | P2 | 搜索最近收藏、待复习数 |
| A21 | 原句标注跳到对应表达卡、「展开更多表达」 | P3 | 小改动 |
| A22 | 「发送范围」说明与「来自缓存」提示 | P3 | 小改动 |
| B4 | 生词按掌握状态上色 | P2 | 参考 [sublingo](https://github.com/israelo19/sublingo)、[SceneLingo](https://github.com/umutgokbulak/SceneLingo) |
| B5 | 双语字幕条（视频上方叠中文） | P2 | 参考 [double-subtitles](https://github.com/mrWD/double-subtitles)、[LLPlayer](https://github.com/umlx5h/LLPlayer)；依赖 1.1 跟随或第 4 节 |
| B6 | 收藏字幕时留下画面和原声片段 | P2 | 参考 asbplayer；录系统声音需确认 |
| B7 | 复习换成 FSRS | P2 | 参考 [open-spaced-repetition](https://github.com/open-spaced-repetition)；改共用复习数据，需确认 |
| B8 | 每日复习提醒与悬浮球「微复习」 | P2 | Windows 通知 + 小窗刷卡 |
| B9 | 桌面版与扩展联动，浏览器视频直接用扩展的准确字幕 | P2 | 需注册浏览器本机通信，需确认 |
| B10 | 框选时自动识别窗口和控件（PixPin 式） | P2 | 无障碍接口取元素边界 |
| B11 | 更准的离线英文识别 | P2 | 引导安装系统英文识别器，或随包离线模型（参考 [Umi-OCR](https://github.com/hiroi-sora/Umi-OCR)），需确认 |
| B12 | 翻译结果流式输出 | P2 | 已在[全面优化方案](full-optimization.md) P2 |
| B13 | 听写与跟读 | P3 | 参考 [shadowing](https://github.com/Duy-Phuong/shadowing)、[shadowing-english](https://github.com/TideSparrow/shadowing-english) |
| B14 | 学习统计页 | P3 | 收藏、复习、连续天数热力图 |
| B15 | 多来源释义对照 | P3 | 参考沙拉查词、Easydict |
| B16 | 图片与扫描 PDF 批量识别 | P3 | 参考 Umi-OCR |
| B17 | PDF 段落对照翻译 | P3 | 参考 [PDFMathTranslate](https://github.com/PDFMathTranslate/PDFMathTranslate)、[BabelDOC](https://github.com/funstory-ai/BabelDOC) |
| B18 | 外部调用：`flowword://` 链接与命令行 | P3 | 参考 Pot 外部调用、Umi-OCR 本机接口 |
| C1 | 实测真实视频网站与本地播放器 | P1 | YouTube、B 站、PotPlayer、VLC、网课平台 |
| C2 | 实测 Word、PDF 阅读器、微信等程序里的划词和悬停 | P1 | |
| C3 | 没接入系统媒体控制的播放器怎么暂停 | P2 | 按程序配置暂停键，会向该程序发按键，需确认 |
| C4 | 启动日志多线程写入会丢行 | P3 | 给日志写入加锁 |
| C5 | 高对比度与读屏检查 | P3 | |
| C6 | 旧版 Electron 桌面代码是否下线 | P3 | 需确认 |

---

## 8. 等你确认的事项

1. **1.6 桌面来源**：给两端共用的存储加「桌面」来源，备份格式升到 v5（旧备份照样能导入）
2. **第 4 节 实时辅助字幕**：需要你在系统里开启一次实时辅助字幕并安装英文语音
3. **第 6 节 Anki**：字段是否按上面的默认；要不要「收藏时自动同步」；是否需要保存收藏时的小图
4. **第 5 节 快捷键**：剪贴板翻译 Ctrl+Alt+F10、静默识别 Ctrl+Alt+F11 是否合适
5. 第 7 节里标「需确认」的：B6 原声、B7 FSRS、B9 与扩展联动、B11 识别方案、C3 暂停键、C6 旧版代码

---

## 9. 参考的开源项目

- [SakiRinn/LiveCaptions-Translator](https://github.com/SakiRinn/LiveCaptions-Translator) — 基于 Windows 实时辅助字幕的实时翻译
- [pot-app/pot-desktop](https://github.com/pot-app/pot-desktop) — 划词翻译、截图 OCR、剪贴板监听、外部调用
- [STranslate/STranslate](https://github.com/STranslate/STranslate) — Windows 翻译与 OCR，静默 OCR、离线 PaddleOCR
- [tisfeng/Easydict](https://github.com/tisfeng/Easydict) — 多服务查词翻译、静默截图识别
- [asbplayer/asbplayer](https://github.com/asbplayer/asbplayer) — 字幕句子挖掘、Anki 制卡带截图与音频
- [yomidevs/yomitan](https://github.com/yomidevs/yomitan) — 悬停词典、AnkiConnect 制卡
- [crimx/ext-saladict](https://github.com/crimx/ext-saladict) — 多词典划词、生词本与 Anki / 欧路同步
- [open-spaced-repetition](https://github.com/open-spaced-repetition) — FSRS 复习算法（[fsrs4anki](https://github.com/open-spaced-repetition/fsrs4anki)）
- [mrWD/double-subtitles](https://github.com/mrWD/double-subtitles)、[umlx5h/LLPlayer](https://github.com/umlx5h/LLPlayer)、[israelo19/sublingo](https://github.com/israelo19/sublingo)、[umutgokbulak/SceneLingo](https://github.com/umutgokbulak/SceneLingo) — 双语字幕与边看边学
- [PDFMathTranslate/PDFMathTranslate](https://github.com/PDFMathTranslate/PDFMathTranslate)、[funstory-ai/BabelDOC](https://github.com/funstory-ai/BabelDOC) — 保留排版的 PDF 双语翻译
- [hiroi-sora/Umi-OCR](https://github.com/hiroi-sora/Umi-OCR) — 离线批量 OCR、段落合并、忽略区域
- [Duy-Phuong/shadowing](https://github.com/Duy-Phuong/shadowing)、[TideSparrow/shadowing-english](https://github.com/TideSparrow/shadowing-english) — 听写与跟读练习
