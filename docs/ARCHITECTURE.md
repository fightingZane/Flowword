# FlowWord 0.3 架构

WXT + React + TypeScript，Chrome MV3。内容脚本runtime编译，manifest唯一静态匹配YouTube，其他站按可选权限动态注册。CSS作为web-accessible资源手动送入Shadow UI，不以CSS可读范围代替网站读取授权。

YouTube适配器继续读取页面字幕/轨道；Generic适配器只识别顶层可见主HTML5视频与单一有效英文轨道。Subtitle Timeline整理真实当前及邻句，统一预译与点击的拼句/上下文缓存键。

InteractionController以操作编号与AbortSignal阻止过期结果；enrich并行请求整句与表达，独立emit合并字段、独立失败。Follow不暂停视频。独立ReplayController按视频时间重听，自己的seek/play有所有权，外部跳转或换源取消，句末暂停产生新的暂停归属。

云服务在background运行，完整HTTPS端点与密钥只在独立设置页配置。Key存在provider IndexedDB，公开消息只返回mode/model/prefetch/configured。请求禁止redirect、不带Cookie/referrer、输入是字幕数据，结果校验中文、JSON和原文表达跨度。MyMemory仅整句并保留限速。缓存绑定服务、模型、任务、原句和邻语境；预译单独开关与会话预算。

旧词本库保持version1，新archive库分别保存video/capture/occurrence，保留同词多来源语境。首次迁移是幂等操作，不删除旧库。跨库事务不能原子提交，失败可重试；v2备份包含词本和归档，v1也可导入。

浮框固定width/height，以flex内滚动支持字体独立。Pointer Capture处理移动/缩放，抬起用最后尺寸ref防同帧旧state。词本主题独立保存，主题变量在documentElement，html/body/root与内容区共用背景，覆盖两侧及底部。

0.3.1仅对DeepSeek官方域请求thinking disabled与任务输出上限，其他服务不附加专属参数。cache store继续v1，整句和表达各自保存校验JSON，键增加语言/提示版本/思考配置。旧预译只整句，新prefetchExpressions默认false，用户独立开启后每新句最多多一次解析调用，同20句预算。

## 0.4 阅读与收藏状态
球位置默认free，可选edge，仍以可视区域归一坐标持久化
面板打开和网页focus从后台读取收藏，保存确认后更新标识，不禁用重复表达的新语境收藏
表达推荐先校验中文义再slice，参考义来源名动态展示；MyMemory明确标参考机译
词本使用视频侧栏和响应式卡片，封面默认本地占位，仅主动加载YouTube图片
云质量缓存v4只归一空白，保留大小写字形标点与重复真实邻句

## 0.5 内嵌入口
模型设置使用web accessible settings.html的扩展来源iframe，Key仍仅扩展DB/ref且不回填input
内容脚本面板只获得公开服务信息，设置iframe不使用postMessage传Key
Popup用FLOWWORD_PANEL_OPEN通知当前已授权视频的内容脚本切换面板，快捷词本只有完整入口创建网页
NeighborLine在当前拼句范围外筛真实邻句，展开才查询，卸载忽略旧结果

## 0.5.1滚动与DOM重听
ScrollArea保留原生内容滚动但隐藏原生轨道，ResizeObserver/MutationObserver同步自绘滑块，指针和键盘映射scrollTop
ReplayController可选boundary实时确认DOM目标字幕进入后转换，不依赖已观测end或跳回后清理的字幕缓存
原生轨道保持cue.end，DOM实时读可见字幕，外部跳转/换源/暂停按旧归属规则取消

## 0.6 当前实现（覆盖上述历史数据/封面描述）
flowword-archive v2统一保存entries/videos/captures/occurrences/undo，旧wordbook v1只读迁移，不再跨库双写。保存、改名、删除和导入在一个事务中提交；v3备份完整校验后写入，旧版本可导入，当前编辑与复习状态优先，旧编辑表单用updatedAt检查冲突。上限为5万词条/5万视频/10万片段/20万语境与64MiB，不静默截断。
后台query接口负责分页和索引语境查询，UI不再每次读取完整档案。完整词本40条、快捷词本20条，复习10张；评分和来源重听无模型请求。YouTube可见封面按ID加载，其他站使用已捕获poster/og:image，失败保留占位。
翻译调度按tab/frame/document及requestId订阅；最后订阅者取消才终止共享请求。缓存异常不抹去已成功响应。预译只对成功新增准备扣会话额度，不能视为提供方计费或token硬上限。
settings iframe必须持有后台签发且绑定tab/frame的限时授权，独立扩展设置页仍允许直接打开；连接测试不保存配置。

## 0.7 网页来源与选区（当前实现）
canonical DB v4 给旧词条补英语代码，并按语言和词条 ID 建索引。英文沿用原有 ID，其他语种在 ID 中带语言代码。改语种与迁移出处在同一事务提交。来源复用内部 videos 存储，captures 按 sourceId 索引，保留旧 videoId 和主键。备份 v5 支持 video、web、desktop 三类来源和词条语言，导入旧备份时缺省语言为英语。桌面来源按程序分组，按识别方式、标题、媒体时间和原句归档
SelectionApp与视频UI是独立ShadowRoot，普通已授权页不要求video存在。选区只在本地采样，点击后才用后台共享调度翻译；保留捕获时URL/title防SPA错归档，URL变化取消所有旧选区请求并关闭固定卡片
Selection使用可见Selection.toString而非Range.toString，不读输入区/编辑器/插件，跨选中间敏感元素也拒绝。UI的ShadowRoot用于样式和事件隔离，不构成对宿主网页脚本的内容保密边界；Key仍只在扩展DB及受限跨来源设置iframe中
网页回看只打开原文/可选文本片段链接，不向播放器发送seek/play；失败不能假造视频时间
