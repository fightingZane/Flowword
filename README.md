<div align="center">

<img src="public/icons/128.png" alt="FloWord Logo" width="104" height="104" />

# FloWord

### 停一下，看懂这一句。真正把「看英文」变成「学英语」的 Windows 原生神器。

**原生 WinUI 3 桌面端 × Chrome / Edge 扩展双端联动**  
看视频一键暂停看懂整句 · 全系统 0.1 秒框选对照翻译 · 任意程序划词与悬停秒查 · 自动归档考点 + FSRS 科学复习

<br />

[![Download Latest](https://img.shields.io/badge/立即下载-FloWord%20v0.11.0-0F6CBD?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/fightingZane/Flowword/releases)
&nbsp;
[![WinUI 3](https://img.shields.io/badge/WinUI%203%20%2B%20.NET%2010-原生体验-0078D4?style=for-the-badge)](windows/README.md)
&nbsp;
[![Chrome / Edge](https://img.shields.io/badge/Chrome%20%2F%20Edge-MV3%20联动-2563EB?style=for-the-badge)](INSTALL.md)
&nbsp;
[![Offline Ready](https://img.shields.io/badge/离线可用-100%25%20本地优先-10B981?style=for-the-badge)](#为什么放心把英语学习交给-floword)

<br />

[痛点与理念](#你是不是也受够了这些痛点) · [演示视频](#演示视频) · [六大王牌亮点](#六大王牌亮点) · [实机预览](#实机界面预览) · [三步上手](#三步极速上手) · [快捷键](#快捷键速查)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/desktop-home-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/desktop-home-light.png" />
  <img src="docs/assets/desktop-home-dark.png" alt="FloWord 0.11.0 Windows 原生 WinUI 3 主界面" width="94%" />
</picture>

<sub>原生 WinUI 3 云母材质与深浅双主题（上图自动跟随你的 GitHub 深色 / 浅色外观切换）</sub>

</div>

---

## 你是不是也受够了这些痛点？

- **看 YouTube、外语网课、英文电影时**：遇到一句没听懂，要么暂停切词典打断沉浸感，要么开了双语字幕一路刷完——**眼睛看懂了，大脑什么都没留下**。
- **读英文文档、论文 PDF、代码注释或聊天截图时**：翻译软件只管浏览器不管桌面，截屏翻译慢半拍还把大段排版和代码糊成一团。
- **查过无数次词，转头还是忘**：生词本里只有干巴巴的释义，根本想不起当初在哪见过这句话；想用 Anki 复习，手动制卡又嫌麻烦。
- **不想被订阅制和套壳软件绑架**：为了划词、截屏、查词、背单词装四五个工具，有的按月收费，有的动辄吃掉几百兆内存还把截图传到云端。

**FloWord 就是为了终结这种割裂而生的。**  
一个轻量优雅的 **Windows 原生应用 + 浏览器扩展**，把 **「视频精听 → 全屏取词 → 语境收藏 → 科学复习」** 全部打通成一条丝滑闭环——**不打断你的任何节奏，在原处停一下，真正看懂并记住这一句。**

---

## 演示视频

> **演示视频即将上线** — 将在此处完整演示悬浮球一键暂停译句、0.1 秒屏幕框选段落对照、全局悬停查词与 FSRS 间隔复习流程。
<!--
补充视频时，直接在 GitHub 网页编辑器拖入 MP4 替换上方提示即可自动渲染播放器：
https://github.com/user-attachments/assets/你的视频ID
-->

---

## 六大王牌亮点

### 1. 一颗悬浮球，既是视频播放键，也是你的私人英语外教
常驻屏幕边缘、点击绝不抢焦点，全屏看视频也能随时点：
- **播放中点一下**：立刻暂停视频，精准抓取**完整的一整句**（告别截断半句），原句直接附带**行间中文旁注**，自动提炼专业术语、地道搭配和短语动词，还能一键拆解长难句主干。
- **暂停时点一下**：直接充当播放键恢复观看；前台没有视频时，点一下自动进入屏幕框选翻译，一颗球搞定高频操作。
- **精听训练一气呵成**：支持从句首到句尾**精准重读本句**、**0.5×–1.25× 循环精听**、上下邻句按需展开中文、播放字幕实时跟随。

### 2. 独创「四档字幕引擎」，能读真字幕绝不靠猜
很多视频学习工具只能死磕单一网站或全靠截屏 OCR 碰运气，FloWord 按优先级自动切换四档来源：
1. **浏览器扩展直连**：Chrome / Edge 装好自动通过 Native Messaging 握手，YouTube 与 HTML5 原生英文字幕一字不差。
2. **本地播放器真字幕直读**：自动匹配同目录 `.srt / .vtt / .ass / .ssa`（双语字幕自动去中文、去样式标签）及 **MKV / MP4 内嵌文字轨道**，支持 **mpv、PotPlayer、VLC、MPC-HC/BE**，精准同步进度、支持句级重读与整体偏移记忆。
3. **无字幕听写模式**：遇到没字幕的英文直播录屏、播客或网课？一键开启 **Windows 实时辅助字幕**，边听边停边学。
4. **画面 OCR 兜底**：上述都不可用时自动定位字幕区识别，支持按程序框选记住字幕位置。

### 3. 全系统 0.1 秒极速框选 OCR，大段长文保版面、代码不乱翻
在 Windows 上任何角落遇到英文——软件界面、报错日志、PDF 扫描图、聊天记录、游戏画面：
- **`Ctrl+Alt+F9` 约 0.1 秒冻结屏幕**：原生 GDI 直接取屏 + 像素放大镜，松手瞬间选区沿弧线飞入亚克力结果卡，可同时钉住多张对比阅读。
- **懂排版的 OCR 切块引擎**：Windows 自带 OCR + 随包 Tesseract 双引擎复核；自动识别**标题、多级缩进列表与代码行**，代码与文件路径**原样保留绝不瞎翻**。
- **长文段落中英对照**：大段文字自动按 2–3 句分组，原文下方紧跟译文，支持 **「对照 / 仅原文 / 仅译文」** 一键切换，还能**一键复制双语对照**或按组收藏。
- **剪贴板翻译 & 静默取字**：`Ctrl+Alt+F10` 秒译剪贴板里的英文或截图；`Ctrl+Alt+F11` 框选后静默提取纯文本到剪贴板。

### 4. 全局划词 + 鼠标悬停秒查：任何软件里，停一下就有答案
- **全系统全局划词**：不只限于浏览器！在文档、编辑器、PDF、聊天软件里拖选或双击英文即出工具条，自动带句内语境翻译并标出重点表达，还支持按程序单独停用。
- **鼠标悬停离线秒查**：内置 **57,806 词条 ECDICT 词典**，鼠标停在单词上（哪怕是图片或视频画面里的字！）直接弹出音标、释义、美音/英音朗读——更惊艳的是，**如果这个词你以前收藏过，它会当场翻出你当时遇到的真实原句**，瞬间唤醒记忆！
- **内置本地 PDF 阅读器 & 学习浏览器**：打开英文论文直接选文精读，PDF 全程留在本地，不上传任何文件。

### 5. 自动考点归类 + FSRS 科学复习 + Anki 无缝导出
看懂只是第一步，FloWord 帮你毫不费力把「偶遇的生词」变成「长期记忆」：
- **真语境多来源归档**：每个收藏自动记住出处（视频精准时间戳 / 网页原文 / 桌面程序与进度），点击**「回到原文」**一秒直达当时的语境。
- **智能考点推荐**：收藏时基于词典考纲与句型规则自动推荐分类——**四级 / 六级 / 考研 / 雅思 / 托福**、**短语动词 / 固定搭配 / 词义辨析 / 听力理解 / 写作表达**、**强调句 / 倒装句 / 虚拟语气 / 从句**，无需手工整理。
- **内置 FSRS 间隔复习**：采用新一代 FSRS 记忆算法（`空格` 揭晓答案，`1 重来 / 2 困难 / 3 良好 / 4 简单`），结合原句语境复习，**纯本地运行、零 API 消耗**。
- **一键导出 Anki & CSV**：原生对接本机 **AnkiConnect**（支持字段映射、去重与语境截图小图），也支持 CSV 与 JSON 完整备份。

### 6. 原生 WinUI 3 颜值天花板 · 模型自由 · 100% 本地优先
- **真·原生桌面体验**：WinUI 3 + .NET 10 打造，Mica 云母主窗口 + 亚克力浮动卡 + 细腻微动效，深浅主题实时切换，绝非笨重 Electron 套壳。
- **离线即刻可用，翻译后端完全由你选**：
  - 零配置直接用：离线词典、本机 OCR、本地 PDF、单词本与 FSRS 复习全部离线就绪。
  - **自带云端 API（BYOK）**：支持 **DeepSeek / OpenAI** 一键预设与任意兼容接口（Chat Completions & Responses 双协议），DeepSeek 官方域自动关闭思考模式极速响应。
  - **免 API Key 接入本机 Codex CLI**：通过本地回环桥接直接复用你已登录的 ChatGPT 订阅。
  - **免费参考机译**：内置 MyMemory，零成本随时尝鲜。
- **应用内静默自动更新**：直接从 GitHub Releases 检查并更新（SHA-256 校验 + 逐文件复核 + 失败自动回滚），桌面端与扩展持续同步进化。

---

## 为什么不用拼凑四五个软件？

| 日常学习场景 | 传统拼凑方案 | **FloWord 一站搞定** |
| :--- | :--- | :--- |
| 看 YouTube / 本地视频学英语 | 装字幕插件 + 手动暂停查词典 | **悬浮球一键暂停取整句** + 行间旁注 + 精准重读与循环精听 |
| 读 PDF / IDE / 任意桌面软件英文 | 截屏工具 + OCR + 网页翻译来回切 | **0.1 秒全局框选** + 保留版面段落对照 + 全局划词与悬停秒查 |
| 查过的词二次遇到 | 查完就忘，当成全新生词重查 | 悬停 / 查词时**自动召回你收藏过的真实原句**，立刻唤起记忆 |
| 整理词本与复习 | 手动建分类、复制例句、手工导 Anki | **自动推荐考点标签** + 原句时间戳归档 + **内置 FSRS** & 一键 Anki |
| 费用与隐私 | 多款会员订阅、数据锁在厂商云端 | **软件本身完全免费、无账号绑定、100% 本地存储、模型自由自带** |

---

## 实机界面预览

> 以下均为 FloWord 0.11.0 本地演示环境实机截图。

### 视频字幕学习：行间旁注、重点表达与四档字幕中控

<p align="center">
  <img src="docs/assets/video-panel-011.png" alt="FloWord 视频字幕学习面板：行间旁注、表达卡与循环精听" width="92%" />
</p>

<p align="center">
  <img src="docs/assets/desktop-video-page.png" alt="FloWord 原生 Windows 视频字幕页：四档字幕来源与听写模式" width="92%" />
</p>

### 屏幕任意英文：原生浮动翻译卡、离线悬停召回原句 & 网页划词

<table>
  <tr>
    <td width="56%" align="center">
      <img src="docs/assets/desktop-selection-card.png" alt="FloWord 原生浮动划词翻译卡" width="100%" /><br />
      <sub><b>原生浮动翻译卡</b>：原句旁注、地道译文、重点表达拆解与句子结构</sub>
    </td>
    <td width="44%" align="center" valign="middle">
      <img src="docs/assets/desktop-hover-popup.png" alt="FloWord 离线悬停查词卡与个人收藏原句" width="92%" /><br />
      <sub><b>全局悬停秒查</b>：57,806 离线词典 + 自动召回个人收藏原句</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/desktop-screen-page.png" alt="FloWord 屏幕取词页：框选、剪贴板、静默识别与全局划词" width="92%" />
</p>

<p align="center">
  <img src="docs/assets/web-selection-011.png" alt="FloWord Chrome / Edge 扩展网页划词翻译" width="92%" />
</p>

### 查词、多来源单词本与 FSRS 间隔复习

<p align="center">
  <img src="docs/assets/desktop-lookup.png" alt="FloWord 查词与翻译：离线词典 + 收藏原句 + AI 双语例句" width="92%" />
</p>

<p align="center">
  <img src="docs/assets/desktop-wordbook.png" alt="FloWord 多来源单词本与 Anki / CSV 导出" width="92%" />
</p>

<p align="center">
  <img src="docs/assets/desktop-review.png" alt="FloWord FSRS 四级间隔复习界面" width="92%" />
</p>

<details>
<summary><b>更多界面：扩展完整单词本 & 分类设置 / 应用内自动更新</b></summary>
<br />
<p align="center">
  <img src="docs/assets/wordbook-ext-011.png" alt="FloWord 扩展端完整单词本" width="90%" />
</p>
<p align="center">
  <img src="docs/assets/desktop-settings-update.png" alt="FloWord 分类设置中心与 GitHub Releases 应用内自动更新" width="90%" />
</p>
</details>

---

## 三步极速上手

### 1. 下载 Windows 原生桌面版（推荐）

前往 **[GitHub Releases](https://github.com/fightingZane/Flowword/releases)** 下载最新 `FloWord-<版本>-win-x64.zip`，解压后直接运行 **`FlowWord.exe`** 即可使用！

> **系统要求**：Windows 10（19041+）/ Windows 11 x64，需已安装 [.NET 10 桌面运行时](https://dotnet.microsoft.com/download/dotnet/10.0) 与 Windows App Runtime 1.8（Windows 11 通常自带）。

### 2. 一键联动 Chrome / Edge 浏览器扩展（可选，强烈推荐）

首次启动桌面版时，点击引导中的 **「安装浏览器扩展」**（或加载构建目录 `.output/chrome-mv3`）：
1. 在 `chrome://extensions` 或 `edge://extensions` 开启 **开发者模式**；
2. 点击 **「加载已解压的扩展程序」** 并粘贴路径，装好即开启；
3. 桌面版与扩展自动握手连接，**无需手动改端口或配开关**。

> 详细安装与升级说明可查阅 [INSTALL.md](INSTALL.md)。

### 3. 按需开启联网翻译

- **不配任何模型**也能立刻离线查词、本机 OCR、读 PDF、整理词本与 FSRS 复习。
- 需要整句翻译、重点表达旁注与句子结构分析时，进入 **「设置 → 翻译服务」** 开启联网，选择你喜欢的方式：
  - **云端模型 API**：一键填入 DeepSeek / OpenAI 预设，或使用任意 OpenAI 兼容接口（Chat Completions / Responses）；
  - **本机 Codex CLI**：免 API Key，直接复用本机已登录的 ChatGPT 订阅；
  - **MyMemory**：免费整句参考翻译。

---

## 快捷键速查

| 使用场景 | 默认快捷键 | 作用 |
| :--- | :--- | :--- |
| **屏幕框选翻译** | `Ctrl + Alt + F9` | 0.1 秒冻结屏幕，拖动框选英文，松手即出对照译文卡 |
| **视频暂停 / 续播** | `Ctrl + Alt + F8` | 播放中暂停并翻译当前整句；已暂停时直接恢复播放 |
| **精准重听本句** | `Ctrl + Alt + F7` | 从句首重播当前这一句 |
| **翻译剪贴板** | `Ctrl + Alt + F10` | 翻译剪贴板里的英文文字或截图 |
| **静默 OCR 复制** | `Ctrl + Alt + F11` | 框选后静默提取英文并复制到剪贴板 |
| **浏览器扩展内** | `Alt + Shift + K` / `J` / `I` | 暂停译句 / 重听本句 / 网页图片框选识别 |
| **FSRS 复习** | `Space` / `1` `2` `3` `4` | 揭晓答案 / 评分（重来、困难、良好、简单） |

> 所有桌面全局快捷键均可在 **「设置 → 快捷键」** 中直接按键录制修改，浏览器快捷键可在 `chrome://extensions/shortcuts` 自定义。

---

## 为什么放心把英语学习交给 FloWord？

- **数据完全归你所有**：没有云端账户、没有强制登录；全部词本、来源语境与复习记录保存在本机，支持一键导出 / 导入 **JSON 完整备份**。
- **隐私零妥协**：联网翻译默认关闭；截图、视频画面、PDF 与听写音频**永不上传**；翻译时仅发送必要短句，不上传来源网址与整页正文；API Key 隔离存储，永不写入导出备份。
- **绝不监听键盘**：全局划词与悬浮查词仅响应鼠标动作，自动跳过密码框、输入区、编辑器与终端，模拟复制前完整备份并即时恢复剪贴板。
- **安全可靠的应用内更新**：只访问 GitHub 官方发布页，安装包经大小与 **SHA-256** 校验及逐文件核验，安装前自动备份、失败自动回滚。

---

<details>
<summary><b>🛠️ 开发者指南：从源码构建、测试与目录说明</b></summary>

<br />

需要 **Node.js 24**；构建原生 Windows 版另需 **.NET 10 SDK** 与 Windows 10/11 x64 环境。

```powershell
# 安装锁定依赖
npm ci

# 构建 Chrome / Edge 扩展（输出到 .output/chrome-mv3）
npm run build
npm run zip

# 构建并发布原生 Windows 版（输出到 windows/publish/FlowWord.exe）
npm run native:publish

# 打包 GitHub Releases 更新资产（输出到 release/native/）
npm run native:release
```

常用验证命令：

```powershell
npm run verify:quick      # 类型检查 + 单元测试 + CLI 桥接测试 + 扩展构建
npm run check:brand       # 品牌文案统一检查
npm run verify            # 完整扩展回归（首次需先运行 npm run browser:install）
npm run native:test       # 原生 Windows 端到端与应用内更新回归
npm run native:test:ui    # 深浅主题 × 宽窄窗口自动化截图矩阵
```

核心目录：
- `windows/` — 原生 WinUI 3（.NET 10）桌面主程序、悬浮球、框选 OCR、四档字幕与更新器（详见 [windows/README.md](windows/README.md)）
- `entrypoints/` & `src/` — Chrome MV3 扩展与两端共享的翻译调度、OCR 版面切块、考点推荐、词本归档与 FSRS 复习引擎
- `vendor/ecdict/` — 随包 57,806 词条离线英汉词典数据
- `docs/` — 详细功能手册（[docs/FEATURES.md](docs/FEATURES.md)）、架构与开发文档（[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)）

</details>

---

## Star History

<div align="center">
  <a href="https://github.com/fightingZane/Flowword/stargazers">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/star-history-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="docs/assets/star-history-light.svg" />
      <img alt="FloWord Star History" src="docs/assets/star-history-light.svg" width="88%" />
    </picture>
  </a>
</div>

---

<div align="center">

**如果你喜欢 FloWord，欢迎点一颗 ⭐ Star 支持项目持续进化！**

[下载最新版 FloWord](https://github.com/fightingZane/Flowword/releases) · [功能手册](docs/FEATURES.md) · [安装与配置](INSTALL.md) · [原生 Windows 版说明](windows/README.md)

</div>
