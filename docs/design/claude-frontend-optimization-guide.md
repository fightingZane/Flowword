# FlowWord 前端审美与可用性重构建议书（供 Gemini 执行）

> **编写日期**：2026-11-21  
> **适用版本**：FlowWord 0.10.2（Windows Electron 桌面端 + 共享/扩展端 UI）  
> **核心目标**：让 FlowWord 桌面端彻底告别“560px 原型表单堆砌”和“功能用不了”的状态，回归 FlowWord 自身的 **Midnight Emerald（午夜墨绿 · 静读编辑感）** 设计体系（对齐 `docs/design/flowword-v2.html` 与 `docs/assets/wordbook.png`），同时顺手打磨扩展/共享端的 3 处明显视觉瑕疵，并 100% 保持既有安全边界与全部自动化测试通过。

---

## 一、现状诊断：为什么当前前端“太丑”且“用不了”

### 1.1 桌面端可用性硬伤（“用不了”的根因）

1. **窗口尺寸逼仄 + 原生开发菜单栏暴露**（`desktop/main.cjs:44, 77`）
   - `createWindow()` 默认 `560 × 720`，主面板与设置页共用这一窄窗，内容上下截断、标题被卷出首屏。
   - 所有窗口均未设置 `autoHideMenuBar: true` 与应用图标 `icon`，打开即显示英文 Chromium 原生菜单栏（`File / Edit / View / Window / Help`）和默认 Electron 图标。
2. **重复点击反复新建重复窗口**（`desktop/main.cjs:60-64, 144`）
   - 每次点击「单词本与复习 / 配置 / 本地 PDF」都直接 `createWindow(...)`，不会复用已打开的同模式窗口，用户点两下就会弹出一堆重复窗口。
3. **内置学习浏览器地址栏无法输入普通域名**（`desktop/main.cjs:43`）
   - `new URL(source ? source.url : value)` 强制要求带协议头，用户输入 `youtube.com`、`bbc.com` 或 `127.0.0.1:8080` 直接抛 `Invalid URL` 失败。
   - 学习浏览器无快捷站点入口，已打开的学习窗口列表也没有“一键切回/聚焦”功能。
4. **翻译结果被塞进页面底部的状态栏，完全无法用于日常学习**（`desktop/renderer/main.tsx:53-54`）
   - 点击「翻译文字」后，中文译文直接写进最底部的 `<p role="status">{notice}</p>`：不仅被挤在首屏之外，还会与“已加入单词本 / 报错”互相覆盖；没有独立译文卡片、没有复制译文、没有朗读、没有收藏整句、没有句子结构解析（`SentenceAnalysis`）。
5. **查词结果缺少动作闭环，按钮位置割裂**（`desktop/renderer/main.tsx:47-52`）
   - 离线词典只输出裸露纯文本 `<p className="meaning">`：没有音标胶囊、没有美/英发音（`SpeechButton`）、没有按需「AI 例句与详解」入口。
   - 「收藏查词结果」按钮被孤立放在页面最底部（距释义区隔着巨型 `<textarea>` 和网址框，相距 400px+）。
   - 打开 `SaveEntryForm` 时外层缺少 `.fw-app` 类名，且受全局 `.desktop textarea { min-height: 180px }` 污染，收藏表单排版严重变形。
6. **设置页信息爆炸且存在致命交互与对比度陷阱**（`desktop/renderer/main.tsx:47-49`, `desktop/renderer/DesktopSettings.tsx`）
   - 在 560px 窄窗里将「全局快捷键 + `DesktopSettings`（4 个 Tab）+ 游离的 Codex CLI 按钮 + `ModelSettings`（自带重复的“键盘快捷键”区块和会递归打开新设置窗的按钮）」全部纵向硬拼成超长单列。
   - 快捷键录制仅用 `event.key.toUpperCase()`，按下 `Space`、`ArrowUp`、`+` 等按键会生成非法 Electron 快捷键。
   - **高危样式陷阱（历史截图 `test-results/desktop-settings.png` 已踩坑）**：`entrypoints/settings/style.css` 存在无作用域的全局规则 `button { background: #b9dec5; color: #173526; }`、`main { max-width: 760px; margin: 40px auto; }`、`label { margin: 20px 0 }`。一旦在桌面设置页懒加载 `ModelSettings`，这些全局规则会立刻污染外部按钮文字颜色（导致深色卡片按钮变成 `#173526` 深绿字配 `#1c3024` 深绿底，完全看不清！）。
7. **常驻悬浮球难看且难拖**（`desktop/renderer/main.tsx:41`, `desktop/renderer/style.css:1`）
   - 60px 圆按钮里挤着纯文本 `F` 和 `⠿`，视觉偏移生硬，只有 18px 极小区域支持 `-webkit-app-region: drag`。
8. **关键状态不可见**
   - 主面板不展示“当前实际翻译服务（是否已开启联网/模型名）”，也不展示“今日待复习词条数”，用户点击翻译报错后才知道未配置模型。

### 1.2 全局 CSS 互相污染（“太丑了”的架构根因）

- `desktop/renderer/main.tsx:9-11` 在入口无条件导入了 `floating.css`、`entrypoints/wordbook/style.css` 和 `desktop/renderer/style.css`：
  - `wordbook/style.css` 顶层定义了浅色 `:root` 变量并作用于 `html, body, #root`；
  - `desktop/renderer/style.css` 写满了裸标签选择器（`button`, `input`, `textarea`, `section`）；
  - 懒加载的 `entrypoints/settings/style.css` 和 `entrypoints/pdf/style.css` 同样直接改写 `main`, `button`, `input`, `label`, `section`。
- 几套样式在同一个 HTML 壳里互相覆盖，改一处坏三处。

### 1.3 扩展与共享端顺手可修的 3 处视觉瑕疵（已在截图确认）

1. **PDF 阅读器**（`entrypoints/pdf/main.tsx`, `entrypoints/pdf/style.css`, 截图 `test-results/pdf-reading.png`）：
   - 顶部裸露浏览器原生灰色 `<input type="file">`（「选择文件」方框），与暗绿主题割裂。
   - 打开 2 页 PDF 翻到空白扫描页时，正文区错误回退显示「选择一个英文PDF开始阅读」（应只在 `!name && !busy` 时显示）。
2. **网页划词展开卡**（`src/ui/SelectionApp.tsx:152`, 截图 `test-results/selection-v07-translation.png`）：
   - `自动翻译已关闭` 提示框过大，占据顶部近 1/3 高度，把真正重要的英文原文与中文译文压到下方；底部「翻译当前选区 / 收藏选区 / 复制译文」缺少主次按钮层级。
3. **图片翻译内嵌设置底栏**（`src/ui/ImageLearningApp.tsx`, `src/ui/image-learning.css`, 截图 `test-results/ocr-result.png`）：
   - 提示条「已加入单词本」叠压在底部快捷键 `<kbd>Alt</kbd><kbd>Shift</kbd><kbd>I</kbd>` 上方。

---

## 二、统一设计语言与 CSS 隔离铁律

### 2.1 设计系统 Tokens（严格对齐 FlowWord v2 午夜墨绿）

所有桌面端 UI 统一使用以下语义变量（**不再使用 `#192d25` / `#304d40` / `#557564` 这套发灰的旧色**）：

| Token | 色值 | 用途 | 对比度要求 |
| --- | --- | --- | --- |
| `--dk-bg` | `#0d1814` | 窗口底层画布背景 | — |
| `--dk-bar` | `#12201b` | 顶部栏、侧边导航轨、底栏 | — |
| `--dk-panel` | `#172721` | 一级功能卡片容器背景 | 与 `--dk-bg` 形成清晰层次 |
| `--dk-card` | `#1e3129` | 卡片内嵌子块（释义区、译文区、热键卡） | — |
| `--dk-hover` | `#253c32` | 次按钮/列表项悬浮底色 | — |
| `--dk-line` | `#2d443a` | 卡片与输入框常规 1px 描边 | 低存在感精细边框 |
| `--dk-line-strong` | `#446656` | 聚焦态/选中态描边 | — |
| `--dk-text` | `#edf3ed` | 主正文、标题、按钮主字 | 对 `#172721` 对比度 > 13:1 |
| `--dk-text-2` | `#cad9ce` | 中文译文、释义正文 | 对 `#1e3129` 对比度 > 9:1 |
| `--dk-muted` | `#94aa9b` | 副标题、说明、次级标签 | 对 `#172721` 对比度 ≥ 5.5:1（过 AA） |
| `--dk-accent` | `#b9dec5` | 唯一主强调色（主 CTA、选中高亮） | — |
| `--dk-accent-hover` | `#cbe9d4` | 主 CTA 悬浮色 | — |
| `--dk-on-accent` | `#10281c` | 主强调色按钮上的文字 | 对 `#b9dec5` 对比度 > 10:1 |
| `--dk-accent-soft` | `rgba(185, 222, 197, 0.12)` | 选中态/状态徽章柔光底 | — |
| `--dk-danger` | `#f0b395` | 错误提示文字（暖珊瑚，不刺眼） | 对 `#1e3129` 对比度 > 7:1 |
| `--dk-danger-bg` | `rgba(240, 179, 149, 0.12)` | 错误提示条底色 | — |

### 2.2 排版、圆角与间距标尺
- **字体栈**：`'Segoe UI Variable', 'Segoe UI', 'Microsoft YaHei UI', system-ui, sans-serif`；英文词头/音标/快捷键使用 `font-variant-numeric: tabular-nums` 与等宽栈 `'Cascadia Code', 'Consolas', monospace`。
- **字号层级**：
  - 品牌字标 `18px / 600`；卡片主标题 `17px / 600`；查词英文词头 `24px / 600`；
  - 正文与输入控件 `15px / 1.6`（清晰利落，不再使用过于臃肿的全局 17px 导致空间局促；设置项与阅读正文保持 ≥ 15px–17px 舒适可读）；
  - 辅助说明/胶囊标签 `13px / 1.5`（不小于 13px）。
- **圆角体系**：一级卡片 `16px`、内嵌块 `12px`、输入框与按钮 `10px`、胶囊徽章 `999px`。
- **呼吸感留白**：主画布内边距 `20px 24px 28px`，卡片内边距 `20px`，栅格间距 `16px`。

### 2.3 CSS 隔离铁律（MUST FOLLOW — 防止再次踩坑）

1. **彻底按窗口懒加载外部页面组件与样式**：
   - 在 `desktop/renderer/main.tsx` 中，将 `Wordbook` 也改为 `lazy(() => import('../../entrypoints/wordbook/Wordbook').then(...))`（同时把 `entrypoints/wordbook/style.css` 移入 `Wordbook` 入口或 `desktop/renderer/DesktopWordbook.tsx` 包装组件内加载），禁止在 `home` / `settings` / `ball` / `capture` / `pdf` 加载词本样式！
   - 仅在 `mode === 'wordbook'` 时写入 `document.documentElement.dataset.bookTheme`（默认 `'dark'`）。
2. **禁止在 `desktop/renderer/style.css` 中写任何无前缀的裸元素选择器**（禁止 `button { ... }`、`input { ... }`、`textarea { ... }`、`main { ... }`、`section { ... }`、`label { ... }`）：
   - 所有桌面专属样式必须以 `.dk-*` 类名或 `html[data-mode="home"|"settings"|"ball"|"capture"]` 为作用域前缀。
3. **防御 `entrypoints/settings/style.css` 的全局样式反噬（最关键！）**：
   - 当 `mode === 'settings'` 懒加载 `ModelSettings` 时，`entrypoints/settings/style.css` 会注入全局 `button { background: #b9dec5; color: #173526; }`、`main { max-width: 760px; margin: 40px auto; }`、`label { display: block; margin: 20px 0; }` 等规则。
   - **硬性解法**：
     1. 桌面端所有自定义按钮均显式使用 `.dk-btn` / `.dk-btn-primary` / `.dk-btn-ghost` / `.dk-hotkey-card` 等高特异性类（如 `html[data-mode="settings"] .dk-hotkey-card { background: var(--dk-card); color: var(--dk-text); border: 1px solid var(--dk-line); }`），**绝对显式同时声明 `background` 和 `color`**，杜绝暗底暗字！
     2. 桌面设置页的外层容器用 `<div className="dk-shell">` 而非 `<main>`，避免被 `settings/style.css` 的 `main { max-width: 760px; margin: 40px auto; }` 误伤；把 `<ModelSettings />` 包在 `<div id="desktop-model" className="dk-model-host">` 内，并仅针对 `.dk-model-host main` 重置为无外边距、融入 `.dk-card` 体系的扁平卡片风格，同时隐藏 `.dk-model-host` 内冗余的扩展快捷键说明区（由上方的桌面全局快捷键卡片统一承担）。

---

## 三、分模块详细改造方案（Gemini 执行蓝图）

### 模块 A：Electron 主进程与通信桥接（`desktop/main.cjs`、`desktop/preload.cjs`、`desktop/renderer/browser.ts`）

#### A.1 窗口规格、单例复用与视觉净化（`desktop/main.cjs`）
1. **统一窗口默认参数**：
   - `icon: path.join(root, 'dist/icons/256.png')`
   - `autoHideMenuBar: true`（隐藏开发菜单栏，保留 Windows 复制粘贴等原生编辑热键）
   - 各模式推荐尺寸与标题：
     - `home`：`width: 1040, height: 740, minWidth: 720, minHeight: 560, title: 'FlowWord · 桌面学习', backgroundColor: '#0d1814'`
     - `settings`：`width: 1020, height: 760, minWidth: 720, minHeight: 580, title: 'FlowWord · 桌面设置', backgroundColor: '#0d1814'`
     - `wordbook`：`width: 1200, height: 820, minWidth: 780, minHeight: 580, title: 'FlowWord · 单词本与复习', backgroundColor: '#101d19'`
     - `pdf`：`width: 1120, height: 820, minWidth: 720, minHeight: 560, title: 'FlowWord · 本地 PDF 阅读', backgroundColor: '#101d19'`
     - `ball`：`width: 68, height: 68`（留足透明光晕与拖拽手柄空间）
2. **窗口单例复用**（`singletons = new Map()`）：
   - `open` 命令支持字符串 `'home' | 'wordbook' | 'settings' | 'pdf'` 或对象 `{ mode: 'wordbook', review?: boolean }`。
   - 若对应 `mode` 的窗口已存在且未销毁：取消最小化、`show()`、`focus()` 并返回其 `id`（若 `mode === 'wordbook' && value.review` 可发消息或重载 `?mode=wordbook&review=1`）。首次打开仍调用 `createWindow()`，100% 兼容 `desktop-e2e.mjs` 的 `app.waitForEvent('window')`。
3. **内置学习浏览器 `browse()` 体验修复**：
   - 规范化输入地址：
     - 去掉首尾空白；若不含协议头（`!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)`），对 `localhost` / `127.0.0.1` / `[::1]` 自动补 `http://`，其余普通域名自动补 `https://`。
     - 仍严格拒绝非 `http:`/`https:` 协议及含 `username`/`password` 的 URL。
   - 学习窗口同样设置 `autoHideMenuBar: true`、`icon`、`backgroundColor: '#101d19'`。
   - 新增窗口聚焦命令 `sites:focus`（入参为窗口 `id`）：`sites` 返回 `{ id, origin, url, title }`，点击主面板中已打开的学习窗口列表项直接前置聚焦，而不是重复新开窗口。
   - 在 `pages` 增删或页面标题/导航变化（`page-title-updated` / `did-navigate`）时，向 `windows` 发送轻量的 `notify({ sitesChanged: true })`，主面板自动实时刷新已打开的学习窗口列表。
4. **白名单与桥接补充**：
   - `desktop/preload.cjs` 的 `allowed` 集合新增 `'sites:focus'`。
   - `desktop/renderer/browser.ts` 的 `dispatch()` 新增 `FLOWWORD_REVIEW_SUMMARY` 分支（调用 `reviewDueCount(100)`，返回 `{ ok: true, count, capped }`），让桌面主面板直接显示真实的「今日待复习」数字。

---

### 模块 B：桌面主面板 `mode=home`（双栏 Bento 静读工作室）

文件：`desktop/renderer/main.tsx`（可拆分为 `desktop/renderer/DesktopHome.tsx` 保持清晰）+ `desktop/renderer/style.css`

#### B.1 整体布局结构
```text
┌─────────────────────────────────────────────────────────────────────────┐
│ [F↗] FlowWord 桌面学习   (● 云端模型 · deepseek) (今日待复习 12)        │
│                                [ 框选识别 ]  [ 单词本与复习 ]  [ 配置 ]  │
├────────────────────────────────────┬────────────────────────────────────┤
│ 【左栏 1.15fr — 核心查词与翻译】    │ 【右栏 0.85fr — 浏览与文档入口】    │
│                                    │                                    │
│ ┌─ 卡片1：快速查词 ──────────────┐ │ ┌─ 卡片3：内置学习浏览器 ────────┐ │
│ │ [ 查找单词或词组       × ][查词]│ │ │ [ https://www.youtube.com ][打开]│
│ │ ┌─ .meaning 结果卡片 ─────────┐│ │ │ 常用：YouTube · BBC · Wiki · TED│ │
│ │ │ resilient  /ri'ziliənt/     ││ │ │ 已打开的学习窗口（点击切换）：   │ │
│ │ │ [美音♪][英音♪]              ││ │ │  ● YouTube - ...     [切到窗口] │ │
│ │ │ a. 弹回的，有弹力的          ││ │ └────────────────────────────────┘ │
│ │ │ ─────────────────────────── ││ │                                    │
│ │ │ [收藏查词结果] [AI例句与详解]││ │ ┌─ 卡片4：本地 PDF 与快捷键 ─────┐ │
│ │ │ (展开AI双语例句 / 内联收藏)  ││ │ │ [本地PDF阅读] 离线提取文字即选译│ │
│ │ └─────────────────────────────┘│ │ │ ───────────────────────────────  │ │
│ └────────────────────────────────┘ │ │ 全局快捷键（可点击右上角配置改键）│ │
│                                    │ │  截图翻译      Ctrl + Alt + F9   │ │
│ ┌─ 卡片2：截图识别与文本翻译 ────┐ │ │  暂停/继续     Ctrl + Alt + F8   │ │
│ │ 标题        [粘贴][清空][朗读] │ │ │  重听当前句    Ctrl + Alt + F7   │ │
│ │ [ textarea aria-label=识别文字]│ │ └────────────────────────────────┘ │
│ │ [ 翻译文字 ] [收藏整句] [语法] │ │                                    │
│ │ ┌─ 中文译文卡片 (role=status) ┐│ │                                    │
│ │ │ 中文译文             [复制] ││ │                                    │
│ │ │ 每天坚持学习英语             ││ │                                    │
│ │ └─────────────────────────────┘│ │                                    │
│ └────────────────────────────────┘ │                                    │
└────────────────────────────────────┴────────────────────────────────────┘
  响应式规则：窗口宽度 < 820px 时自动平滑折为单列，无横向滚动条。
```

#### B.2 关键交互与细节打磨
1. **顶栏（Sticky Header）**：
   - 左侧：`<FlowMark size={20} />` 放在 `34×34` 的 `--dk-accent` 圆角块内 + `FlowWord` + `桌面学习` 副标签。
   - 中间状态胶囊：
     - **服务状态胶囊**（点击直达设置页模型区）：实时调用 `FLOWWORD_PROVIDER_PUBLIC` 并监听 `FLOWWORD_PROVIDER_CHANGED` 刷新。已开启云端/CLI 显示绿点 `● 云端模型 · {model}`，未联网显示灰点 `○ 仅离线词典 · 点击配置模型`。
     - **今日待复习胶囊**（调用 `FLOWWORD_REVIEW_SUMMARY` 并监听 `FLOWWORD_BOOK_CHANGED` 刷新）：有待复习时显示 `今日待复习 {count}`，点击直接打开单词本复习页。
   - 右侧操作组：
     - **主按钮（薄荷强调色）**：`框选识别`（`aria-label` 与文案精确保持 `框选识别`）。
     - **次按钮**：`单词本与复习`、`配置`。
2. **卡片 1 · 快速查词**：
   - 输入框 `placeholder="查找单词或词组"`，右侧带一键 `清空`（有输入时出现）和主按钮 `查词`。支持回车提交。
   - 查词后展示精致的 `.meaning` 内嵌结果块：
     - 顶部行：英文词头（`22px / 600`）+ `/音标/` 胶囊 + `<SpeechButton text={lookedWord} />`（复用现有美音/英音朗读组件！）。
     - 正文区：分行清晰展示释义文本（词性高亮或舒适行高 `1.7`）。
     - 动作栏紧贴释义下方（**不再丢到页面最底！**）：`收藏查词结果` 按钮 + 按需 `AI 例句与详解` 按钮（用户显式点击才调 `FLOWWORD_LOOKUP`，不自动扣费）。
     - 若用户点击 `AI 例句与详解`，在卡片内平滑展开 AI 详细释义 + 2–3 条带朗读按钮的双语例句，并清晰标注「AI 生成例句」。
     - 若点击 `收藏查词结果`，将 `<SaveEntryForm />` 包在 `.fw-app.dk-save-sheet` 容器内优雅展开（支持覆层弹窗或卡片内展开，紧凑合理，不受主 `textarea` 高度影响）。
3. **卡片 2 · 截图识别与文本翻译**：
   - 卡片顶栏：标题 + 右侧轻量工具按钮（`粘贴`、`清空`、有内容时显示 `<SpeechButton text={text} />`）。
   - `<textarea aria-label="识别文字">`：默认高度 `128px`（可垂直拉伸），柔和深底 `#0f1d18`，右下角显示字符数提示。
   - 操作条：`翻译文字`（薄荷主按钮，翻译中显示「翻译中…」并禁用防重复提交）+ `收藏整句`（有原文时可一键收藏并自动带入当前译文）+ `<SentenceAnalysis text={text} />`（点击即可解析句子主干与从句结构！）。
   - **独立中文译文卡片**（紧贴操作条下方，**务必带 `role="status"`** 以同时兼顾无障碍朗读和 `desktop-e2e.mjs` 的 `home.getByRole('status').filter({ hasText: '每天坚持学习英语' })` 断言！）：
     - 标题 `中文译文` + 右侧 `复制译文` 按钮 + 大字号清晰译文正文（`16px / 1.75`，`--dk-text`）。
     - 若翻译失败，以暖珊瑚错误卡片呈现，附「前往配置模型」快捷跳转按钮。
4. **卡片 3 · 内置学习浏览器**：
   - URL 表单：`<input aria-label="学习网页" placeholder="输入网址，如 youtube.com 或文章链接" />` + `打开学习网页` 主按钮（回车即可打开，不再因漏写 `https://` 报错）。
   - **快捷学习站点胶囊**：`YouTube`、`BBC Learning English`、`Wikipedia`、`TED Talks`，点击即一键打开（同时回填 URL）。
   - **已打开的学习窗口列表**：展示标题与域名，点击右侧「切换」按钮调用 `sites:focus` 直接前置聚焦对应窗口。
5. **卡片 4 · 本地 PDF 与全局快捷键速览**：
   - 突出 `本地PDF阅读` 按钮（附简要图标与“离线提取文字 · 不上传文件”副文案）。
   - 底部展示当前 3 项全局快捷键只读徽章（以规范的 `<kbd>` 键帽显示，如 `Ctrl` + `Alt` + `F9`），并带「修改快捷键」快捷跳转。
6. **独立轻提示条（Toast）**：
   - 用于「已加入单词本」「已复制」「没有取得当前屏幕…」等短暂反馈，采用精致的顶栏下方细条或右下角浮动胶囊（带 `role="status"` 与关闭按钮 `×`），绝不覆盖翻译卡片！

---

### 模块 C：桌面设置中心 `mode=settings`（零样式冲突的现代双栏设置）

文件：`desktop/renderer/main.tsx` + `desktop/renderer/DesktopSettings.tsx` + `desktop/renderer/style.css`

#### C.1 布局结构（兼顾美观 + E2E 零点击可见性）
- **外层使用 `<div className="dk-shell dk-settings-shell">`**（避开 `entrypoints/settings/style.css` 对 `<main>` 的全局覆盖）。
- **顶部固定栏**：`<FlowMark />` + `FlowWord · 桌面设置` + 当前服务状态胶囊 + 右侧「返回主面板」「单词本与复习」。
- **双栏主体（左侧 `220px` 粘性锚点目录 + 右侧卡片流，`< 820px` 折为单列）**：
  - 左侧目录（点击平滑滚动至对应区域）：
    1. `全局快捷键`（`#sec-shortcuts`）
    2. `翻译模型与 API`（`#sec-model`）
    3. `学习偏好与网站`（`#sec-prefs`）
    4. `本机 Codex CLI`（`#sec-cli`）
  - **关键兼容原则**：右侧 4 张卡片**全部默认挂载可见**（不隐藏 `ModelSettings` 和快捷键表单在未选中 Tab 后），这样既支持像 VS Code / macOS 系统设置一样顺滑滚动浏览，又能让 `desktop-e2e.mjs` 打开设置窗口后直接定位 `保存快捷键` 与 `HTTPS 接口完整地址`。

#### C.2 四张设置卡片具体改造
1. **卡片 1 · 全局快捷键（`#sec-shortcuts`）**：
   - 顶部展示 3 张清晰可点击的动作状态卡（桌面截图翻译 / 暂停与继续视频 / 重听当前句）：
     - **严防暗底暗字**：卡片强制写明 `background: var(--dk-card); color: var(--dk-text); border: 1px solid var(--dk-line);`，内部标题用 `--dk-text`（`#edf3ed`），快捷键 `<kbd>` 用深底 `#0d1814` 配 `--dk-accent`（`#b9dec5`）亮薄荷字；选中态用 `border-color: var(--dk-accent); background: var(--dk-accent-soft);`，**绝不使用亮底深字类覆盖整个卡片**！
     - 点击任意一张动作卡同步切换下方的 `hotkeyAction` 与当前快捷键。
   - 下方保留标准的 `<select aria-label="快捷键功能">` + `<input aria-label="快捷键" readOnly />` + `<button>保存快捷键</button>` + 行内 `role="status"` 状态反馈。
   - **修复按键录制映射函数** `formatAccelerator(event)`：
     - 忽略纯修饰键；
     - 规范映射：`Space` (`' '`) → `'Space'`、`ArrowUp/Down/Left/Right` → `'Up'/'Down'/'Left'/'Right'`、`Escape` → 清空提示、`F1–F24` 保持原样、单字母/数字使用 `event.code` 辅助（解决 Windows 上 `Alt` 组合导致 `event.key` 异常的问题，如 `KeyA` → `'A'`、`Digit1` → `'1'`）。
2. **卡片 2 · 翻译模型与 API 密钥（`#sec-model`）**：
   - 将 `<ModelSettings />` 放进 `<div id="desktop-model" className="dk-model-host">`。
   - 用 `.dk-model-host` 高特异性样式将 `entrypoints/settings/style.css` 驯服为统一午夜墨绿扁平卡片：
     - 去除内部 `main` 的重复边框/阴影/外边距（`margin: 0; max-width: none; border: 0; box-shadow: none; background: transparent; padding: 0;`）。
     - 隐藏内部重复的“键盘快捷键” `<section>` 与冗余的“修改键盘快捷键”按钮（因为桌面版已在上方提供真正的全局快捷键配置）。
     - 保持 `授权接口并保存` 为薄荷主按钮，`测试连接 / 清除密钥 / 清除译文缓存` 为精致线框次按钮。
3. **卡片 3 · 学习偏好与网站范围（`#sec-prefs`）**：
   - 重写 `DesktopSettings.tsx` 视觉结构：顶部采用胶囊分段导航（`视频学习` / `文字学习` / `图片翻译` / `网站范围`），所有开关改用统一的高质感滑动 Toggle Switch（对齐扩展版 `ImageSettings` 的现代开关样式），网站列表展示已打开的内嵌学习窗口，空态给出友好引导文案（「在主面板打开英文网页后，可在此逐站控制启用状态」）。
4. **卡片 4 · 本机 Codex CLI 一键桥接（`#sec-cli`）**：
   - 把原本游离在 `DesktopSettings` 最底部的裸按钮升级为独立卡片：简明说明 + 状态标签 + `连接本机 Codex CLI` 按钮。

---

### 模块 D：常驻悬浮球 `mode=ball` 与屏幕框选层 `mode=capture`

1. **悬浮球 `mode=ball`**（`desktop/renderer/main.tsx` + `desktop/renderer/style.css`）：
   - 68×68 透明窗口内居中放置一个设计精良的悬浮组件：
     - 主体为 `48×48` 圆形深墨绿渐变玻璃球（`background: radial-gradient(circle at 30% 25%, #2a4b3c, #13251e)`、`border: 1.5px solid rgba(185, 222, 197, 0.5)`、`box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45)`），正中渲染 `<FlowMark size={22} />`（`color: #d6f0de`），左键打开主面板，右键打开设置。
     - 底部紧贴一条极简精巧的 `28×10` 圆角胶囊拖拽手柄（`-webkit-app-region: drag`，三点微纹，悬浮高亮），既不挤压 Logo，又让拖动定位清晰直观。
2. **屏幕框选层 `mode=capture`**（`desktop/renderer/DesktopCapture.tsx` + `desktop/renderer/style.css`）：
   - 保留 `.capture`、`.selection`、`.capture-handle`、`.capture-nw`..`.capture-w` 的全部类名、指针捕获与拖拽防干扰逻辑。
   - 选框样式升级：清晰薄荷边框 `2px solid #b9dec5`，选框左上角悬浮显示实时尺寸小胶囊（如 `420 × 180`）。
   - 底部操作栏 `<aside>` 改为居中悬浮毛玻璃控制条（`left: 50%; transform: translateX(-50%); bottom: 28px; background: rgba(16, 29, 25, 0.92); backdrop-filter: blur(12px); border: 1px solid #34483e; border-radius: 14px; box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45)`）：
     - 提示文字 + 键帽 `<kbd>Enter</kbd>` / `<kbd>Esc</kbd>`；
     - `识别选区` 用薄荷主强调按钮，`重新框选` 用线框次按钮，`取消` 用轻量文字按钮。

---

### 模块 E：扩展与共享端 3 处顺手精修（P1）

1. **PDF 阅读器美化**（`entrypoints/pdf/main.tsx` + `entrypoints/pdf/style.css`）：
   - 顶部增加 `<FlowMark size={20} />` 品牌图标；将裸露原生 `<input type="file">` 视觉隐藏（保持 `aria-label="打开本地PDF"` 在 DOM 中且可被 Playwright `setInputFiles` 正常操作！），外层 `<label className="pdf-upload-btn">` 做成薄荷主按钮样式（「选择本地 PDF」）。
   - 修复空页误提示：当 `name` 已有文件名但 `text` 为空时，正文区不再显示「选择一个英文PDF开始阅读」，而是显示柔和的空状态提示（与已有 `本页无可选文字，扫描件请使用图片翻译` 协调）。
   - 翻页导航栏做成居中胶囊页码器（`上一页` · `1 / 12` · `下一页`），提升阅读仪式感。
2. **网页划词「自动翻译已关闭」提示瘦身**（`src/ui/SelectionApp.tsx:152` + `src/ui/selection.css`）：
   - 保留全部文案与精确按钮名（`自动翻译已关闭`、`开启固定框自动翻译并翻译` / `开启普通划词自动翻译并翻译`），但用更紧凑的横排卡片排版（单行标题 + 精简小按钮 + 减小上下 padding），让英文原文和译文立即成为视觉主角。
3. **图片翻译内嵌设置 Toast 防遮挡**（`src/ui/ImageLearningApp.tsx` / `src/ui/image-learning.css`）：
   - 当嵌入设置视图展示时，状态提示（`已加入单词本`）采用独立流式底栏或给予主内容足够的底部预留间距，不再压住快捷键 `<kbd>`。

---

## 四、自动化测试兼容性红线（Gemini 实施必核清单）

修改 UI 时，以下选择器、角色、文案与初始可见性**绝对禁止破坏**：

| 测试套件 | 必保选择器与契约 |
| --- | --- |
| `scripts/desktop-e2e.mjs` & `scripts/desktop-portable-smoke.mjs` | **Home**：`placeholder="查找单词或词组"`；按钮 `查词`（exact）；结果容器含 `.meaning` 类；按钮 `收藏查词结果`；`SaveEntryForm` 内按钮 `保存到单词本`；`role="status"` 包含 `已加入单词本` 及翻译结果文本（如 `每天坚持学习英语`）；`textbox` `aria-label="识别文字"`；按钮 `翻译文字`（exact）；按钮 `框选识别`（exact）；按钮 `单词本与复习`；按钮 `配置`（exact）；`textbox` `aria-label="学习网页"`；按钮 `打开学习网页`；按钮 `本地PDF阅读`（exact）。 |
| `scripts/desktop-e2e.mjs`（设置窗） | **Settings 打开即默认可见（不可隐藏在未选中 Tab 内）**：`aria-label="快捷键功能"`、`aria-label="快捷键"`、按钮 `保存快捷键`、`role="status"` 含 `已注册`；`aria-label="HTTPS 接口完整地址"`（exact）、`aria-label="模型名称"`（exact）、`aria-label="API Key"`（exact）、按钮 `授权接口并保存`（exact）、`role="status"` 含 `配置已保存`。 |
| `scripts/desktop-e2e.mjs`（框选与悬浮球） | **Capture**：`.capture` 带内联 `backgroundImage`（`data:image/png`）、`.selection`、8 个 `.capture-handle`（含 `.capture-se`）。**Ball**：窗口 URL 含 `mode=ball` 且 `isAlwaysOnTop() === true`。 |
| `scripts/pdf-reading-e2e.mjs` | `aria-label="打开本地PDF"` 的 `<input type="file">` 必须可被 `setInputFiles` 定位；正文容器 `.pdf-text`；气泡 `aria-label="PDF选文翻译"`；按钮 `翻译选文`（exact）、`解析句子结构`（exact）、`关闭`（exact）、`下一页`（exact）；译文容器 `.pdf-translation`；无文字页提示 `本页无可选文字，扫描件请使用图片翻译`；375px 宽无横向溢出。 |
| `scripts/selection-policy-v093-e2e.mjs` | 文案 `自动翻译已关闭`（exact）；按钮 `开启固定框自动翻译并翻译`（exact）、`翻译当前选区`、`固定划词框`（exact）、`取消固定划词框`（exact）；`.fw-selection-original`、`.fw-selection-translation`。 |
| `scripts/ocr-e2e.mjs` | 按钮 `识别翻译`（exact）、`翻译文字`（exact）、`收藏这段文字`（exact）、`设置`（exact）、`关闭图片翻译`、`重新框选`（exact）；`role="status"` 含 `已加入单词本`；内嵌设置 `iframe` 高度 `> 350`。 |

---

## 五、Gemini 分步实施顺序与验收标准

### 实施步骤
1. **Step 1 · 主进程与桥接升级**：按模块 A 修改 `desktop/main.cjs`、`desktop/preload.cjs`、`desktop/renderer/browser.ts`（窗口尺寸/图标/隐藏菜单栏、单例窗口复用、`browse()` 智能补全协议、`sites:focus`、`FLOWWORD_REVIEW_SUMMARY`）。
2. **Step 2 · 样式架构解耦与 Tokens 建立**：重写 `desktop/renderer/style.css`（严格 `.dk-*` + `html[data-mode=...]` 作用域隔离，零裸标签污染）；在 `desktop/renderer/main.tsx` 中将 `Wordbook` 改为懒加载，确保各窗口样式互不侵染。
3. **Step 3 · 桌面主面板重构**：实现模块 B（建议拆分 `desktop/renderer/DesktopHome.tsx`），打通快速查词（含发音、AI 详解、内联收藏）、截图/粘贴翻译独立译文卡与句子解析、智能学习浏览器与快捷站点、PDF/快捷键速览及状态胶囊。
4. **Step 4 · 桌面设置中心、悬浮球与框选层重构**：实现模块 C 与模块 D（`DesktopSettings.tsx`、`DesktopCapture.tsx`、修复按键录制与暗底亮字高对比度、`ModelSettings` 扁平化宿主样式、精修悬浮球与毛玻璃框选栏）。
5. **Step 5 · 扩展与共享端 3 处精修**：按模块 E 优化 `entrypoints/pdf/`、`src/ui/selection.css`、`src/ui/image-learning.css`。
6. **Step 6 · 全链路回归与视觉截图自检**：
   - 运行 `npm run verify:quick`（类型检查 + 全量单测 + 桥接测试 + 扩展生产构建）。
   - 运行扩展相关回归：`npm run test:pdf`、`npm run test:selection-policy`、`npm run test:selection-layout`、`npm run test:ocr`、`npm run test:settings`、`npm run test:hover`。
   - 运行 `npm run desktop:build` 与 `npm run desktop:test`（如遇受限会话 DXGI `E_ACCESSDENIED`，需在 Playwright Electron 中额外对 `home`、`settings`、`wordbook`、`pdf`、`ball` 各自截图到 `test-results/` 并**逐张用 `read_file` 肉眼审阅**！）。

### 视觉验收清单（必须逐张检查截图后才能宣告完成）
- [ ] **`desktop-home.png`（1040×740 及 720×640 两种尺寸）**：顶栏无裁切、两栏对齐舒适、译文在独立卡片清晰展示、查词/收藏/朗读闭环在同一卡片内、无横向滚动条。
- [ ] **`desktop-settings.png`（1020×760 及 720×640）**：左侧目录与右侧卡片层次清晰；3 张快捷键卡片文字清晰明亮（**重点核对绝无暗底暗字**）；`ModelSettings` 融入暗绿卡片无双层框线、无重复快捷键区。
- [ ] **`desktop-wordbook.png` 与 `desktop-pdf.png`**：完全不受桌面主面板 CSS 干扰；PDF 上传按钮精致统一，无裸露灰色文件框。
- [ ] **`desktop-ball.png`**：透明背景无杂边，`<FlowMark />` 居中精致，拖拽手柄清晰可见。
- [ ] **文档同步**：完成后按 `agent.md` 规范更新 `CHANGELOG.md`、`TEST_REPORT.md` 与 `docs/design/desktop-migration-status.md`（未授权前不执行 `git commit` / `push`）。
