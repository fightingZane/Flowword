using System.Text.Json.Nodes;
using FlowWord.Core;
using FlowWord.UI.Pages;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace FlowWord.UI;

// FeatureOptions 统一生成各功能页与「设置 → 功能选项」共用的设置行：
// 同一项设置读写同一份 SettingsStore，订阅 SettingsStore.Changed 双向同步，元素卸载时取消订阅防泄漏
internal static class FeatureOptions
{
    private static void BindSetting(FrameworkElement element, string key, Action sync)
    {
        Action<JsonObject> handler = patch =>
        {
            if (patch.ContainsKey(key)) element.DispatcherQueue?.TryEnqueue(() => sync());
        };
        var subscribed = false;
        void Attach() { if (!subscribed) { App.Settings.Changed += handler; subscribed = true; } sync(); }
        void Detach() { if (subscribed) { App.Settings.Changed -= handler; subscribed = false; } }
        Attach();
        element.Loaded += (_, _) => Attach();
        element.Unloaded += (_, _) => Detach();
    }

    public static ToggleSwitch BoundToggle(string settingKey, Func<bool> read, Func<bool, Task> write, string? automationName = null)
    {
        var syncing = false;
        var toggle = new ToggleSwitch { IsOn = read(), OnContent = "开", OffContent = "关" };
        if (automationName is not null) Ui.AutomationName(toggle, automationName);
        BindSetting(toggle, settingKey, () =>
        {
            var expected = read();
            if (toggle.IsOn == expected) return;
            syncing = true;
            try { toggle.IsOn = expected; }
            finally { syncing = false; }
        });
        toggle.Toggled += async (_, _) =>
        {
            if (syncing) return;
            await write(toggle.IsOn);
        };
        return toggle;
    }

    public static ComboBox BoundCombo(string settingKey, Func<string> read, Func<string, Task> write, string automationName, double minWidth, params (string Value, string Label)[] choices)
    {
        var syncing = false;
        var box = new ComboBox { MinWidth = minWidth };
        foreach (var (value, label) in choices) box.Items.Add(new ComboBoxItem { Content = label, Tag = value });
        Ui.AutomationName(box, automationName);
        void Sync()
        {
            var current = read();
            var match = box.Items.OfType<ComboBoxItem>().FirstOrDefault(item => item.Tag?.ToString() == current) ?? box.Items.OfType<ComboBoxItem>().FirstOrDefault();
            if (ReferenceEquals(box.SelectedItem, match)) return;
            syncing = true;
            try { box.SelectedItem = match; }
            finally { syncing = false; }
        }
        BindSetting(box, settingKey, Sync);
        box.SelectionChanged += async (_, _) =>
        {
            if (syncing) return;
            if ((box.SelectedItem as ComboBoxItem)?.Tag is string value) await write(value);
        };
        return box;
    }

    // ShortcutLink 显示某个功能的当前快捷键，点击跳到「设置 → 快捷键」录制修改
    public static Button ShortcutLink(string action, string label)
    {
        var button = new Button
        {
            Padding = new Thickness(8, 4, 8, 4),
            Content = Ui.Row(6, Ui.Caption(label), Ui.HotkeyBadge(action)),
        };
        ToolTipService.SetToolTip(button, "点击前往「设置 → 快捷键」修改");
        Ui.AutomationName(button, $"修改快捷键：{label}");
        button.Click += (_, _) => App.Shell?.Open("settings", "hotkeys");
        return button;
    }

    // VideoRows 视频字幕与悬浮球相关设置行；full=false 用于「视频字幕」功能页核心开关，full=true 用于「设置 → 功能选项」
    public static List<UIElement> VideoRows(bool full)
    {
        var noVideo = BoundCombo(
            "native.subtitle",
            () => SubtitleController.NoVideoAction,
            async value =>
            {
                var options = (App.Settings.Get("native.subtitle") as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
                options["noVideoAction"] = value;
                await App.Settings.Set("native.subtitle", options);
            },
            "没有视频时点悬浮球", 190,
            ("capture", "框选翻译（默认）"), ("menu", "弹出操作菜单"), ("hint", "只提示没有视频"));

        var pausedAction = BoundCombo(
            "native.subtitle",
            () => SubtitleController.PausedAction,
            async value =>
            {
                var options = (App.Settings.Get("native.subtitle") as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
                options["pausedAction"] = value;
                await App.Settings.Set("native.subtitle", options);
            },
            "视频已暂停时点悬浮球", 190,
            ("play", "继续播放（默认）"), ("translate", "翻译这一句"));

        var rows = new List<UIElement>
        {
            Ui.SettingRow("\uE7C9", "显示悬浮球", "隐藏后仍可用托盘图标和快捷键", BallToggle("visible", true, "显示悬浮球")),
            Ui.SettingRow("\uE90D", "松手吸边", "拖动后自动吸到屏幕左右边缘", BallToggle("snap", true, "松手吸边")),
            Ui.SettingRow("\uE72E", "锁定位置", "防止误拖动", BallToggle("locked", false, "锁定位置")),
            Ui.SettingRow("\uE768", "视频已暂停时点悬浮球", "视频在播时暂停并翻译这一句；已暂停时按此处设定处理（右键菜单随时可翻译）", pausedAction),
            Ui.SettingRow("\uE7A8", "没有视频时点悬浮球", "有视频时控制播放或翻译字幕；当前窗口没有视频时按此处设定处理", noVideo),
            Ui.SettingRow("\uE774", "1. 连接浏览器扩展", "默认开启、自动连接：Edge / Chrome 视频直接交给 FloWord 扩展读取整句与重读本句", SubtitleBridgeToggle()),
            Ui.SettingRow("\uE8E5", "2. 本地视频读字幕文件", "优先读同目录 .srt / .vtt / .ass 与 MKV / MP4 内嵌文字轨道，复用扩展组句规则", SubtitleFlagToggle("localFiles", true, "本地视频读字幕文件")),
            Ui.SettingRow("\uE90A", "3. 悬浮球自动听写（后台实时辅助字幕）", "默认关闭。开启后有媒体播放时在后台运行 Windows 实时辅助字幕（移出屏幕），无字幕视频也能整句捕获", SubtitleAutoLiveToggle()),
        };

        if (!full) return rows;

        rows.Add(BridgeDetailsCard());
        rows.Add(LocalPlayersExpander());

        var rewind = BoundCombo(
            "native.subtitle",
            () => ((int)Math.Round(SubtitleController.RewindSeconds)).ToString(),
            async value =>
            {
                var options = (App.Settings.Get("native.subtitle") as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
                options["rewind"] = int.TryParse(value, out var seconds) ? seconds : 3;
                await App.Settings.Set("native.subtitle", options);
            },
            "重读回退秒数", 140,
            ("2", "2 秒"), ("3", "3 秒"), ("5", "5 秒"), ("8", "8 秒"));
        rows.Add(Ui.SettingRow("\uE7A7", "兜底重读回退", "仅在画面识别兜底、无法获知句首时间时按此秒数往回跳；真实字幕与扩展均精确从句首播到句尾", rewind));

        var regionNote = Ui.Caption("");
        void RefreshRegion() => regionNote.Text = SubtitleController.RegionCount > 0 ? $"已为 {SubtitleController.RegionCount} 个程序保存字幕位置" : "自动识别（全屏看整屏下半部，窗口播放找画面在动的区域）";
        BindSetting(regionNote, "native.subtitleRegions", RefreshRegion);
        var clearRegions = Ui.Button("恢复自动识别", "\uE72C", async () => { await SubtitleController.ClearRegions(); RefreshRegion(); App.Shell?.Notice("已清除保存的字幕位置", false); });
        rows.Add(Ui.SettingRow("\uE8B3", "画面识别字幕位置", "仅在烧录字幕或无字幕数据兜底时使用，可在字幕卡里框一次按程序记住", Ui.Row(10, regionNote, clearRegions)));
        rows.Add(Ui.SettingRow("\uE90A", "听写模式（显示字幕条）", "使用 Windows 实时辅助字幕，首次使用请在系统中下载英文语音包", Ui.Button("开启 / 关闭", null, () => _ = LiveCaptionMode.Toggle())));
        return rows;
    }

    // ScreenTextRows 屏幕取词（框选、剪贴板、静默识别、全局划词与悬浮查词）设置行
    public static List<UIElement> ScreenTextRows(bool full)
    {
        var hover = BoundCombo(
            "native.text",
            () => GlobalText.HoverMode,
            value => GlobalText.Set("hover", value),
            "悬浮查词方式", 200,
            ("plain", "鼠标停在单词上"), ("ctrl", "按住 Ctrl 并停在单词上"), ("shift", "按住 Shift 并停在单词上"), ("off", "关闭"));

        var captureDisplay = BoundCombo(
            SentenceView.CaptureDisplayKey,
            () => App.Settings.Text(SentenceView.CaptureDisplayKey) is "bilingual" or "original" or "translation" ? App.Settings.Text(SentenceView.CaptureDisplayKey)! : "auto",
            value => App.Settings.Set(SentenceView.CaptureDisplayKey, value == "auto" ? null : value),
            "长文默认显示方式", 200,
            ("auto", "2 组及以上默认对照（推荐）"), ("bilingual", "始终对照"), ("original", "仅原文"), ("translation", "仅译文"));

        var rows = new List<UIElement>
        {
            Ui.SettingRow("\uE8C1", "划词翻译", "选中英文（拖选或双击）后在松手处显示翻译按钮", TextToggle("selection", true, "划词翻译")),
            Ui.SettingRow("\uE8E7", "悬浮查词", "约 0.3 秒后在单词旁显示音标和离线释义，不调用模型；视频画面、图片里的字也能取", hover),
            Ui.SettingRow("\uE8C1", "识别后自动翻译", "联网翻译开启时，框选识别完直接翻译并标出重点表达", ImageAutoTranslateToggle()),
            Ui.SettingRow("\uE8C8", "自动翻译复制的英文", "复制英文时在光标旁显示翻译工具条", SimpleFlagToggle(ClipboardTools.AutoCopy, false, "自动翻译复制的英文")),
            Ui.SettingRow("\uE8A1", "长文默认显示方式", "切出 2 组及以上时默认段落对照；卡片顶部手动切换后会记住选择", captureDisplay),
        };

        if (!full) return rows;

        var confirm = BoundCombo(
            "desktopCapture",
            () => App.Settings.Get("desktopCapture")?["confirm"]?.ToString() == "enter" ? "enter" : "release",
            value => App.Settings.Set("desktopCapture", new JsonObject { ["confirm"] = value }),
            "框选确认方式", 180,
            ("release", "松手即识别"), ("enter", "调整后按 Enter"));
        rows.Insert(2, Ui.SettingRow("\uE7A8", "框选后", "松手即识别更快；需要精确对齐小字时选「调整后按 Enter」，可拖动圆点和用方向键微调", confirm));

        var ocrNote = OcrService.HasEnglish ? "当前使用 Windows 英文识别" : $"当前使用 Windows「{OcrService.EngineLanguage}」识别器，也能识别英文。安装英文语言包里的「光学字符识别」后小字更准";
        var ocrButton = Ui.Button("打开语言设置", "\uE774", () => _ = Windows.System.Launcher.LaunchUriAsync(new Uri("ms-settings:regionlanguage")));
        rows.Add(Ui.SettingRow("\uE8D2", "文字识别引擎", ocrNote, OcrService.HasEnglish ? Ui.Caption("已就绪") : ocrButton));
        rows.Add(Ui.SettingRow("\uE8A4", "静默识别保留换行", "关闭时按版面切块合并成段落，打开时保留原始每一行", SimpleFlagToggle(ClipboardTools.KeepLines, false, "静默识别保留换行")));
        rows.Add(Ui.SettingRow("\uE8D4", "选中后直接翻译", "不用再点翻译按钮，直接展开划词卡；会更频繁地使用翻译服务", TextToggle("autoTranslate", false, "选中后直接翻译")));
        rows.Add(Ui.SettingRow("\uE718", "固定框自动翻译", "划词卡固定后，新选区进入原卡并立即翻译", TextToggle("fixedAutoTranslate", false, "固定框自动翻译")));
        rows.Add(Ui.SettingRow("\uE8C8", "读不到时模拟复制", "少数程序不提供选中文字，此时模拟一次 Ctrl+C 读取，读完立即恢复原剪贴板；终端和资源管理器里不会这样做", TextToggle("clipboard", true, "读不到时模拟复制")));
        rows.Add(HoverAppearanceExpander());
        rows.Add(DisabledAppsCard());
        return rows;
    }

    // BrowserRows 学习浏览器里的网页学习设置行
    public static List<UIElement> BrowserRows() =>
    [
        Ui.SettingRow("\uE8C1", "划词翻译", "在「学习浏览器」中选中英文后显示翻译按钮", SelectionToggle("enabled", true, "学习浏览器划词翻译")),
        Ui.SettingRow("\uE721", "悬浮查词", "在「学习浏览器」中鼠标停在单词上约 0.2 秒显示离线释义，不调用模型", SelectionToggle("hoverEnabled", false, "学习浏览器悬浮查词")),
        Ui.SettingRow("\uE8C1", "选中后自动翻译", "在「学习浏览器」中不用再点翻译按钮；会更频繁地使用翻译服务", SelectionToggle("autoTranslate", false, "学习浏览器选中后自动翻译")),
    ];

    // WordbookRows 单词本相关设置行（考点自动推荐、Anki 连接与备份入口）
    public static List<UIElement> WordbookRows() =>
    [
        StudyTagSettingsCard(),
        new AnkiSettings().View,
        Ui.SettingRow("\uEDE1", "备份与恢复", "在单词本页导出或导入 JSON 备份（不含模型密钥）", Ui.Button("打开单词本", null, () => App.Shell?.Open("wordbook"))),
    ];

    // StudyTagSettingsCard 收藏时自动推荐考点开关、多选目标考试及恢复被忽略的推荐
    private static Border StudyTagSettingsCard()
    {
        var syncing = false;
        var enabled = new ToggleSwitch { IsOn = true, OnContent = "开", OffContent = "关" };
        Ui.AutomationName(enabled, "收藏时自动推荐考点");
        var exams = new[] { "四级", "六级", "考研", "雅思", "托福" };
        var boxes = new List<CheckBox>();
        var targetRow = new WrapPanel { LineSpacing = 4 };
        var status = Ui.Caption("未设目标考试时，将按历史收藏最常勾的考试推断；无收藏记录时不推荐考试级别。");
        async Task Save(bool resetDismissed = false)
        {
            if (syncing) return;
            var targets = new JsonArray(boxes.Where(b => b.IsChecked == true).Select(b => (JsonNode)JsonValue.Create(b.Content?.ToString() ?? "")!).ToArray());
            var result = await App.Engine.Send(new JsonObject
            {
                ["type"] = "FLOWWORD_STUDY_TAG_SETTINGS",
                ["enabled"] = enabled.IsOn,
                ["targets"] = targets,
                ["resetDismissed"] = resetDismissed,
            });
            if (resetDismissed && result["ok"]?.GetValue<bool>() == true) status.Text = "已恢复所有被忽略的考点推荐。";
        }
        foreach (var exam in exams)
        {
            var box = new CheckBox { Content = exam, MinWidth = 76 };
            Ui.AutomationName(box, "目标考试 " + exam);
            box.Checked += (_, _) => _ = Save();
            box.Unchecked += (_, _) => _ = Save();
            boxes.Add(box);
            targetRow.Children.Add(box);
        }
        enabled.Toggled += (_, _) => _ = Save();
        var reset = Ui.Button("恢复已忽略的推荐", "\uE72C", () => _ = Save(resetDismissed: true));
        var card = Ui.Card(Ui.Stack(8,
            Ui.Row(12, Ui.Strong("收藏时自动推荐考点"), enabled),
            Ui.Caption("按 ECDICT 考试词表、短语动词、句型结构与来源即时推荐；连续取消 3 次的分类将自动暂停推荐。"),
            Ui.Stack(4, Ui.Caption("目标考试（可多选）"), targetRow),
            Ui.Row(8, reset),
            status), 12);
        async Task Load()
        {
            try
            {
                var result = await App.Engine.Send(new JsonObject { ["type"] = "FLOWWORD_STUDY_TAGS" });
                if (result["settings"] is not JsonObject cfg) return;
                syncing = true;
                try
                {
                    enabled.IsOn = cfg["enabled"]?.GetValue<bool>() != false;
                    var list = (cfg["targets"] as JsonArray)?.Select(item => item?.ToString()).OfType<string>().ToHashSet() ?? new();
                    foreach (var box in boxes) box.IsChecked = list.Contains(box.Content?.ToString() ?? "");
                }
                finally { syncing = false; }
            }
            catch { }
        }
        card.Loaded += (_, _) => _ = Load();
        return card;
    }

    public static Border DisabledAppsCard()
    {
        var list = Ui.Stack(4);
        void Refresh()
        {
            list.Children.Clear();
            foreach (var (program, rule) in GlobalText.AppRules.OrderBy(item => item.Key))
            {
                var selectionOff = rule?["selection"]?.GetValue<bool>() == false;
                var hoverOff = rule?["hover"]?.GetValue<bool>() == false;
                list.Children.Add(Ui.Row(8, Ui.Body2($"{program} · {string.Join("、", new[] { selectionOff ? "划词" : null, hoverOff ? "悬浮查词" : null }.OfType<string>())}已停用"), Ui.Link("恢复", async () => await GlobalText.SetAppRule(program))));
            }
            if (list.Children.Count == 0) list.Children.Add(Ui.Caption("暂无停用程序。可在划词菜单里添加例外。"));
        }
        var card = Ui.Card(Ui.Stack(6, Ui.Strong("程序例外"), list), 12);
        BindSetting(card, "native.text", Refresh);
        return card;
    }

    public static Expander HoverAppearanceExpander()
    {
        var options = WordPopup.Options;
        var placement = new ComboBox { Header = "位置" };
        foreach (var (value, label) in new[] { ("follow", "跟随单词"), ("top-right", "右上"), ("top-left", "左上"), ("bottom-right", "右下"), ("bottom-left", "左下"), ("center", "居中"), ("custom", "自定义") })
            placement.Items.Add(new ComboBoxItem { Content = label, Tag = value });
        placement.SelectedItem = placement.Items.OfType<ComboBoxItem>().FirstOrDefault(item => item.Tag?.ToString() == options["placement"]?.ToString()) ?? placement.Items[0];
        var custom = Ui.Row(8, Number("x", "横向位置 %", 0, 100, 100), Number("y", "纵向位置 %", 0, 100, 0));
        void UpdateCustom() => custom.Visibility = (placement.SelectedItem as ComboBoxItem)?.Tag?.ToString() == "custom" ? Visibility.Visible : Visibility.Collapsed;
        UpdateCustom();
        placement.SelectionChanged += async (_, _) => { UpdateCustom(); if ((placement.SelectedItem as ComboBoxItem)?.Tag is string value) await Set("placement", value); };
        return new Expander
        {
            Header = "悬浮查词位置与字号",
            HorizontalAlignment = HorizontalAlignment.Stretch,
            Content = Ui.Stack(8, placement,
                Ui.Row(8, Number("width", "宽度", 300, 900, 300), Number("height", "高度上限", 260, 1000, 520), Number("fontSize", "字号", 12, 24, 14)), custom,
                Ui.Button("预览", null, () => { Win32.GetCursorPos(out var point); GlobalText.TestHover("learn", new Win32.RECT { Left = point.X, Right = point.X + 12, Top = point.Y, Bottom = point.Y + 12 }); })),
        };

        NumberBox Number(string key, string label, int min, int max, int fallback)
        {
            var box = new NumberBox { Header = label, Minimum = min, Maximum = max, Value = WordPopup.Dimension(options, key, min, max, fallback), MinWidth = 100 };
            box.ValueChanged += async (_, args) => { if (double.IsFinite(args.NewValue)) await Set(key, (int)Math.Round(args.NewValue)); };
            return box;
        }

        Task Set(string key, JsonNode value)
        {
            var saved = WordPopup.Options;
            saved[key] = value;
            return App.Settings.Set("native.hover", saved);
        }
    }

    private static ToggleSwitch SimpleFlagToggle(string key, bool fallback, string name, bool broadcast = false)
        => BoundToggle(key, () => App.Settings.Flag(key, fallback), async on =>
        {
            await App.Settings.Set(key, on);
            if (broadcast) App.Engine.Broadcast(new JsonObject { ["storage"] = new JsonObject { [key] = on } }, App.Settings);
        }, name);

    private static ToggleSwitch BallToggle(string field, bool fallback, string name)
        => BoundToggle("desktopBall", () => (App.Settings.Get("desktopBall") as JsonObject)?[field]?.GetValue<bool>() ?? fallback, async on =>
        {
            var value = App.Settings.Get("desktopBall") as JsonObject ?? new JsonObject();
            value[field] = on;
            await App.Settings.Set("desktopBall", value);
            App.Ball?.ApplySettings();
        }, name);

    private static ToggleSwitch TextToggle(string field, bool fallback, string name)
        => BoundToggle("native.text", () => (App.Settings.Get("native.text") as JsonObject)?[field]?.GetValue<bool>() ?? fallback, on => GlobalText.Set(field, on), name);

    private static ToggleSwitch SelectionToggle(string field, bool fallback, string name)
        => BoundToggle("flowword.selection.v1", () => (App.Settings.Get("flowword.selection.v1") as JsonObject)?[field]?.GetValue<bool>() ?? fallback, async on =>
        {
            var value = App.Settings.Get("flowword.selection.v1") as JsonObject ?? new JsonObject();
            value[field] = on;
            await App.Settings.Set("flowword.selection.v1", value);
            App.Engine.Broadcast(new JsonObject { ["storage"] = new JsonObject { ["flowword.selection.v1"] = value.DeepClone() } }, App.Settings);
        }, name);

    private static ToggleSwitch ImageAutoTranslateToggle()
        => BoundToggle("flowword.image.settings.v1", () => (App.Settings.Get("flowword.image.settings.v1") as JsonObject)?["autoTranslate"]?.GetValue<bool>() != false, async on =>
        {
            var value = App.Settings.Get("flowword.image.settings.v1") as JsonObject ?? new JsonObject();
            value["autoTranslate"] = on;
            await App.Settings.Set("flowword.image.settings.v1", value);
        }, "识别后自动翻译");

    private static ToggleSwitch SubtitleFlagToggle(string field, bool fallback, string name)
        => BoundToggle("native.subtitle", () => (App.Settings.Get("native.subtitle") as JsonObject)?[field]?.GetValue<bool>() ?? fallback, async on =>
        {
            var options = (App.Settings.Get("native.subtitle") as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
            options[field] = on;
            await App.Settings.Set("native.subtitle", options);
        }, name);

    private static ToggleSwitch SubtitleBridgeToggle()
        => BoundToggle("native.subtitle", () => BrowserBridge.Enabled, async on =>
        {
            var options = (App.Settings.Get("native.subtitle") as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
            options["browserBridge"] = on;
            await App.Settings.Set("native.subtitle", options);
            try
            {
                if (on) await Task.Run(BrowserBridge.RefreshRegistration);
                else BrowserBridge.UnregisterHost();
            }
            catch (Exception error) { App.Log(error); App.Shell?.Notice("登记原生连接失败：" + error.Message, true); }
        }, "连接浏览器扩展");

    private static ToggleSwitch SubtitleAutoLiveToggle()
        => BoundToggle("native.subtitle", () => LiveCaptionMode.AutoBackground, async on =>
        {
            var options = (App.Settings.Get("native.subtitle") as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
            options["autoLiveCaptions"] = on;
            await App.Settings.Set("native.subtitle", options);
            LiveCaptionMode.SyncAutoBackground();
        }, "悬浮球自动听写");

    private static Border BridgeDetailsCard()
    {
        var bridgeStatus = Ui.Caption("");
        void RefreshBridge() => bridgeStatus.Text = BrowserBridge.HasConnectedClient
            ? $"状态：已连接 {BrowserBridge.ConnectedSummary} 里的 FloWord 扩展"
            : !BrowserBridge.Enabled
                ? "状态：已关闭"
                : BrowserBridge.DiscoveredIds.Count == 0 && !BrowserBridge.IsRegistered
                    ? "状态：还没在 Edge / Chrome 里找到 FloWord 扩展。装好扩展后会自动连接，不用手动设置"
                    : "状态：已找到扩展并自动登记，打开浏览器后会自动连接";
        var install = Ui.Button("安装浏览器扩展", "\uE774", () => _ = Onboarding.PrepareExtension());
        install.Visibility = ExtensionSync.Available ? Visibility.Visible : Visibility.Collapsed;
        var extraIdsBox = new TextBox { Header = "附加扩展 ID（一般不用填，自动找不到时再填，多个用逗号分隔）", Text = BrowserBridge.SavedExtraIds };
        var reregister = Ui.Button("保存 ID 并重新登记", "\uE72C", async () =>
        {
            var options = (App.Settings.Get("native.subtitle") as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
            options["extensionIds"] = extraIdsBox.Text.Trim();
            options["browserBridge"] = true;
            await App.Settings.Set("native.subtitle", options);
            await Task.Run(BrowserBridge.RefreshRegistration);
            RefreshBridge();
            App.Shell?.Notice("已更新浏览器原生连接登记", false);
        });
        var card = Ui.Card(Ui.Stack(8, bridgeStatus, install, new Expander { Header = "手动指定扩展 ID（高级）", Content = Ui.Stack(8, extraIdsBox, reregister), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch }), 12);
        Action statusHandler = () => card.DispatcherQueue?.TryEnqueue(RefreshBridge);
        var hooked = false;
        void Attach() { if (!hooked) { BrowserBridge.StatusChanged += statusHandler; hooked = true; } RefreshBridge(); }
        void Detach() { if (hooked) { BrowserBridge.StatusChanged -= statusHandler; hooked = false; } }
        Attach();
        card.Loaded += (_, _) => Attach();
        card.Unloaded += (_, _) => Detach();
        BindSetting(card, "native.subtitle", RefreshBridge);
        return card;
    }

    private static Expander LocalPlayersExpander()
    {
        var mpvBox = new TextBox { Header = "mpv 管道名（--input-ipc-server=\\\\.\\pipe\\mpv-pipe）", Text = PlayerLink.MpvPipeName };
        var mpcBox = new NumberBox { Header = "MPC-HC / MPC-BE 网页端口", Minimum = 1, Maximum = 65535, Value = PlayerLink.MpcPort, MinWidth = 140 };
        var vlcPortBox = new NumberBox { Header = "VLC 网页端口", Minimum = 1, Maximum = 65535, Value = PlayerLink.VlcPort, MinWidth = 120 };
        var vlcPassBox = new PasswordBox { Header = "VLC 网页密码", Password = PlayerLink.VlcPassword, MinWidth = 180 };
        var savePlayers = Ui.Button("保存播放器接口", "\uE74E", async () =>
        {
            var options = (App.Settings.Get("native.subtitle") as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
            options["players"] = new JsonObject
            {
                ["mpvPipe"] = mpvBox.Text.Trim(),
                ["mpcPort"] = double.IsFinite(mpcBox.Value) ? (int)Math.Round(mpcBox.Value) : 13579,
                ["vlcPort"] = double.IsFinite(vlcPortBox.Value) ? (int)Math.Round(vlcPortBox.Value) : 8080,
                ["vlcPassword"] = vlcPassBox.Password,
            };
            await App.Settings.Set("native.subtitle", options);
            App.Shell?.Notice("已保存本地播放器接口设置", false);
        });
        return new Expander
        {
            Header = "本地播放器接口（可选：mpv / MPC-HC / VLC / PotPlayer）",
            HorizontalAlignment = HorizontalAlignment.Stretch,
            Content = Ui.Stack(8,
                Ui.Caption("PotPlayer 无需配置即可通过窗口消息读取和跳转进度；mpv / MPC / VLC 在播放器里开启对应本机接口后可获得最精确的句尾定位。"),
                mpvBox,
                Ui.Row(10, mpcBox, vlcPortBox, vlcPassBox),
                savePlayers),
        };
    }
}
