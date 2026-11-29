# FlowWord 项目交接

FlowWord 用于英文视频字幕、网页划词和图片识别学习，支持收藏、来源回跳和本地复习。项目有 Chrome / Edge 扩展（Manifest V3、WXT、React、TypeScript）和 Windows Electron 桌面预览版，两端共用学习逻辑与多数界面。

## 功能清单与新需求

全部已实现功能按场景列在 [FEATURE_LIST.md](FEATURE_LIST.md) 的功能区。用户把想加的功能写在同一文件的开发区；用户让你实现开发区条目时，按文件末尾的「AI 处理规则」执行，完成并验证后把条目移入功能区。

## 当前工作区

- 记录于 2026-11-26。本机仓库位于 `D:\04_AI_working_space\02_codex_gpt_part\02_Flowword`。[Git 同步说明](docs/GITHUB_SYNC.md) 中的 `02_video_english_learning` 是旧路径。
- 当前分支为 `codex/flowword-093`，尚未推送。`9c02ea1` 为 0.10.2（含 `desktop/` 与 `vendor/ecdict/`），`7e908ea` 为 WinUI 3 前端重新设计与动效。[根目录版本](package.json) 和 [桌面版本](desktop/package.json) 均为 0.10.2。
- 本机已有 `.output/chrome-mv3` 扩展构建和 `desktop/release/FlowWord-0.10.2-desktop-preview.exe`。构建、打包和测试产物由 [.gitignore](.gitignore) 排除。
- 接手前运行 `git status --short --branch`，查看当前任务对应的 diff。代码修改、Git 提交、推送和发布须经用户明确授权。

## 从哪里看代码

| 任务 | 入口与关键文件 |
| --- | --- |
| 视频字幕、重听、精听 | [内容脚本](entrypoints/flowword.content.tsx) 组装 [YouTube 与 HTML5 适配器](src/adapters/) 和 [交互控制器](src/core/interaction-controller.ts)。重听边界与循环分别在 [replay-controller.ts](src/core/replay-controller.ts) 和 [intensive-listening.ts](src/core/intensive-listening.ts)。 |
| 划词、悬浮查词、离线词典 | [SelectionApp.tsx](src/ui/SelectionApp.tsx)、[HoverLookup.tsx](src/ui/HoverLookup.tsx)、[selection-policy.ts](src/core/selection-policy.ts) 和 [offline-dictionary.ts](src/services/offline-dictionary.ts)。构建从 [ECDICT 源数据](vendor/ecdict/) 生成词典分片。 |
| 翻译、模型、站点权限 | [扩展后台](entrypoints/background.ts) 路由消息，[services/](src/services/) 处理请求、取消、缓存和站点授权。配置见 [provider.ts](src/storage/provider.ts) 和 [wxt.config.ts](wxt.config.ts)，可选本机后端见 [Codex 桥接](scripts/codex-bridge.mjs)。 |
| 图片 OCR 和 PDF | 扩展从 [图片内容脚本](entrypoints/image.content.tsx) 进入，使用 [隐藏识别页](entrypoints/ocr-offscreen/main.ts)。PDF 入口在 [entrypoints/pdf/](entrypoints/pdf/)。 |
| 词本、归档和复习 | [词本界面](entrypoints/wordbook/Wordbook.tsx)、[词本存储](src/storage/wordbook.ts)、[归档与备份](src/storage/archive.ts)。 |
| Windows 原生版 | [windows/README.md](windows/README.md)。WinUI 3 主程序在 [windows/FlowWord/](windows/FlowWord/)：[App.xaml.cs](windows/FlowWord/App.xaml.cs) 启动，[MainWindow.cs](windows/FlowWord/UI/MainWindow.cs) 导航，[CaptureOverlay.cs](windows/FlowWord/UI/CaptureOverlay.cs) 与 [ResultCard.cs](windows/FlowWord/UI/ResultCard.cs) 框选翻译，[Engine.cs](windows/FlowWord/Core/Engine.cs) 承载复用的学习引擎（后台 WebView2 运行 desktop/renderer 构建），[HostCommands.cs](windows/FlowWord/Core/HostCommands.cs) 是引擎与学习网页可调用的系统能力。 |
| 旧版 Electron 桌面 | [主进程](desktop/main.cjs) 管窗口、托盘、全局键和截图等系统能力。[隔离预载](desktop/content/preload.ts) 在内置浏览器复用扩展内容脚本，[渲染入口](desktop/renderer/main.tsx) 复用词本和学习界面。 框选层 [DesktopCapture.tsx](desktop/renderer/DesktopCapture.tsx) 与结果卡 [DesktopCaptureCard.tsx](desktop/renderer/DesktopCaptureCard.tsx) 均为预建复用窗口，悬浮球在 [DesktopBall.tsx](desktop/renderer/DesktopBall.tsx)；结果卡正文与扩展图片翻译共用 [CaptureBody.tsx](src/ui/CaptureBody.tsx)，表达卡共用 [ExpressionCard.tsx](src/ui/ExpressionCard.tsx)。 |

网页 DOM 划词与字幕控制在桌面版内置浏览器运行，外部窗口走桌面截图 OCR。改动共享模块时，核对扩展和桌面两端。涉及权限或数据时，保持按站授权、桌面预载隔离、联网默认关闭以及本地 OCR 只将识别文字交给已启用的翻译后端。扩展与桌面数据独立，词本和归档用 JSON 导出、导入迁移。切换扩展加载路径前先备份；交接包只包含项目文件，密钥、浏览器个人资料和词本备份留在本机。

## 构建和回归

从仓库根目录在 PowerShell 执行。推荐 Node.js 24，依赖通过锁文件安装。

```powershell
npm ci
npm run typecheck
npm test
npm run build
```

- **扩展**　开发用 `npm run dev`，安装时在扩展管理页加载 `.output/chrome-mv3`。首次跑浏览器回归前执行 `npm run browser:install`，完整回归用 `npm run verify`，分发 ZIP 用 `npm run zip`。
- **原生 Windows 版**　`npm run native:publish` 生成 `windows/publish/FlowWord.exe`，`npm run native:test` 跑原生版端到端检查（含应用内更新，单跑用 `npm run native:test:update`），`npm run native:release` 生成上传到 GitHub Releases 的更新安装包（步骤见 [windows/README.md](windows/README.md)「发布更新」）；用 Visual Studio 打开 `windows/FlowWord.Native.sln`（x64）调试
- **桌面**　运行 `npm run desktop:build` 后用 `npm run desktop:start` 启动预览。自动化回归用 `npm run desktop:test`，生成便携包用 `npm run desktop:package`。
- **专项**　字幕用 `npm run test:captions` 和 `npm run test:dom-replay`，划词策略用 `npm run test:selection-policy`，词典、OCR、PDF 分别用 `npm run test:dictionary`、`npm run test:ocr`、`npm run test:pdf`。脚本入口以 [package.json](package.json) 为准。

## 已有验证与待验收

2026-11-26 全面优化第一期后，类型检查、461 项单测、18 项桥接测试、26 组扩展浏览器回归和桌面 24 项专项全部通过，单文件便携包此前通过启动、离线词典和本地 OCR 3 项检查。模型响应来自受控测试服务。证据和覆盖范围见 [测试报告](TEST_REPORT.md)，检查结论与待审核事项见 [功能检查报告](docs/REVIEW_2026-11-26.md)。

- 桌面仍待实机核对真实系统按键、多显示器与实际朗读输出，并补测桌面悬浮查词、字幕跟随与邻句、划词固定和缩放组合。逐项状态见 [桌面迁移记录](docs/design/desktop-migration-status.md)。
- 真实站点字幕、浏览器原生授权手势、付费模型质量及延迟、真实 Codex CLI 调用需要按相应场景单独验收。常规回归使用隔离资料、自建夹具和模拟服务。

后续交接时，把功能变更写入 [CHANGELOG.md](CHANGELOG.md)，把实际执行的验证和覆盖范围写入 [TEST_REPORT.md](TEST_REPORT.md)，有桌面功能变化时同步更新迁移记录。安装与备份细节见 [INSTALL.md](INSTALL.md)，开发命令及生成目录说明见 [开发文档](docs/DEVELOPMENT.md)。
