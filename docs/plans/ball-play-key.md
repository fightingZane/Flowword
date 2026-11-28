# 悬浮球当播放键用：视频已暂停时点一下就继续播放：方案

> 提出：2026-11-28。你的原话：
> - 「如果视频已经暂停，点击悬浮球现在不能让视频继续，我希望是悬浮球直接充当视频播放键（也可以控制视频播放与否）给方案」
>
> 状态：已按第 6 节推荐选项全部实现并通过单测、扩展 `test:sites` 与原生 E2E 回归（2026-11-28），已写入 [开发区](../../FEATURE_LIST.md#开发区)；待常规桌面实机目检。
>
> 注意：本方案会改掉 [capture-tags-tap.md 第 3.3 节第 1 条](capture-tags-tap.md#33-方案推荐有视频就取字幕没视频就框选而且点之前看得到)里「你先手动暂停视频再点，照样取字幕」这条已定规则，以及该节验收里「YouTube（含手动暂停）取整句」「本地播放器暂停时仍然取字幕」两条。「没有视频时点悬浮球」和「平常保持 FW 标志」不受影响。

## 目录
1. [现在为什么点了不继续](#1-现在为什么点了不继续)
2. [改成什么样](#2-改成什么样)
3. [怎么做](#3-怎么做)
4. [涉及文件](#4-涉及文件)
5. [验收](#5-验收)
6. [待你确认](#6-待你确认)

---

## 1. 现在为什么点了不继续

悬浮球左键走 `SubtitleController.Toggle`（`windows/FlowWord/UI/BallWindow.cs:354` → `UI/SubtitleController.cs:193`）。它只认一件事：**字幕卡或网页面板是不是开着**，不看视频本身在不在播放。所以「视频暂停了」有三种情况，点球的结果各不相同：

| 视频是怎么停下的 | 现在点悬浮球 | 问题 |
| --- | --- | --- |
| FloWord 暂停的（你点球翻译，卡片还开着） | 收起卡片并继续播放 | 正常 |
| 你自己先暂停，再点球翻译，网页面板开着（浏览器视频） | 球显示 ▶、提示「继续播放」，点了**只收起面板，视频不动** | 图标和提示说会继续，实际不继续 |
| 你自己暂停（空格、播放器按钮），或点卡片 ✕ /「完成」之后视频停着 | **又翻译一遍这一句**，不会继续 | 球没法当播放键用 |

**原因一（浏览器视频）**：扩展有一条规则，「原本就暂停的视频不会被插件擅自恢复」（`src/core/interaction-controller.ts:77`）。只有插件自己暂停的视频，`resume()` 才会调 `play()`（`:185`）。你先暂停再点球时，插件认为「不是我停的」，收起面板时就不播放。这条规则本意是防止**自动**恢复，但你点球是**明确**要播放，被误伤了。

**原因二（所有视频）**：卡片没开时，点球一律进 `DispatchAsync`（`SubtitleController.cs:223`）去取字幕。代码里虽然记了「视频本来就是停着的」（`alreadyPaused`，`:229`），但只用来「不再暂停一次」，不会改成播放。扩展那边同理：面板没开就 `capture()`（`entrypoints/flowword.content.tsx:510`）。

**原因三（关卡片不自动播放）**：点 ✕ /「完成」收起卡片时，按约定不自动播放（`interaction-controller.ts:160`），视频停在那里。之后再点球，又落到原因二。

**另外**：快捷键 Ctrl+Alt+F8「暂停 / 继续视频」在浏览器里走的是同一个 `toggle-playback` 命令（`SubtitleController.cs:1137`），有同样的毛病：你手动暂停的 YouTube，按 F8 是翻译，不是继续。本地播放器的 F8 走系统媒体会话，是真正的播放 / 暂停，没有这个问题。

---

## 2. 改成什么样

**一句话：点球之前先看视频现在是播还是停。播着就「暂停并翻译这一句」，停着就「继续播放」。**

| 点击时的状态 | 现在 | 改成 |
| --- | --- | --- |
| 视频在播放，没开卡片 | 暂停并翻译这一句 | 不变 |
| 卡片 / 面板开着 | 收起；只有 FloWord 暂停的才继续播放 | 收起**并继续播放**，不管是谁暂停的 |
| 没开卡片，视频停着 | 再翻译一遍 | **直接继续播放**，不弹卡片 |
| 精听跟随、循环重听进行中 | 先停跟随 / 循环 | 不变 |
| 当前窗口没有视频 | 框选 / 弹菜单 / 只提示 | 不变 |
| 读不到播放状态（只能截屏识别的程序） | 暂停并翻译 | 不变：读不到就按原样处理，不替你乱按空格键 |

**「先暂停、再翻译」这种用法换个入口**，不丢功能：
- 右键菜单在视频停着时多一项「翻译这一句（保持暂停）」；
- 设置里加一项「视频已暂停时点悬浮球」：**继续播放（默认）** / 翻译这一句。习惯了旧行为可以切回去。

**点之前看得到**：
- 鼠标停在球上，提示跟着实际状态走：停着时「点一下：继续播放」，播着时「点一下：暂停并翻译这一句字幕」。
- 图标按 11-28 的决定，平常保持 FW 标志；只在 FloWord 打开卡片 / 面板期间显示 ▶（现有行为）。是否要在「你自己暂停」时也显示 ▶，见 [第 6 节](#6-待你确认)。

---

## 3. 怎么做

### 3.1 统一读「播放 / 暂停 / 不知道」三种状态
- 现在的 `PlayerLink.Session.IsPlayingAsync()`（`Core/PlayerLink.cs:68`）只回答「是不是在播」，读不到也回答「否」，没法区分「停着」和「不知道」。
- 新增 `PlaybackAsync()`，返回 `Playing` / `Paused` / `Unknown`：
  - mpv：`pause` 属性为 true 算停着，读不到算不知道；
  - MPC-HC、VLC、PotPlayer：按各自接口的「播放中 / 已暂停」；「已停止」「播完了」算不知道（这时点播放会从头放，容易吓一跳，保持翻译）；
  - 系统媒体会话：只认 `Playing` 和 `Paused`，其余（`Stopped`、`Changing` 等）算不知道。
- `IsPlayingAsync()` 改成调用它，现有调用处不受影响。

### 3.2 浏览器视频：给桌面版一个新命令 `play-pause`
扩展自己的 Alt+Shift+K 和现有 `toggle-playback` 保持不变（不动网页端行为，`scripts/sites-e2e.mjs` 原用例照常过）。新命令只给桌面版用：

1. **面板开着** → 收起面板并播放。`InteractionController.resume()` 加一个 `play` 参数：为 true 时不管 `pausedByUs` 都调 `play()`；视频已切换（句柄失效）就播放当前视频。
2. **面板没开、视频停着** → 直接 `video.play()`，回复 `{ ok: true, paused: false, resumed: true }`，桌面版收到后什么卡都不开。
3. **面板没开、视频在播** → 和现在一样 `capture()`，暂停并取整句。
4. 浏览器不让播放时（极少，标签页从没被点过才会遇到），沿用现有提示「浏览器未允许恢复播放，请点击视频的播放按钮」，桌面版弹气泡转述。

要改的地方：内容脚本命令分支（`entrypoints/flowword.content.tsx:509`）、桥接命令白名单（`src/services/desktop-bridge.ts:242`）、`interaction-controller.ts` 的 `resume`。

**新旧版本兼容**：扩展版本旧、不认识 `play-pause` 时，桌面版退回发 `toggle-playback`（即现在的行为）。扩展会随桌面版自动同步更新，这只是保底。

### 3.3 桌面版点球的分派顺序
`SubtitleController.Toggle`：
1. 扩展接管中 → 发 `play-pause`（面板开着 → 收起并播放）。
2. 卡片开着、精听跟随或循环中 → 和现在一样先停。
3. 卡片开着 → `Resume()`（收起并播放。本地视频本来就是不管谁暂停的都播，不用改）。
4. 卡片没开 → 进 `DispatchAsync`，在原来四档取字幕**之前**加一步：
   - 浏览器且扩展已连接：发 `play-pause`，回复 `resumed: true` 就结束；
   - 其余窗口（本地播放器、没连扩展的浏览器、听写模式）：连上播放器读三态，`Paused` 且设置为「继续播放」→ `PlayAsync()`，结束；
   - `Playing` 或 `Unknown` → 往下走原来的四档，不变。

**一定在点击那一刻现查**，不用悬停提示那份每 2 秒刷新一次的缓存，避免刚按了空格、提示还没更新就做反了。现查加超时（播放器 300 毫秒、扩展 650 毫秒，同现有 `probe`），超时算 `Unknown`，退回原行为。

### 3.4 快捷键 Ctrl+Alt+F8 顺带修好
`TogglePlayback()`（`SubtitleController.cs:1129`）浏览器分支也改发 `play-pause`。这样 F8 在浏览器里：播着 → 暂停并翻译（和现在一样），停着 → 继续播放（现在是翻译）。本地播放器分支不变。

### 3.5 悬浮球界面
- `BallWindow.RefreshAction`（`UI/BallWindow.cs:246`）：现在只记「有没有视频」，改成记点击会做什么：继续播放 / 暂停并翻译 / 没有视频。浏览器需要知道停没停，扩展 `probe` 回复里加一个 `paused` 字段（只读，不暂停视频）。
- 悬停提示 `HoverHintText`（`:229`）按上面三种状态出文字。
- 右键菜单第一项（`:386`）：停着时为「继续播放」，播着时为「暂停并翻译这一句字幕」；停着时下面多一项「翻译这一句（保持暂停）」，直接走原来的取字幕流程。
- 设置「视频已暂停时点悬浮球」放在「没有视频时点悬浮球」旁边（`UI/FeatureOptions.cs:87`），存为 `native.subtitle.pausedAction`：`play`（默认）/ `translate`。

---

## 4. 涉及文件

| 文件 | 改动 |
| --- | --- |
| `windows/FlowWord/Core/PlayerLink.cs` | 新增三态 `PlaybackAsync()`，`IsPlayingAsync()` 改为调用它 |
| `windows/FlowWord/Core/MediaControl.cs` | 系统媒体会话三态 |
| `windows/FlowWord/Core/BrowserBridge.cs` | `play-pause` 命令、旧扩展退回、`probe` 读 `paused` |
| `windows/FlowWord/UI/SubtitleController.cs` | `Toggle` / `DispatchAsync` 先查播放状态；`TogglePlayback` 浏览器分支 |
| `windows/FlowWord/UI/BallWindow.cs` | 悬停提示、右键菜单 |
| `windows/FlowWord/UI/FeatureOptions.cs` | 「视频已暂停时点悬浮球」设置 |
| `windows/FlowWord/UI/Pages/HelpPage.cs`、`VideoPage.cs` | 说明文字 |
| `entrypoints/flowword.content.tsx` | `play-pause` 命令分支 |
| `src/core/interaction-controller.ts` | `resume(play)` |
| `src/services/desktop-bridge.ts` | 命令白名单、`probe` 带 `paused` |
| `scripts/sites-e2e.mjs`、`windows/tests/native-global-hooks.ps1`、`tests/` | 新用例（见下） |
| `FEATURE_LIST.md`、`DEVLOG.md`、`CHANGELOG.md` | 需求、日志、更新说明 |

---

## 5. 验收

**自动化**
- 单元测试：`resume(play: true)` 在 `pausedByUs` 为 false 时也会播放；句柄失效时播放当前视频。
- `sites-e2e`：`play-pause` 三种情况——在播 → 面板 READY 且暂停；手动暂停后打开面板 → `play-pause` → IDLE 且在播；手动暂停、面板没开 → `play-pause` → 在播、没有面板。原 `toggle-playback` 用例全部照常通过。
- 桌面钩子测试：`bridge-command` 发 `play-pause` 往返；旧扩展回「未知命令」时退回 `toggle-playback`。

**实机目检**
- YouTube / B 站：按空格暂停 → 点球 → 继续播放，不弹面板。
- 先手动暂停 → 右键「翻译这一句（保持暂停）」→ 出面板 → 点球 → 收起并播放。
- 点球翻译 → 点面板 ✕ → 视频停着 → 再点球 → 继续播放。
- PotPlayer、mpv（各一个）：暂停 → 点球 → 继续播放；播放中点球 → 暂停并出卡片 → 再点 → 继续。
- 设置切到「翻译这一句」→ 暂停时点球恢复成旧行为。
- 悬停提示在按空格后 2 秒内变成「继续播放」。
- 没有视频的窗口：仍是框选，球仍是 FW 标志。
- F8：浏览器里暂停 → 按 F8 → 继续播放。

---

## 6. 待你确认

1. **视频停着时点球，默认做什么**
   - **推荐：继续播放**（就是你这次要的，旧行为放进右键菜单和设置）；
   - 备选：保持翻译，只修「图标显示 ▶ 却不继续」那个错。
2. **你自己暂停时，球要不要显示 ▶**
   - **推荐：不显示，平常保持 FW**，只靠悬停提示预告（和 11-28「平常保持 FW」的决定一致）；
   - 备选：视频停着时显示 ▶、播着时显示 FW，一眼看出点了会播放，但图标会跟着你按空格来回变。
3. **F8 是否一起改**：推荐一起改，否则球和 F8 在浏览器里表现不一致。
