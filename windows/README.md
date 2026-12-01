# FlowWord 原生 Windows 版

WinUI 3（Windows App SDK 1.8）+ .NET 10 的原生桌面应用，取代原来的 Electron 桌面预览版。界面、窗口、托盘、全局快捷键、屏幕框选、文字识别全部是原生实现；翻译、单词本、复习、查词等学习逻辑继续复用扩展里已经验证过的代码，跑在后台不可见的 WebView2 里，所以功能和数据规则与浏览器扩展一致。

## 运行

```powershell
npm run native:publish
```

```powershell
.\windows\publish\FlowWord.exe
```

需要本机已安装 .NET 10 桌面运行时和 Windows App Runtime 1.8（Windows 11 通常已自带后者）。用户数据在 `%LOCALAPPDATA%\FlowWord\App`。

用 Visual Studio 开发：先在仓库根目录运行一次 `npm run native:build` 生成网页资源，再打开 `windows\FlowWord.Native.sln`，平台选 x64，按 F5。

## 结构

| 位置 | 作用 |
| --- | --- |
| `FlowWord/App.xaml.cs` | 入口：单实例、启动学习引擎、托盘、全局快捷键、悬浮球、主窗口、首次引导 |
| `FlowWord/UI/MainWindow.cs` | 唯一主窗口：左侧导航（首页、查词与翻译、单词本、复习、学习浏览器、PDF、使用帮助、设置），云母材质 |
| `FlowWord/UI/Pages/` | 各页面，代码构建，切换时缓存复用 |
| `FlowWord/UI/CaptureOverlay.cs` | 框选层：GDI 直接取屏（约 50ms），冻结画面、放大镜、松手即识别、飞入动画 |
| `FlowWord/UI/ResultCard.cs` | 竖长结果卡：截图在顶部，下面带旁注的原文、译文、重点表达；可钉住多张 |
| `FlowWord/UI/BallWindow.cs` | 悬浮球：点击不抢焦点；左键暂停并翻译字幕、右键系统菜单、拖动吸边、跨显示器保持尺寸、待复习角标 |
| `FlowWord/UI/SubtitleController.cs` | 悬浮球左键流程：记下点击时刻画面 → 系统媒体控制暂停 → 找字幕 → 字幕卡；重听、继续观看、框选字幕位置 |
| `FlowWord/UI/GlobalText.cs` | 全局划词工具条、划词卡、悬停释义卡 |
| `FlowWord/UI/AskCard.cs`、`AskClient.cs`、`MarkdownView.cs`、`AskPresets.cs`、`AskSettings.cs` | AI 讲解卡：常用问题与输入框、逐字显示的回答（有限 Markdown 排版）、追问与停止、加入单词本；按 [接口约定](../docs/plans/ai-explain-backend.md) 调用学习引擎，`FLOWWORD_EXPLAIN_FAKE=1` 用本机模拟后端；检查脚本 `npm run native:test:ask` |
| `FlowWord/UI/SentenceView.cs`、`FloatingCard.cs` | 三种卡片共用的学习内容（旁注原句、译文、表达、收藏复制）与可改大小的浮动卡片窗口 |
| `FlowWord/Core/InputWatcher.cs` | 系统低级鼠标钩子与前台窗口跟踪（只看鼠标，不监听键盘） |
| `FlowWord/Core/Uia.cs`、`ClipboardGrab.cs` | 用系统无障碍接口读其他程序的选区与鼠标下的单词；读不到选区时模拟复制并恢复剪贴板 |
| `FlowWord/Core/MediaControl.cs`、`SubtitleLocator.cs` | Windows 系统媒体控制（暂停、继续、回退）；从画面里定位并识别字幕 |
| `FlowWord/Core/Engine.cs` | 后台学习引擎（WebView2）与消息路由；`HostCommands.cs` 实现引擎和学习网页可调用的系统能力 |
| `FlowWord/Core/OcrService.cs` | Windows 自带 OCR；没装英文识别器时再用随包 Tesseract 复核，取词典认得更多的结果 |
| `FlowWord/UI/ClipboardTools.cs` | 剪贴板文字或图片翻译、可选英文复制监听、框选后只复制 OCR 文字 |
| `FlowWord/UI/LiveCaptionMode.cs` | Windows 实时辅助字幕接入，管理系统字幕窗口、断句及可点穿字幕条 |
| `FlowWord/Core/DesktopLearningSource.cs` | 最近学习和词本的桌面来源，匹配程序和媒体后回跳 |
| `FlowWord/Core/AnkiExport.cs` | AnkiConnect 回环接口和本机收藏小图，字段、去重及 CSV 复用 TypeScript 学习引擎 |
| `content/` | 学习浏览器注入脚本（复用扩展的视频与划词组件）与可信页面桥接 |
| `FlowWord/Core/UpdateService.cs`、`Updater.cs` | 应用内更新：从 GitHub Releases 检查、下载并核对安装包，暂存后由新版本程序以 `--apply-update` 在旧进程退出后替换文件（先备份、失败还原）；设置在「设置 → 更新」 |
| `migrate-from-electron.mjs` | 把旧版 Electron 桌面数据导出给原生版，首次启动自动导入 |
| `tests/` | 原生版检查：`npm run native:test`；`npm run native:test:input` 仅跑真实鼠标；`npm run native:test:accept` 依次运行原生和真实输入检查。真实输入需要解锁屏幕，见 [实机验收清单](../docs/ACCEPTANCE.md) |

## 发布更新

应用内「检查更新」读取 GitHub 仓库 `fightingZane/Flowword` 的正式版 Release，找附件 `floword-update.json` 和它指向的安装包 ZIP。

1. 调高 `FlowWord/FlowWord.csproj` 里的 `<Version>`（只认三段版本号，例如 0.11.1）
2. 在仓库根目录运行 `npm run native:release`：发布到 `windows/publish`，写入文件清单 `app-files.json`，在 `release/native/` 生成 `FloWord-<版本>-win-x64.zip` 和 `floword-update.json`（更新内容默认取 `CHANGELOG.md` 第一节，可用 `--notes` 或 `--notes-file` 指定）
3. 在 GitHub 新建 Release（标签例如 `v0.11.1`，不要勾 Pre-release），上传这两个文件并发布

已装的用户：「自动更新」6 小时内在后台下载、退出或下次启动时装好；「手动更新」点「检查更新」后安装。只发布扩展、没有 `floword-update.json` 的 Release 会被忽略。

## 安全边界

- 学习浏览器里的网页只能通过注入脚本发白名单内的学习请求，每条请求带本次运行的随机令牌；网页拿不到 `window.flowwordDesktop`
- 模型请求由主程序代发，只放行用户授权过的域名，不跟随跳转，响应超过 2MB 拒收
- 截图、视频画面、PDF 只在本机处理；只有识别出的文字会在联网翻译开启后发给用户配置的服务
- 开启 Anki 集成后，Anki 专用接口可访问 `http://127.0.0.1:8765`。用户导出或开启自动同步时，随词条发送压缩小图给本机 AnkiConnect
- 全局取词只看鼠标事件，不监听键盘；密码框一律不读；模拟复制前完整备份剪贴板、读完立即恢复，并标记不进剪贴板历史；终端、桌面、资源管理器里不模拟复制
- 设置了 `FLOWWORD_NATIVE_DATA`（开发、测试）时按数据目录区分单实例锁，可与正在使用的正式版同时运行
- 更新只访问 GitHub 的 HTTPS 地址（含跳转后的下载地址），不发送学习数据；安装包核对大小与 SHA-256，解压后按清单逐个文件复核，路径不能越出安装目录；独立数据目录（测试）下不在后台检查，Debug 构建只检查不安装，`FLOWWORD_UPDATE_FEED` 可指向本机测试源
