using System.Text.Json.Nodes;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Navigation;
using Windows.System;

namespace FlowWord.UI.Pages;

// ReviewPage 复习：每轮最多 10 个。先看英文回想，空格看答案，再按 1 / 2 / 3 评分；评分决定下次复习时间，不调用模型
internal sealed class ReviewPage : AppPage
{
    private readonly StackPanel stage = Ui.Stack(16);
    private readonly ProgressBar progress = new() { Maximum = 1, Value = 0, Margin = new Thickness(0, 4, 0, 0) };
    private readonly TextBlock counter = Ui.Caption("");
    private List<JsonObject> cards = new();
    private int index, finished;
    private bool revealed, busy;

    public ReviewPage()
    {
        var head = Ui.Stack(6, Ui.Title("复习"), Ui.Body2("按空格看答案，再按 1 重来、2 困难、3 良好、4 简单。"), Ui.Row(12, counter), progress);
        var root = Ui.Stack(20, head, stage);
        Content = Ui.PageScroll(root, 760);
        KeyDown += OnKey;
        IsTabStop = true;
    }

    public override async void Shown(object? parameter) { await Start(); }

    private async Task Start()
    {
        stage.Children.Clear(); stage.Children.Add(LearningViews.Skeleton(3));
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_REVIEW_DUE", ["query"] = new JsonObject { ["limit"] = 10 } });
        cards = (result["cards"] as JsonArray)?.OfType<JsonObject>().ToList() ?? new();
        index = 0; finished = 0; revealed = false;
        Show();
        Focus(FocusState.Programmatic);
    }

    private void Show()
    {
        stage.Children.Clear();
        progress.Maximum = Math.Max(1, cards.Count); progress.Value = index;
        counter.Text = cards.Count == 0 ? "" : $"第 {Math.Min(index + 1, cards.Count)} / {cards.Count} 个";
        if (cards.Count == 0)
        {
            stage.Children.Add(Ui.Card(Ui.Stack(10, Ui.Icon("", 40, Ui.Accent), Ui.Subtitle("今天没有需要复习的"), Ui.Body2("系统会按记忆表现安排下次复习。"), Ui.Row(8, Ui.Button("打开单词本", "", () => App.Shell?.Open("wordbook")), Ui.Button("回首页", "", () => App.Shell?.Open("home")))), 28));
            return;
        }
        if (index >= cards.Count)
        {
            stage.Children.Add(Ui.Card(Ui.Stack(10, Ui.Icon("", 40, Ui.Accent), Ui.Subtitle($"本次完成 {finished} 条"), Ui.Body2("评分已保存，下次复习时间会按你的记忆情况调整。"), Ui.Row(8, Ui.Button("再来一轮", "", () => _ = Start(), accent: true), Ui.Button("回首页", "", () => App.Shell?.Open("home")))), 28));
            Motion.Enter(stage.Children.Cast<UIElement>());
            return;
        }
        var card = cards[index]; var entry = card["entry"] as JsonObject; var text = entry?["text"]?.ToString() ?? "";
        var face = Ui.Stack(12);
        face.Children.Add(Ui.Row(10, Ui.Text(text, 30, FontWeights.SemiBold), Ui.IconButton("", "朗读 " + text, () => Speech.Speak(text))));
        var contexts = (card["contexts"] as JsonArray)?.OfType<JsonObject>().Take(2).ToList() ?? new();
        foreach (var context in contexts) face.Children.Add(Ui.Body2("“" + (context["capture"]?["sentence"]?.ToString() ?? "") + "”"));
        if (!revealed) face.Children.Add(Ui.Button("显示答案（空格）", "", () => { revealed = true; Show(); }, accent: true));
        else
        {
            face.Children.Add(new Border { Height = 1, Background = Ui.CardStroke });
            face.Children.Add(Ui.Text(entry?["translation"]?.ToString() ?? "", 18));
            foreach (var context in contexts) if (context["translation"]?.ToString() is { Length: > 0 } translation) face.Children.Add(Ui.Body2(translation));
            face.Children.Add(Ui.Row(8, Grade("重来", "1", "again"), Grade("困难", "2", "hard"), Grade("良好", "3", "good", true), Grade("简单", "4", "easy")));
        }
        stage.Children.Add(Ui.Card(face, 28));
        Motion.Enter(stage.Children.Cast<UIElement>(), 10, 0, 220);
    }

    private Button Grade(string label, string key, string grade, bool accent = false) => Ui.Button($"{label}（{key}）", null, () => _ = Rate(grade), accent);

    private async Task Rate(string grade)
    {
        if (busy || index >= cards.Count) return; busy = true;
        var id = cards[index]["entry"]?["id"]?.DeepClone();
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_REVIEW_GRADE", ["id"] = id, ["grade"] = grade });
        busy = false;
        if (result["ok"]?.GetValue<bool>() != true) { App.Shell?.Notice(result["error"]?.ToString() ?? "评分保存失败", true); return; }
        finished++; index++; revealed = false; Show();
    }

    private void OnKey(object sender, KeyRoutedEventArgs args)
    {
        if (index >= cards.Count) return;
        if (args.Key == VirtualKey.Space && !revealed) { revealed = true; Show(); args.Handled = true; }
        else if (revealed && args.Key is VirtualKey.Number1 or VirtualKey.NumberPad1) _ = Rate("again");
        else if (revealed && args.Key is VirtualKey.Number2 or VirtualKey.NumberPad2) _ = Rate("hard");
        else if (revealed && args.Key is VirtualKey.Number3 or VirtualKey.NumberPad3) _ = Rate("good");
        else if (revealed && args.Key is VirtualKey.Number4 or VirtualKey.NumberPad4) _ = Rate("easy");
    }
}
