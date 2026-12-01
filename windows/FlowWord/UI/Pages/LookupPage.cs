using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Navigation;

namespace FlowWord.UI.Pages;

// LookupPage 查词与翻译：一个输入框，自动判断是查词还是翻译整句；查词先给离线释义，再补 AI 例句与自己收藏过的原句
internal sealed class LookupPage : AppPage
{
    private readonly TextBox input = new() { PlaceholderText = "输入英文单词、词组或整句，回车", FontSize = 18, AcceptsReturn = false, TextWrapping = TextWrapping.Wrap };
    private readonly RadioButtons mode = new() { MaxColumns = 3 };
    private readonly StackPanel results = Ui.Stack(12);
    private int version;

    public LookupPage()
    {
        NavigationCacheMode = NavigationCacheMode.Enabled;
        Ui.AutomationName(input, "查词或翻译输入");
        mode.Items.Add("自动"); mode.Items.Add("查词"); mode.Items.Add("翻译整句"); mode.SelectedIndex = 0;
        input.KeyDown += (_, args) => { if (args.Key == Windows.System.VirtualKey.Enter) { args.Handled = true; _ = Run(); } };
        var go = Ui.Button("查找", "", () => _ = Run(), accent: true);
        var bar = new Grid { ColumnSpacing = 8 }; bar.ColumnDefinitions.Add(new ColumnDefinition()); bar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        bar.Children.Add(input); Grid.SetColumn(go, 1); bar.Children.Add(go);
        var head = Ui.Stack(12, Ui.Title("查词与翻译"), Ui.Body2("单词和短语会先显示离线词典释义；整句在联网翻译开启后给出译文并标出值得记住的表达。"), bar, mode);
        Content = Ui.PageScroll(Ui.Stack(20, head, results));
    }

    public override void Shown(object? parameter)
    {
        if (parameter is string text && text.Length > 0) { input.Text = text; _ = Run(); }
        else DispatcherQueue.TryEnqueue(() => input.Focus(FocusState.Programmatic));
    }

    private async Task Run()
    {
        var text = Regex.Replace(input.Text, "\\s+", " ").Trim(); if (text.Length == 0) return;
        var current = ++version; results.Children.Clear();
        var sentence = mode.SelectedIndex == 2 || (mode.SelectedIndex == 0 && (text.Split(' ').Length > 4 || Regex.IsMatch(text, "[.!?。！？]$")));
        if (sentence) await Translate(text, current); else await LookupWord(text, current);
        Motion.Enter(results.Children.Cast<UIElement>(), 12, 40, 260);
    }

    private Task LookupWord(string text, int current)
    {
        results.Children.Add(LearningViews.WordDetails(text, (word, meaning, kind) => Save(word, meaning, kind), () => current == version));
        if (AskPresets.IsTerm(text)) results.Children.Add(AskCard.Inline(text));
        return Task.CompletedTask;
    }

    private async Task Translate(string text, int current)
    {
        var sentenceHost = Ui.Stack(0); var translation = Ui.Stack(6, LearningViews.Skeleton(2));
        var expressionsHost = Ui.Stack(8);
        var analysis = LearningViews.Analysis(text, () => current == version);
        var actions = Ui.Row(8, LearningViews.SpeakButton(text), Ui.Button("收藏整句", "\uE734", () => _ = Save(text, (translation.Children.FirstOrDefault() as TextBlock)?.Text ?? "", "sentence")));
        sentenceHost.Children.Add(LearningViews.Sentence(text, [], 20, null, word => { input.Text = word; mode.SelectedIndex = 1; _ = Run(); }));
        results.Children.Add(Ui.Card(Ui.Stack(12, sentenceHost, translation, actions, analysis), 20));
        results.Children.Add(expressionsHost);
        if (!App.Settings.Flag("flowword.onlineTranslation.v1")) { translation.Children.Clear(); translation.Children.Add(Ui.Body2("联网翻译未开启。点原句中的单词可以查离线释义；到设置里开启联网翻译后即可翻译整句。")); return; }
        var provider = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_PROVIDER_PUBLIC" });
        var contextual = provider["mode"]?.ToString() is "cloud" or "codex-cli";
        var translateTask = App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_TRANSLATE", ["sentence"] = text, ["context"] = new JsonArray() });
        var contextTask = contextual ? App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_CONTEXT", ["sentence"] = text, ["context"] = new JsonArray() }) : null;
        var result = await translateTask; if (current != version) return;
        translation.Children.Clear();
        translation.Children.Add(result["ok"]?.GetValue<bool>() == true ? Ui.Text(result["translation"]?.ToString() ?? "", 17) : Ui.Text(result["error"]?.ToString() ?? "翻译失败", 14, null, Ui.Critical));
        if (contextTask is null) { expressionsHost.Children.Add(Ui.Caption("当前服务只提供整句参考译文；配置云端模型后会标出重点表达。")); return; }
        expressionsHost.Children.Add(Ui.Caption("正在找值得记住的表达…"));
        var context = await contextTask; if (current != version) return;
        expressionsHost.Children.Clear();
        var expressions = (context["expressions"] as JsonArray)?.OfType<JsonObject>().Where(item => text.Contains(item["text"]?.ToString() ?? "\u0000", StringComparison.OrdinalIgnoreCase)).ToList() ?? new();
        if (expressions.Count == 0) { expressionsHost.Children.Add(Ui.Caption(context["error"]?.ToString() ?? "这句没有特别需要记的表达。")); return; }
        sentenceHost.Children.Clear();
        sentenceHost.Children.Add(LearningViews.Sentence(text, expressions.Select(item => new Mark(item["text"]?.ToString() ?? "", item["meaning"]?.ToString() ?? "", "new")), 20, null, word => { input.Text = word; mode.SelectedIndex = 1; _ = Run(); }));
        expressionsHost.Children.Add(Ui.Subtitle("值得记住的表达"));
        foreach (var item in expressions) expressionsHost.Children.Add(LearningViews.ExpressionCard(item, "new", false, () => Save(item["text"]?.ToString() ?? "", item["meaning"]?.ToString() ?? "", item["kind"]?.ToString() == "word" ? "word" : "phrase", item["partOfSpeech"]?.ToString() ?? "未分类"),
            () => AskCard.OpenFrom(expressionsHost, item["text"]?.ToString() ?? "", AskCard.SentenceAround(text, item["text"]?.ToString() ?? ""))));
        Motion.Enter(expressionsHost.Children.Cast<UIElement>(), 10, 35, 240);
    }

    // Save 加入单词本，kind 为 word / phrase / sentence；不伪造来源语境
    private static async Task<bool> Save(string text, string meaning, string kind, string part = "未分类")
    {
        var now = DateTimeOffset.Now.ToUnixTimeMilliseconds();
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_BOOK_SAVE", ["entry"] = new JsonObject { ["id"] = "", ["kind"] = kind, ["text"] = text, ["lemma"] = text, ["translation"] = meaning, ["partOfSpeech"] = kind == "sentence" ? "句子" : part, ["tags"] = new JsonArray(), ["examTags"] = new JsonArray(), ["contexts"] = new JsonArray(), ["createdAt"] = now, ["updatedAt"] = now } });
        var ok = result["ok"]?.GetValue<bool>() == true;
        App.Shell?.Notice(ok ? "已加入单词本" : result["error"]?.ToString() ?? "收藏失败", !ok);
        return ok;
    }
}
