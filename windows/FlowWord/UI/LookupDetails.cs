using System.Text.Json.Nodes;
using FlowWord.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace FlowWord.UI;

internal static partial class LearningViews
{
    // SpeakButton 左键读美音，右键或 Shift 加点击读英音
    public static Button SpeakButton(string text)
    {
        var button = Ui.IconButton("\uE767", $"朗读 {text}（左键美音，右键英音）", () =>
        {
            var shift = Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(Windows.System.VirtualKey.Shift);
            Speech.Speak(text, shift.HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down));
        }, 14);
        button.RightTapped += (_, args) => { args.Handled = true; Speech.Speak(text, british: true); };
        return button;
    }

    // SavedSentences 查找本机词本里的原句，附上可用的来源标题
    public static async Task<int> SavedSentences(StackPanel container, string word, int limit, Func<bool> current, double fontSize = 14)
    {
        var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_LOOKUP_LOCAL", ["text"] = word });
        if (!current()) return 0;
        container.Children.Clear();
        if (result["matches"] is not JsonArray matches) return 0;
        foreach (var match in matches.OfType<JsonObject>().Take(limit))
        {
            var row = Ui.Stack(2, Ui.Text(match["sentence"]?.ToString() ?? "", fontSize));
            var title = match["title"]?.ToString() ?? "";
            if (match["source"]?["kind"]?.ToString() == "desktop") title = $"桌面 · {match["source"]?["desktop"]?["process"]}" + (title.Length > 0 ? " · " + title : "");
            if (title.Length > 0) row.Children.Add(Ui.Caption(title));
            container.Children.Add(row);
        }
        return container.Children.Count;
    }

    // WordDetails 共用查词正文，立即显示离线结果，再独立加载收藏原句与已启用的 AI 例句；ask 不为空时在加入按钮旁给「✦ 讲解」
    public static StackPanel WordDetails(string raw, Func<string, string, string, Task<bool>> save, Func<bool> current, bool compact = false, Action<string>? ask = null)
    {
        var enabled = LearningLanguages.Enabled;
        var offlineEnglish = LearningLanguageDetector.EnglishOnly(enabled) ||
            LearningLanguageDetector.Detect(raw, enabled, LearningLanguages.Primary, LearningLanguages.Detect) == "en";
        var (word, entry) = !offlineEnglish ? (raw, null) : raw.Contains(' ') ? (raw, App.Dictionary.Lookup(raw)) : WordLookup.Find(raw);
        var phonetic = entry?["phonetic"]?.ToString();
        var meaning = entry?["translation"]?.ToString() ?? "";
        var head = Ui.Row(8, Ui.Strong(word, compact ? 18 : 28));
        if (!string.IsNullOrEmpty(phonetic)) head.Children.Add(Ui.Caption($"/{phonetic}/"));
        head.Children.Add(SpeakButton(word));
        var add = Ui.Button("加入单词本", "\uE734", () => { }, accent: true);
        add.Click += async (_, _) =>
        {
            add.IsEnabled = false;
            var ok = await save(word, meaning.Split('\n')[0], raw.Contains(' ') ? "phrase" : "word");
            ((StackPanel)add.Content).Children.OfType<TextBlock>().First().Text = ok ? "已加入" : "重试收藏";
            add.IsEnabled = !ok;
        };
        var offline = Ui.Stack(8, head, Ui.Text(meaning.Length > 0 ? meaning : "离线词典暂未收录释义", 15), ask is null ? add : Ui.Row(8, add, AskCard.AskButton("讲解", () => ask(word))));
        var mine = Ui.Stack(6, Ui.Caption("正在查找…"));
        var examples = Ui.Stack(8, LearningViews.Skeleton(2));
        var body = Ui.Stack(10, Ui.Card(offline, 12), Ui.Card(Ui.Stack(6, Ui.Strong("收藏原句"), mine), 12), Ui.Card(Ui.Stack(6, Ui.Strong("AI 双语例句"), examples), 12));
        _ = LoadSaved();
        _ = LoadExamples();
        return body;

        async Task LoadSaved()
        {
            var count = await SavedSentences(mine, word, compact ? 3 : 8, current);
            if (count == 0 && current()) mine.Children.Add(Ui.Caption("还没有收藏过包含这个词的原句。"));
        }

        async Task LoadExamples()
        {
            if (!App.Settings.Flag("flowword.onlineTranslation.v1"))
            {
                examples.Children.Clear(); examples.Children.Add(Ui.Caption("开启联网翻译后可看 AI 例句。")); return;
            }
            var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_LOOKUP", ["text"] = word });
            if (!current()) return;
            examples.Children.Clear();
            if (result["ok"]?.GetValue<bool>() != true) { examples.Children.Add(Ui.Caption(result["error"]?.ToString() ?? "AI 释义暂不可用。")); return; }
            if (result["translation"]?.ToString() is { Length: > 0 } translation)
            {
                if (meaning.Length == 0) meaning = translation;
                examples.Children.Add(Ui.Text(translation, 15));
            }
            foreach (var example in (result["examples"] as JsonArray)?.OfType<JsonObject>() ?? [])
                examples.Children.Add(Ui.Card(Ui.Stack(2, Ui.Text(example["sentence"]?.ToString() ?? "", 14), Ui.Body2(example["translation"]?.ToString() ?? "")), 8));
            examples.Children.Add(Ui.Caption("例句由模型生成，仅供参考"));
        }
    }

    // Analysis 默认折叠，首次展开时才请求解析，同一原句重复开合沿用已有结果
    public static Expander Analysis(string text, Func<bool> current)
    {
        var body = Ui.Stack(6);
        var panel = new Expander { Header = "句子结构", Content = body, HorizontalAlignment = HorizontalAlignment.Stretch };
        var requested = false;
        panel.Expanding += async (_, _) =>
        {
            if (requested || !current()) return;
            body.Children.Clear();
            if (!App.Settings.Flag("flowword.onlineTranslation.v1")) { body.Children.Add(Ui.Caption("开启联网翻译后可解析句子结构。")); return; }
            requested = true;
            body.Children.Add(Skeleton(2));
            var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_ANALYZE", ["text"] = text });
            if (!current()) return;
            body.Children.Clear();
            var ok = result["ok"]?.GetValue<bool>() == true;
            body.Children.Add(ok ? Ui.Text(result["analysis"]?.ToString() ?? "", 14) : Ui.Text(result["error"]?.ToString() ?? "解析失败", 14, null, Ui.Critical));
            requested = ok;
        };
        return panel;
    }
}
