# 学习语言范围：后端交接方案（给接手的 agent）

> 2026-12-01。总方案见 [learning-languages.md](learning-languages.md)。用户的分工：**前端由本会话直接完成，后端按本文件交给其他 agent 做。**
>
> 原生界面（设置 → 语言、单词本语言筛选与分组）已经按第 1 节的接口写好。后端没接上时，界面把所有词条当英语处理；你在 `FLOWWORD_BOOK_SUMMARY` 里返回 `languages` 后，界面自动切到真实数据。
>
> 你只需要实现第 2 节。**不要改第 6 节列出的前端文件**；接口要改的话，先改本文件第 1 节，再同步 `LearningLanguages.cs`，并在 DEVLOG 写明。
>
> 2026-12-01 交付记录。语言配置、翻译与词本接口已接通。原生 `Speech.Speak` 已接受语言代码，单词本和卡片何时传入该代码仍由前端接线。本机仅列出系统中文 OCR 与语音，非英语系统包验收待具备相应语言包后进行。

## 目录
1. [接口约定（前后端唯一依据）](#1-接口约定前后端唯一依据)
2. [后端要做的事](#2-后端要做的事)
3. [语言识别规则](#3-语言识别规则)
4. [提示词改法](#4-提示词改法)
5. [验收](#5-验收)
6. [不要动的前端文件](#6-不要动的前端文件)

---

## 1. 接口约定（前后端唯一依据）

### 1.1 语言代码

固定 7 个，顺序就是界面排序（同一语系相邻）：

| 代码 | 中文名 | 本名 | 分组 | 文字 | MyMemory | Windows OCR / 语音 |
| --- | --- | --- | --- | --- | --- | --- |
| `en` | 英语 | English | 英语 | 拉丁 | `en` | `en-*` |
| `fr` | 法语 | Français | 欧洲语言 | 拉丁 | `fr` | `fr-*` |
| `de` | 德语 | Deutsch | 欧洲语言 | 拉丁 | `de` | `de-*` |
| `es` | 西班牙语 | Español | 欧洲语言 | 拉丁 | `es` | `es-*` |
| `ru` | 俄语 | Русский | 欧洲语言 | 西里尔 | `ru` | `ru-*` |
| `ja` | 日语 | 日本語 | 东亚语言 | 假名 + 汉字 | `ja` | `ja-*` |
| `ko` | 韩语 | 한국어 | 东亚语言 | 谚文 | `ko` | `ko-*` |

前端定义在 `windows/FlowWord/Core/LearningLanguages.cs`。请在 TypeScript 里建同样的表 `src/core/languages.ts`（代码、顺序、中文名、英文名、文字类别），两端以此为准。

### 1.2 设置 `flowword.language.v1`

存在 `settings.json`（`SettingsStore`），引擎用 `storage:get` 读。原生界面改动后会广播 `{ storage: { "flowword.language.v1": {...} } }`。

```jsonc
{
  "enabled": ["en", "fr", "ja"], // 语言范围：只含 1.1 的代码，按 1.1 顺序，至少 1 个
  "primary": "en",               // 主学语言：一定在 enabled 里
  "detect": "auto",              // auto = 在范围内自动识别；primary = 一律按主学语言
  "target": "zh-CN"              // 译文语言：zh-CN 简体中文 | zh-TW 繁體中文
}
```

- 键不存在或损坏时按默认值 `{ enabled: ["en"], primary: "en", detect: "auto", target: "zh-CN" }`，**行为必须和现在完全一样**
- 引擎读到的值也要规整一遍（未知代码丢掉、primary 不在范围内就取第一个），前端写入时已经规整过
- 把这个键加进 `SettingsStore.ContentReadKeys`，学习浏览器里的网页划词也要按范围判断

### 1.3 单词本词条加 `language`

```ts
interface WordbookEntry { /* 现有字段 */ language?: LanguageCode }   // 缺省视为 'en'
```

- `validateEntry`（`src/storage/data-validation.ts`）保留合法的 `language`，不合法或缺失一律写成 `'en'`
- **词条 id**：英语保持现在的 `${kind}:${canonical}`，不改旧 id；其他语言用 `${kind}:${language}:${canonical}`，避免德语 die 和英语 die 撞成一条
- 前端读词条时用 `entry.language ?? 'en'`

### 1.4 消息

| 消息 | 变化 |
| --- | --- |
| `FLOWWORD_BOOK_QUERY` | `query.language?: string`：空串或不传 = 全部；合法代码 = 只看这门（没有 language 字段的旧词条算 `en`）。`query.groupByLanguage?: boolean`：为 true 时先按 1.1 的语言顺序排，再按 `sort` 排，**分页在排序之后**，这样每页里同一语言连在一起 |
| `FLOWWORD_BOOK_SUMMARY` | 新增 `languages: { code: string; count: number }[]`，只列条数 > 0 的语言，按 1.1 顺序。**前端以这个数组是否存在判断后端已支持语言**，所以一定要返回（单词本为空时返回 `[]`） |
| `FLOWWORD_BOOK_BATCH` | `patch.language?: string`：改语言。id 按 1.3 重算；新 id 已存在时用 `mergeEntries` 合并，并把 occurrences 的 `entryId` 一起迁过去，复习进度保留 |
| `FLOWWORD_BOOK_SAVE` | 调用方没传 `language` 时，引擎按第 3 节用 `text` 和 `contexts[0].sentence` 识别后补上。这样原生各张卡片的「加入」不用改 |
| `FLOWWORD_BOOK_EXPORT` / `IMPORT` | 备份带上 `language`；旧备份没有就按 `en` 导入 |

示例：
```jsonc
// 请求
{ "type": "FLOWWORD_BOOK_QUERY", "query": { "search": "", "kind": "", "status": "", "tag": "", "sort": "recent", "offset": 0, "limit": 40, "language": "", "groupByLanguage": true } }
// FLOWWORD_BOOK_SUMMARY 回复里新增
{ "languages": [ { "code": "en", "count": 128 }, { "code": "fr", "count": 9 }, { "code": "ja", "count": 31 } ] }
// 改语言
{ "type": "FLOWWORD_BOOK_BATCH", "ids": ["word:die"], "patch": { "language": "de" } }
```

### 1.5 翻译类回复带上识别出的语言

所有翻译、查词回复（`FLOWWORD_TRANSLATE`、划词 / 框选 / 剪贴板翻译、`FLOWWORD_LOOKUP` 等）在现有字段之外加 `language: LanguageCode`（这次按哪门语言处理的）。云端模型可以在 JSON 里顺带返回它判断的语言，和第 3 节的结果不一致时以模型为准（仍须在范围内）。前端以后会把它显示在卡片上，并随「加入」一起存。

## 2. 后端要做的事

### 2.1 共用 TypeScript（扩展和桌面引擎都用）

| 文件 | 要做的 |
| --- | --- |
| `src/core/languages.ts`（新） | 1.1 的表；`sanitizeLanguageSettings()`；`detectLanguage(text, settings)`（第 3 节） |
| `src/storage/settings.ts` | 读写 `flowword.language.v1`，默认值见 1.2 |
| `src/core/types.ts` | `WordbookEntry.language`、`EntryQuery.language / groupByLanguage`、`EntryPatch.language` |
| `src/storage/data-validation.ts` | `validateEntry` 处理 `language` 和 1.3 的 id；`validatePatch` 接受 `language` |
| `src/storage/archive.ts` | IndexedDB 升到 4：给旧词条补 `language: 'en'`，加索引 `['language', 'id']`；`queryEntries` 按语言筛选与分组排序；`bookSummary` 返回 `languages`；`batchEntries` 改语言时重算 id、合并、迁 occurrences；导入导出带语言 |
| `src/services/wordbook-messages.ts` | 透传新字段；`FLOWWORD_BOOK_SAVE` 缺语言时补上 |
| `src/services/cloud.ts` | 翻译、重点表达、分块翻译的提示词按源语言和译文语言生成（第 4 节） |
| `src/services/translation.ts` | MyMemory 的 `langpair` 改成 `${源}|${zh-CN 或 zh-TW}`；源语言含汉字（日语）时，「只返回原文」的判断改成全文相同才算 |
| `src/services/lookup.ts` | 不再只收英文：范围内语言都可查；非英语不走离线词典，只走模型；校验规则按语言放宽（日语允许假名和汉字） |
| `src/services/sentence-analysis.ts` | 同上，按语言放宽校验、改提示词 |
| `src/services/learning-background.ts` | 缓存键里的 `'zh-CN'` 换成「源语言 + 译文语言」，切换后不能读到旧语言的缓存 |
| `src/services/codex-cli.ts`、`scripts/codex-bridge.mjs` | CLI 任务的提示词同 `cloud.ts` |
| `src/services/study-tags.ts`、`src/core/vocabulary.ts` | 考点推荐和英语候选词只对 `en` 生效，其他语言直接跳过 |

### 2.2 原生 C#（桌面版的系统能力，不是界面）

| 文件 | 要做的 |
| --- | --- |
| `Core/SettingsStore.cs` | `ContentReadKeys` 加 `flowword.language.v1` |
| `Core/Uia.cs` | `SelectionEnglish` 改成「选区里是不是范围内的语言」（第 3 节规则的 C# 版），返回文字和语言；原来的英语规则保留为 `en` 的分支 |
| `UI/GlobalText.cs` 的取词逻辑 | 全局划词工具条、剪贴板翻译、自动翻译复制的文字都换成上面的判断；范围外的文字和现在的中文一样不弹 |
| `Core/OcrService.cs` | 框选翻译按范围选识别引擎：装了对应识别包的范围内语言逐个试，按得分取最好的；没有任何可用引擎时报「没有装 {语言} 的文字识别包」；Tesseract 复核只用于英语 |
| `UI/LearningViews.cs` 的 `Speech` 类 | 加 `Speak(string text, bool british = false, string? language = null)`：非英语按语言挑系统语音（`ja-JP` 等），没有就提示「没有安装 {语言} 语音，可在 Windows 设置里添加」；英语行为不变 |

`Speech` 改好后，前端会在单词本、卡片等处把词条语言传进去（这一步由前端会话做，你在 DEVLOG 说一声即可）。

### 2.3 本期不做（第二期）

悬浮查词的非英语支持（`Uia.WordAt`、`hover-word.ts` 都按拉丁单词取词，日韩需要分词）、视频字幕的其他语言（`SubtitleLocator.cs` 的英语过滤、`SubtitleFiles.cs` 的英文字幕优先、`src/adapters/*` 的英文轨道）、Windows 实时辅助字幕、复习按语言筛选、扩展端的语言设置和单词本筛选界面。这些地方保持现在只认英语即可。

### 2.4 测试

- 单测：`detectLanguage`（第 3 节的每条规则至少一例）、`validateEntry` 的语言与 id、`queryEntries` 的筛选与分组分页、`bookSummary.languages`、改语言的重算 id 与合并、旧备份导入、提示词里出现正确的源语言和译文语言、MyMemory `langpair`、缓存键随语言变化
- 现有单测和 `npm run typecheck` 全过；默认设置下的回归结果和改动前一致

## 3. 语言识别规则

输入：一段文字、`flowword.language.v1`。输出：一个范围内的语言代码，或 `null`（不处理，不弹工具条）。

1. 先按文字类别判断：
   - 含平假名或片假名 → `ja`
   - 含谚文 → `ko`
   - 西里尔字母占字母多数 → `ru`
   - 只有汉字、没有假名 → `null`（当作中文，是用户的母语）
   - 拉丁字母占字母多数 → 进第 2 步
2. 拉丁字母时，在范围内的拉丁语言（en fr de es）里打分：
   - 特有字符：法 `é è ê ë à â ç œ ù û ï î ô`；德 `ä ö ü ß`；西 `ñ á í ó ú ¿ ¡`
   - 常用词：英 the and is are of to that you；法 le la les des est une et que pour pas；德 der die das und ist nicht ein ich；西 el los las que y es una por para no
   - 得分最高的胜出；只有一个词、平分或都是 0 分时，主学语言是拉丁语言就取主学语言，否则取范围内第一个拉丁语言
   - 范围内没有拉丁语言 → `null`
3. 第 1 步得到的语言不在范围内 → `null`
4. `detect = "primary"` 时跳过打分：文字类别和主学语言相符就直接返回主学语言，不相符返回 `null`
5. 默认设置（只有英语）时，结果必须和现在的英语判断一致（`Uia.SelectionEnglish` 与网页划词规则）

## 4. 提示词改法

- 把 `English` 换成源语言英文名（French、German、Spanish、Russian、Japanese、Korean），把 `Chinese` / `中文` 换成 `Simplified Chinese` / `Traditional Chinese`
- JSON 示例值里的「中文」换成「{译文语言}」，回复校验仍要求含汉字
- 重点表达：`"exact substring of current sentence"` 的要求不变；日语、韩语没有空格，校验子串时不能按空格切词
- 句子结构：日语讲助词和语序，韩语讲助词和词尾，欧洲语言讲性数格和动词变位，用一句话写进提示词
- 现有的英语专用规则（vapor chamber、Air/Pro 等）只在 `en` 时加
- 默认设置下提示词和现在逐字一致，避免英语质量回退

## 5. 验收

### 5.1 后端单独验收

第 2.4 节的单测全过；`npm run typecheck`、`npm test` 全过；`npm run native:build` 成功。

### 5.2 和前端联调（原生版）

1. 新装或默认设置：单词本没有语言筛选条，翻译、划词、框选、复习与改动前一样
2. 「设置 → 语言」勾上法语、日语，主学语言选日语 → 单词本默认选中「日语」；点「全部语言」后按 英语 → 法语 → 日语 分组，各组有标题和条数
3. 记事本里选中一句法语 → 出现工具条 → 翻译成简体中文 → 「加入」后出现在「法语」下
4. 装了日语识别包时框选一段日语 → 识别并翻译 → 「加入」后出现在「日语」下
5. 选中中文不弹工具条；没勾俄语时选中俄语不弹
6. 详情里把一个词改成德语 → 移到「德语」下，来源语境和复习进度还在；再收藏同一个德语词不出现两条
7. 译文语言改成繁體中文 → 新的翻译是繁体
8. 导出备份再导入，语言不丢；导入改动前导出的旧备份，全部算英语
9. 有日语语音包时，单词本里朗读日语词用日语语音

## 6. 不要动的前端文件

- `windows/FlowWord/Core/LearningLanguages.cs`（可以读，不要改表和设置格式）
- `windows/FlowWord/UI/Pages/LanguageSettings.cs`
- `windows/FlowWord/UI/Pages/WordbookPage.cs`
- `windows/FlowWord/UI/Pages/SettingsPage.cs` 的「语言」分类
