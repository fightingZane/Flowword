# 浏览器扩展免手动连接：方案、进度与交接

> 提出：2026-11-27。你的原话：「检查最新的工程，完成进度，说是需要手动连接浏览器拓展，修改，要直接可以使用，然后看看当前的app还有什么可以优化」
>
> 状态：日常 Chrome 的 FloWord 已备份、原位更新并按原 ID 重载。桌面版已启动并自动登记，扩展总设置显示「已连接桌面版」。真实视频和完整原生输入回归见第 4 节。改动尚未提交。
>
> 上游方案：[悬浮球整句识别方案](desktop-subtitle-source.md)（阶段一「浏览器视频交给扩展」）。需求条目在 [开发区](../../FEATURE_LIST.md#开发区)。

## 目录
1. [改之前的问题](#1-改之前的问题)
2. [已做的改动](#2-已做的改动)
3. [已验证与未验证](#3-已验证与未验证)
4. [剩下要做的](#4-剩下要做的)
5. [注意事项](#5-注意事项)
6. [其他可优化的地方（待确认）](#6-其他可优化的地方待确认)

---

## 1. 改之前的问题

要让悬浮球把浏览器视频交给扩展，原来需要手动开三处，另外还有一个数据风险：

| 问题 | 原来的做法 |
| --- | --- |
| 桌面版要手动开 | 设置里「连接浏览器扩展」默认关闭，打开后才写当前用户注册表的原生消息登记 |
| 扩展也要手动开 | 扩展「总设置 → 连接桌面版」默认关闭，打开时还会弹出 `nativeMessaging` 权限申请框 |
| 扩展 ID 会变 | 上一轮在扩展清单里加了固定 `key`，ID 会变成 `gccf…`。你的 Chrome 是从 `%LOCALAPPDATA%\FlowWord\ChromeExtension` 以解压方式加载的，原来的 ID 按文件夹路径算出，是 `jnpbhdjdjdggfgndjamccclckfeimbmj`。重新加载后 ID 一变，单词本等存在扩展自己存储里的数据就会看不到 |
| 中转程序很快退出 | 桌面版没开时，中转程序等 2.5 秒就退出；扩展每 15 秒重启一次中转程序，桌面版后开也要等扩展重试 |

---

## 2. 已做的改动

### 2.1 扩展

| 文件 | 改动 |
| --- | --- |
| `wxt.config.ts` | 删掉固定 `key`，扩展 ID 继续按加载路径算，原有数据不受影响；`nativeMessaging` 从可选权限改为必选权限。解压安装重新加载时浏览器直接授予，不弹框。可选权限只剩 `tabs` |
| `src/services/desktop-bridge.ts` | 默认开启：存储里不是 `false` 就算开。新增 `desktopReady`，收到中转程序的 `desktop-state` 消息才算真正连上桌面版。状态分两层：`connected` 表示连上了桌面版，`hostReady` 表示只连上了中转程序。中文提示，例如「没找到 FloWord 桌面版：安装并打开一次桌面版后会自动连接」。重试间隔上限改为 30 秒；后台被浏览器回收后，下一次页面面板事件会顺手重连 |
| `entrypoints/settings/main.tsx` | 去掉权限申请；开关默认打开，只用来关闭；状态每 3 秒刷新一次，并更新了文案 |
| `scripts/package.mjs` | 权限校验加上 `nativeMessaging`；更新旧版目录的列表补上 `0.10.1` |

### 2.2 桌面版（`windows/FlowWord/`）

**`Core/BrowserBridge.cs`**
- **默认开启**：`Enabled` 默认为 true，只有用户在设置里关掉才是 false。去掉了固定的 `DefaultExtensionId`。
- **自动查找扩展**：`DiscoverExtensionIds` 读 `%LOCALAPPDATA%` 下 Edge、Chrome、Brave、Chromium、Vivaldi 各个用户资料里的 `Secure Preferences` 和 `Preferences`，取出 `extensions.settings` 里的扩展。
  - 只认两个条件都满足的扩展：目录里有 `content-scripts/flowword.js`，且清单名以 FloWord 或 FlowWord 开头。
  - 解压安装和商店安装都能找到，前者路径是绝对路径，后者是相对路径。
- **自动登记**：
  - `RefreshRegistration` 在启动时执行；`WatchExtensionsAsync` 在没有浏览器连上时每分钟再找一次。
  - 找到的 ID 和程序路径都没变时，不重写登记。
  - 登记清单只放找到的 ID，加上设置里手填的 ID。
- **登记位置**：Edge 和 Chrome 总是写；Brave 和 Chromium 只在本机装了时写。
- **中转程序 `RunHost` 重写**：
  - 浏览器连着就一直运行。
  - 桌面版没开时，每 1.5 秒试连一次命名管道，期间浏览器发来的消息先排队。
  - 连上后补发最近一次的 `hello` 和排队的消息；桌面版退出后回到等待。
  - 浏览器断开（标准输入结束）时才退出。
  - 每次连接状态变化，都用 `{type:'desktop-state', connected}` 告诉扩展。

**其他文件**

| 文件 | 改动 |
| --- | --- |
| `UI/Pages/SettingsPage.cs` | 状态文案改为「已连接 Chrome 里的 FloWord 扩展」「已找到扩展并自动登记…」等；手填扩展 ID 收进「手动指定扩展 ID（高级）」折叠区；开关和保存按钮都改为调用 `RefreshRegistration` |
| `Core/TestHooks.cs` | 新增 `bridge-discover-test`，传入一个假的浏览器资料根目录，返回找到的 ID |
| `windows/tests/native-global-hooks.ps1` | 清单检查改为只含找到的 ID；新增两项检查：一是自动查找扩展，用假资料测解压安装、商店安装和同样带内容脚本的其他扩展；二是中转程序在桌面版运行时报告已连接，没运行时留着等并报告未连接 |

---

## 3. 已验证与未验证

### 3.1 已通过
- `dotnet build`：0 错误。`tsc --noEmit` 通过；单元测试 57 个文件、470 项全部通过。
- 扩展端到端测试：`npm run test:settings` 和 `npm run test:e2e` 通过。
- 桥接检查在隔离实例里单独跑，3 项全过：自动查找扩展；中转程序的等待与状态报告；`toggle-playback` 命令往返并带回整句。
- **先开中转程序、后开桌面版**，并让桌面版重启两轮：
  - 两轮都能自动接上；
  - `hello` 会补发，桌面版能认出扩展 ID；
  - 命令往返正常；
  - 桌面版退出后，中转程序仍然在等，状态序列为 false、true、false、true、false。
- **只读查找你本机的浏览器资料**：
  - Chrome 找到 1 个，即 `jnpbhdjdjdggfgndjamccclckfeimbmj`，加载自 `%LOCALAPPDATA%\FlowWord\ChromeExtension`；
  - Edge 里没有装 FloWord。
- **已构建和发布的内容**：
  - `windows/publish/FlowWord.exe` 已按 Release 发布，包含本轮改动；
  - `npm run build` 已生成 `.output/chrome-mv3`，含 `nativeMessaging`，没有 `key`。

### 3.2 未通过或未跑
- **`npm run native:test` 的全局检查**：在第 174 行「继续学习回跳 Edge」处失败，报错是 Edge 媒体会话无法跳转。
  - 这项检查排在桥接检查之前，和本轮改动无关。
  - 测试可能匹配到其他 Edge 媒体会话，根因尚待复现。全局检查还会写入剪贴板并控制媒体，复跑需要独占测试桌面。
- **`native-e2e.ps1`**：部署后未重跑。
- **真实视频场景**：日常 Chrome 已确认连接。YouTube 暂停、整句和重读，及本机停启桌面版时的状态切换仍待实测。

### 3.3 本机部署记录
- 原扩展程序目录备份在 `%LOCALAPPDATA%\FlowWord\ChromeExtension.bak-20261127-214731`，630 个文件的 SHA-256 与更新前一致。
- 新构建 630 个文件原位更新并逐文件校验。日常 Chrome 通过 Windows UI 自动化重载，管理页仍显示原扩展 ID `jnpbhdjdjdggfgndjamccclckfeimbmj`。
- Chrome 和 Edge 的 HKCU 原生消息登记均指向 Release 桌面版的清单，允许来源为该扩展 ID。已观察到日常 Chrome 启动中转程序，扩展设置显示「已连接桌面版」。

---

## 4. 剩下要做的

按顺序做：

1. **更新 Chrome 加载的扩展文件夹**（已授权并完成）
   - 先备份：把 `%LOCALAPPDATA%\FlowWord\ChromeExtension` 复制为 `ChromeExtension.bak-YYYYMMDD`。
   - 运行 `npm run build`，再把 `.output/chrome-mv3` 复制进去。只覆盖，不删除旧文件，免得正在运行的旧版找不到分块文件，例如用 `robocopy /E`。
   - 在 `chrome://extensions` 里点 FloWord 的「重新加载」，或者重启 Chrome。重新加载后 ID 应该仍是 `jnpb…`，单词本数据不变。
2. **启动 `windows/publish/FlowWord.exe`**（已完成）
   - 应该自动写入 `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.flowword.desktop` 和 Edge 的同名登记项。
   - 清单文件是数据目录里的 `com.flowword.desktop.json`，`allowed_origins` 里应含 `chrome-extension://jnpbhdjdjdggfgndjamccclckfeimbmj/`。
3. **实机验收**：在常规桌面上做，期间不要动鼠标。
   - 扩展「总设置 → 连接桌面版」已显示「已连接桌面版」。
   - 桌面版设置「字幕来源」显示「已连接 Chrome 里的 FloWord 扩展」。
   - 在 Chrome 里打开一个带英文字幕的 YouTube 视频，点悬浮球：视频暂停，页面面板显示整句；再点一次继续播放；重读本句停在句尾。
   - 关掉桌面版再打开，几秒内自动重连，扩展设置页的状态跟着变化。
4. **复跑原生测试**：在空闲桌面上运行 `npm run native:test` 和 `npm run native:test:input`。
   - 排查第 174 行回跳失败的原因，见第 6 节第 4 条。
   - 第 2 节新增的桥接检查都在 `native-global-hooks.ps1` 里。
5. **更新文档**（本次连接结果已同步）
   - 真实视频和原生测试完成后，补记测试结果并更新开发区状态。
6. **提交**：先征得你授权；按扩展、原生、文档分批提交；不要提交 `promo-video/`。

---

## 5. 注意事项
- **不要再给扩展清单加 `key`**：解压安装的扩展加了 `key` 会换 ID，原来的数据就看不到了。
- **常驻进程**：每个开着的 Chrome 会常驻一个无窗口的 `FlowWord.exe` 中转进程，约 20–30 MB，扩展后台也会因此常驻。这是原生消息连接本身的工作方式。可以优化，见第 6 节第 8 条。
- **隐私**：查找扩展只读本机浏览器资料里的扩展登记，只取 FloWord 的 ID，不读其他内容，也不外传。
- **非 YouTube 网站**：仍要在扩展里按网站授权，隐私设计不变。没授权的网站，桌面版会退回其他字幕来源，并说明原因。
- **首次安装**：浏览器不允许程序静默安装扩展，所以第一次仍要在 `chrome://extensions` 里加载一次；之后的连接全自动。
- **测试隔离**：测试实例设了 `FLOWWORD_NATIVE_TEST=1`，不会写注册表，也不会自动查找扩展；命名管道按 `FLOWWORD_NATIVE_DATA` 区分，不影响你正在用的桌面版。

---

## 6. 其他可优化的地方（待确认）

以下是这一轮看到的优化点，你确认后再写进开发区：

1. **扩展更新省掉手动步骤**：
   - 桌面版自带一份扩展文件，启动时自动同步到 `%LOCALAPPDATA%\FlowWord\ChromeExtension`，重启 Chrome 就生效；
   - 首次安装时，桌面版给一个「安装浏览器扩展」向导，打开扩展文件夹，并说明怎么在 `chrome://extensions` 里加载；
   - 长期看，上架 Edge 和 Chrome 商店，可以一键安装、自动更新。
2. **一键授权网站**：非 YouTube 网站没授权时，字幕卡在退回其他来源的同时给一个「授权这个网站」按钮，直接打开扩展里的网站授权页。
3. **实机验收积压**：6 条全局功能和整句识别都还标着「进行中」，自动化测试通过了，但实机都没验收。建议安排一次空闲桌面的完整验收，约 10 分钟，期间不要动鼠标。
4. **测试会抓到你自己的媒体会话**：`MediaControl.ForProgram` 只按进程名匹配。你自己开着 Edge 或 Chrome 视频时，测试和实际使用都可能选错会话。改为同时按窗口标题或媒体标题匹配；测试里「点外部」之类的检查也改成只认测试窗口。
5. **图标**（上次检查时的情况，本轮没复查）：
   - 16 像素下看不清；
   - 原生版的划词工具条和浮动卡片还在用旧的「F.」；
   - `docs/design` 里三张概念图共约 3.7 MB，还没处理。
6. **名字不统一**：扩展叫 FloWord，桌面版和文档叫 FlowWord。改名的讨论（Comma、Senflo、WordPause）还没定。
7. **未提交改动太多**：从 `1d47901` 之后，有 100 多个文件没提交，建议分批提交，降低丢失和回退的风险。
8. **中转进程占用**：改成一个独立的小中转程序，不加载主程序的依赖，或者用 AOT 发布，减少每个浏览器常驻的内存。
