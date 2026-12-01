using System.Text;
using System.Text.Json.Nodes;

namespace FlowWord.UI;

internal sealed record AskTurn(string Question, string Answer);
internal sealed record AskRequest(string Term, string Context, string Question, IReadOnlyList<AskTurn> History, string Length, bool Fresh);
internal sealed record AskResult(bool Ok, string Answer, string Summary, bool Cached, bool Streamed, string Model, string Code, string Error, bool Cancelled);
// AskReadiness 发请求前的预检查结果：Ready 为假时 Code 是 offline / unsupported / unconfigured，Label 是卡片底部显示的服务名
internal sealed record AskReadiness(bool Ready, string Code, string Message, string Label, bool Streaming);

// AskClient 是 AI 讲解卡调用后端的唯一入口，接口约定见 docs/plans/ai-explain-backend.md 第 1 节：
// 发 FLOWWORD_EXPLAIN 给学习引擎；引擎经宿主命令 explain:delta 广播 { explainDelta: { requestId, text } }（text 是到目前为止的完整回答），
// 这里按 requestId 收下并交给卡片逐字显示；取消时发 FLOWWORD_EXPLAIN_CANCEL。
// 环境变量 FLOWWORD_EXPLAIN_FAKE=1（或设置 native.explain.fake）时改用本机模拟后端，便于后端完成前调界面与截图
internal static class AskClient
{
    public static string FakeMode => Environment.GetEnvironmentVariable("FLOWWORD_EXPLAIN_FAKE") is { Length: > 0 } value ? value : App.Settings.Get(AskPresets.Key)?["fake"]?.ToString() ?? "";
    public static bool Fake => FakeMode is "1" or "slow" or "error";

    public static async Task<AskReadiness> Check()
    {
        if (Fake) return new(true, "", "", "模拟回答", true);
        if (!App.Settings.Flag("flowword.onlineTranslation.v1")) return new(false, "offline", "联网翻译没有开启。AI 讲解要把词和所在句发给你配置的 AI 服务。", "", false);
        var provider = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_PROVIDER_PUBLIC" }, timeoutSeconds: 10);
        var mode = provider["mode"]?.ToString() ?? "off";
        if (mode is not ("cloud" or "codex-cli"))
            return new(false, "unsupported", mode == "mymemory" ? "AI 讲解需要云端模型或本机 CLI，现在用的是 MyMemory 机译。" : "还没有配置 AI 服务。", "", false);
        if (provider["configured"]?.GetValue<bool>() != true)
            return new(false, "unconfigured", mode == "codex-cli" ? "本机 CLI 还没导入连接文件。" : "云端模型还没填 API Key。", "", false);
        var model = provider["model"]?.ToString() ?? "";
        return new(true, "", "", mode == "codex-cli" ? "本机 CLI" : model.Length > 0 ? model : "云端模型", mode != "codex-cli");
    }

    // Ask 发出一次讲解，onText 在界面线程收到「到目前为止的完整回答」，token 取消时立即返回并通知后端停止
    public static async Task<AskResult> Ask(AskRequest request, Action<string> onText, CancellationToken token)
    {
        if (Fake) return await FakeBackend.Run(request, onText, token);
        var id = "explain-" + Guid.NewGuid().ToString("N")[..16];
        var latest = 0;
        Action<JsonObject> handler = value =>
        {
            if (value["explainDelta"] is not JsonObject delta || delta["requestId"]?.ToString() != id || token.IsCancellationRequested) return;
            var text = delta["text"]?.ToString() ?? "";
            if (text.Length < latest) return;   // 只接受更长的累计文本，乱序到达的旧帧丢掉
            latest = text.Length; onText(text);
        };
        App.Engine.Event += handler;
        try
        {
            var message = new JsonObject
            {
                ["type"] = "FLOWWORD_EXPLAIN", ["requestId"] = id, ["term"] = request.Term, ["context"] = request.Context, ["question"] = request.Question,
                ["history"] = new JsonArray(request.History.Select(turn => (JsonNode)new JsonObject { ["question"] = turn.Question, ["answer"] = turn.Answer }).ToArray()),
                ["length"] = request.Length, ["fresh"] = request.Fresh, ["stream"] = true,
            };
            var reply = App.Engine.Send(message, timeoutSeconds: 120);
            var stopped = Task.Delay(Timeout.Infinite, token);
            if (await Task.WhenAny(reply, stopped) == stopped)
            {
                _ = App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_EXPLAIN_CANCEL", ["requestId"] = id }, timeoutSeconds: 10);
                return Cancelled();
            }
            var result = await reply;
            if (result["ok"]?.GetValue<bool>() == true)
                return new(true, result["answer"]?.ToString() ?? "", result["summary"]?.ToString() ?? "", result["cached"]?.GetValue<bool>() == true, result["streamed"]?.GetValue<bool>() == true, result["model"]?.ToString() ?? "", "", "", false);
            var error = result["error"]?.ToString() ?? "讲解失败，请重试";
            var code = result["code"]?.ToString() ?? "failed";
            if (error.Contains("尚未迁移")) { code = "missing"; error = "AI 讲解的后端还在开发中，接上后这里就能看到回答。"; }
            return new(false, "", "", false, false, "", code, error, result["cancelled"]?.GetValue<bool>() == true);
        }
        finally { App.Engine.Event -= handler; }
    }

    private static AskResult Cancelled() => new(false, "", "", false, false, "", "cancelled", "已停止", true);

    // SummaryOf 取回答第一行「一句话：」后面的内容，收藏时当释义
    public static string SummaryOf(string answer)
    {
        foreach (var line in answer.Replace("\r", "").Split('\n'))
        {
            var text = line.Trim().TrimStart('*', '>', ' ').Replace("**", "");
            if (text.Length == 0) continue;
            foreach (var prefix in new[] { "一句话：", "一句话:" })
                if (text.StartsWith(prefix)) return AskPresets.Clip(text[prefix.Length..], 60);
            return "";
        }
        return "";
    }

    // FakeBackend 本机模拟后端：按问题类型生成一段格式齐全的回答，0.6 秒后开始每 40ms 吐几个字；只用于开发、测试与截图
    private static class FakeBackend
    {
        public static async Task<AskResult> Run(AskRequest request, Action<string> onText, CancellationToken token)
        {
            try
            {
                await Task.Delay(FakeMode == "slow" ? 1800 : 600, token);
                if (FakeMode == "error") return new(false, "", "", false, false, "", "failed", "讲解服务请求失败（HTTP 429），请检查配置或额度（模拟）", false);
                var answer = Compose(request);
                var shown = 0;
                while (shown < answer.Length)
                {
                    shown = Math.Min(answer.Length, shown + Random.Shared.Next(3, 9));
                    onText(answer[..shown]);
                    await Task.Delay(40, token);
                }
                return new(true, answer, SummaryOf(answer), false, true, "模拟回答", "", "", false);
            }
            catch (OperationCanceledException) { return Cancelled(); }
        }

        private static string Compose(AskRequest request)
        {
            var term = request.Term; var q = request.Question;
            var transformer = term.Equals("Transformer", StringComparison.OrdinalIgnoreCase);
            var builder = new StringBuilder();
            if (q.Contains("区别"))
            {
                builder.AppendLine(transformer ? "一句话：Transformer 靠自注意力一次看完整句，RNN 逐词往后读，CNN 只看局部窗口。" : $"一句话：{term} 和相近概念的差别主要在用途和适用范围（模拟回答）。");
                builder.AppendLine();
                builder.AppendLine("| 对比 | " + (transformer ? "Transformer | RNN | CNN |" : $"{term} | 相近概念 A | 相近概念 B |"));
                builder.AppendLine("|---|---|---|---|");
                builder.AppendLine(transformer ? "| 怎么读句子 | 一次看全句 | 逐词顺序读 | 滑动窗口 |" : "| 核心用途 | …… | …… | …… |");
                builder.AppendLine(transformer ? "| 能否并行 | **能** | 不能 | 能 |" : "| 常见场景 | …… | …… | …… |");
                builder.AppendLine(transformer ? "| 长距离依赖 | 强 | 弱，容易遗忘 | 要堆很多层 |" : "| 容易混淆的点 | …… | …… | …… |");
                builder.AppendLine();
                builder.Append(transformer ? "**记法**：RNN 像逐字朗读，Transformer 像一眼扫完整页再划重点。" : "**记法**：抓住各自要解决的问题，就不容易混。");
            }
            else if (q.Contains("怎么用"))
            {
                builder.AppendLine(transformer ? "一句话：在技术语境里多作可数名词，指一种模型架构或基于它的模型。" : $"一句话：{term} 多用在专业语境里，常作名词（模拟回答）。");
                builder.AppendLine();
                builder.AppendLine("**常见搭配**");
                builder.AppendLine(transformer ? "- a **Transformer-based** model：基于 Transformer 的模型" : $"- use **{term}** for …：用 {term} 来……");
                builder.AppendLine(transformer ? "- train / fine-tune a Transformer：训练 / 微调一个 Transformer" : $"- a **{term}**-based approach：基于 {term} 的方法");
                builder.AppendLine(transformer ? "- the Transformer **encoder / decoder**：Transformer 的编码器 / 解码器" : $"- the **{term}** layer：{term} 这一层");
                builder.AppendLine();
                builder.AppendLine("**例句**");
                builder.AppendLine(transformer ? "1. Most modern language models are built on the Transformer.\n   现在大多数语言模型都建立在 Transformer 之上。" : $"1. We switched to {term} last year.\n   我们去年改用了 {term}。");
                builder.Append(transformer ? "2. The team fine-tuned a small Transformer for code review.\n   团队微调了一个小型 Transformer 来做代码审查。" : $"2. {term} makes this much easier.\n   {term} 让这件事简单多了。");
            }
            else if (q.Contains("例子") || q.Contains("类比"))
            {
                builder.AppendLine(transformer ? "一句话：像开会时每个人都能直接听到所有人发言，再决定该重点听谁。" : $"一句话：可以把 {term} 想成生活里的一件熟悉的事（模拟回答）。");
                builder.AppendLine();
                builder.AppendLine(transformer ? "想象你在读一句话：*The animal didn't cross the street because **it** was too tired.*" : $"假设你第一次接触 {term}：");
                builder.AppendLine();
                builder.AppendLine(transformer ? "- 读到 **it** 时，Transformer 会同时看句子里每个词，发现 it 和 animal 最相关" : "- 先看它解决什么问题");
                builder.AppendLine(transformer ? "- 这种「看全句、按相关度分配注意力」就是**自注意力**" : "- 再看它和你已知的东西有什么像");
                builder.Append(transformer ? "- 旧方法（RNN）只能一个词一个词往后传，句子一长前面的信息就淡了" : "- 最后用一句自己的话复述一遍");
            }
            else if (q.Contains("来历") || q.Contains("怎么来") || q.Contains("全称"))
            {
                builder.AppendLine(transformer ? "一句话：来自 2017 年论文 *Attention Is All You Need*，取「把一个序列变换成另一个序列」之意。" : $"一句话：{term} 这个名字的来历如下（模拟回答）。");
                builder.AppendLine();
                builder.AppendLine(transformer ? "- **transform** = 变换，**-er** = 做这件事的东西，合起来是「变换器」" : $"- 拆开看：{term} 的各部分分别是……");
                builder.AppendLine(transformer ? "- 最初用于机器翻译：把英文句子「变换」成德文句子" : "- 最早出现在……领域");
                builder.Append(transformer ? "- 和电学里的 transformer（变压器）同一个词，但领域完全不同，看语境区分" : "- 后来引申为现在的意思");
            }
            else
            {
                builder.AppendLine(transformer ? "一句话：一种靠「自注意力」一次看完整句的神经网络结构，GPT 等大模型都建立在它上面。" : $"一句话：{term} 是这段文字里的一个专有名词（模拟回答，后端接上后由 AI 生成）。");
                builder.AppendLine();
                if (request.Context.Length > 0) builder.AppendLine(transformer ? "- **在这句里**：指模型架构，不是电学里的「变压器」" : $"- **在这句里**：结合原句，{term} 指的是……");
                builder.AppendLine(transformer ? "- **核心想法**：每个词都直接和句中所有词比较相关度，再按相关度汇总信息" : "- **核心意思**：……");
                builder.AppendLine(transformer ? "- **为什么重要**：可以并行计算，训练快，能处理很长的上下文" : "- **为什么重要**：……");
                builder.AppendLine();
                builder.Append(transformer ? "常见组成：`encoder`（读懂输入）和 `decoder`（生成输出），GPT 只用了 decoder 部分。" : "如果还有不清楚的地方，可以接着问。");
            }
            if (request.History.Count > 0 && !q.Contains("是什么") && !q.Contains("区别") && !q.Contains("怎么用") && !q.Contains("例子") && !q.Contains("来历"))
            {
                builder.Clear();
                builder.AppendLine($"一句话：针对你的追问「{AskPresets.Clip(q, 20)}」，简要回答如下（模拟回答）。");
                builder.AppendLine();
                builder.AppendLine($"- 接着上文，{term} 在这里的要点是……");
                builder.Append("- 如果想看对比，点上面的「区别」。");
            }
            return builder.ToString().Replace("\r", "");
        }
    }
}
