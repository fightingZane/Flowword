using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

namespace FlowWord.Core;

// Uia 通过 Windows 无障碍接口（UI Automation）读取其他程序里的文字：当前选中的文字、鼠标下的单词。
// Edge、Chrome、Word、记事本、多数现代应用都支持；不支持的程序返回 null，由调用方改用模拟复制或本机文字识别。
// 所有调用都在专用后台线程上执行并带超时，对方程序卡住时不会拖住界面；密码框一律不读
internal static class Uia
{
    private const int TextPatternId = 10014, IsPasswordPropertyId = 30019, TextUnitWord = 2;
    private static readonly BlockingCollection<Action> queue = new();
    private static IUIAutomation? automation;
    private static IUIAutomationTreeWalker? walker;
    private static long busySince;

    public readonly record struct WordHit(string Text, Win32.RECT Box);
    public sealed record SelectionHit(string Text, string Context = "", bool Protected = false, string Language = "en");

    static Uia()
    {
        var thread = new Thread(() =>
        {
            try { automation = (IUIAutomation)new CUIAutomation(); walker = automation.ControlViewWalker; } catch (Exception error) { App.Log(error); }
            foreach (var work in queue.GetConsumingEnumerable()) { Interlocked.Exchange(ref busySince, Environment.TickCount64); try { work(); } catch { } Interlocked.Exchange(ref busySince, 0); }
        }) { IsBackground = true, Name = "FlowWord UIA" };
        thread.SetApartmentState(ApartmentState.MTA);
        thread.Start();
    }

    // Busy 上一次请求还没返回（对方程序响应慢）时跳过新的请求
    private static bool Busy => Interlocked.Read(ref busySince) is var since && since != 0 && Environment.TickCount64 - since > 150;

    private static async Task<T?> Run<T>(Func<T?> work, int timeout) where T : class
    {
        if (Busy) return null;
        var deadline = Environment.TickCount64 + timeout;
        var done = new TaskCompletionSource<T?>(TaskCreationOptions.RunContinuationsAsynchronously);
        // 旧悬停或划词已经转入后备路径时，跳过到期的请求，给新的 UIA 请求让出线程
        queue.Add(() =>
        {
            try { done.TrySetResult(automation is null || Environment.TickCount64 >= deadline ? null : work()); }
            catch { done.TrySetResult(null); }
        });
        try { return await done.Task.WaitAsync(TimeSpan.FromMilliseconds(timeout)); }
        catch (TimeoutException) { return null; }
    }

    // SelectedText 读取一个连续选区及所在句的语境，密码控件禁止复制后备
    public static Task<SelectionHit?> SelectedText(int timeout = 700) => Run(() =>
    {
        var element = automation!.GetFocusedElement();
        if (IsPassword(element)) return new SelectionHit("", Protected: true);
        var pattern = FindTextPattern(element, 6, out var host);
        if (IsPassword(host)) return new SelectionHit("", Protected: true);
        if (pattern is null) return null;
        var ranges = pattern.GetSelection();
        if (ranges is null || ranges.Length == 0) return null;
        if (ranges.Length > 1) return new SelectionHit("");
        var range = ranges.GetElement(0);
        var exact = range.GetText(1501);
        if (string.IsNullOrWhiteSpace(exact)) return null;
        if (SelectionConfigured(exact) is not { } selected) return new SelectionHit("");
        try { return new SelectionHit(selected.Text, SelectionContext(range, exact, selected.Text, selected.Language), Language: selected.Language); }
        catch (COMException) { return new SelectionHit(selected.Text, Language: selected.Language); }
    }, timeout);

    // SelectionEnglish 使用与网页划词相同的英文筛选规则
    public static string? SelectionEnglish(string? value)
    {
        if (value is null || value.Length > 1500) return null;
        var normalized = Regex.Replace(value, "\\s+", " ").Trim();
        var latin = Regex.Matches(normalized, "[A-Za-z]").Count;
        var letters = normalized.EnumerateRunes().Count(System.Text.Rune.IsLetter);
        return latin >= 2 && latin >= letters * 0.9 && !Regex.IsMatch(normalized, "[\\u3400-\\u9fff]") ? normalized : null;
    }

    // SelectionConfigured 归一选区并应用学习语言设置，返回匹配的文字和语言
    public static (string Text, string Language)? SelectionConfigured(string? value)
    {
        if (value is null || value.Length > 1500) return null;
        var enabled = LearningLanguages.Enabled;
        if (LearningLanguageDetector.EnglishOnly(enabled))
            return SelectionEnglish(value) is { } english ? (english, "en") : null;
        var normalized = Regex.Replace(value, "\\s+", " ").Trim();
        var language = LearningLanguageDetector.Detect(normalized, enabled, LearningLanguages.Primary, LearningLanguages.Detect);
        return language is null ? null : (normalized, language);
    }

    // SelectionContext 从实际选区端点向同一段落两侧取最多 250 字，复用网页划词的断句规则
    private static string SelectionContext(IUIAutomationTextRange range, string exact, string text, string? language = null)
    {
        const int start = 0, end = 1, character = 0, paragraphUnit = 4;
        var paragraph = range.Clone();
        paragraph.ExpandToEnclosingUnit(paragraphUnit);
        if (paragraph.CompareEndpoints(start, range, start) > 0 || paragraph.CompareEndpoints(end, range, end) < 0) return "";
        var before = range.Clone();
        before.MoveEndpointByRange(end, range, start);
        before.MoveEndpointByUnit(start, character, -250);
        if (before.CompareEndpoints(start, paragraph, start) < 0) before.MoveEndpointByRange(start, paragraph, start);
        var after = range.Clone();
        after.MoveEndpointByRange(start, range, end);
        after.MoveEndpointByUnit(end, character, 250);
        if (after.CompareEndpoints(end, paragraph, end) > 0) after.MoveEndpointByRange(end, paragraph, end);
        var preceding = Regex.Split(before.GetText(250) ?? "", @"[.!?]\s+|[。！？]\s*")[^1];
        var following = Regex.Split(after.GetText(250) ?? "", @"(?<=[.!?])\s+|(?<=[。！？])\s*")[0];
        var full = preceding + exact + following;
        var sentence = language is null ? SelectionEnglish(full) : SelectionConfigured(full) is { } match && match.Language == language ? match.Text : null;
        return sentence is { Length: <= 600 } && sentence != text ? sentence : "";
    }

    // WordAt 读取屏幕点 point 下的英文单词与它的位置；点不在文字上时返回 null
    public static async Task<WordHit?> WordAt(Win32.POINT point, int timeout = 450)
    {
        var result = await Run<Box<WordHit>>(() =>
        {
            var element = automation!.ElementFromPoint(point);
            var pattern = FindTextPattern(element, 4, out var host); if (pattern is null || IsPassword(host)) return null;
            var range = pattern.RangeFromPoint(point); if (range is null) return null;
            range.ExpandToEnclosingUnit(TextUnitWord);
            var raw = range.GetText(80) ?? "";
            var match = Regex.Match(raw, "[A-Za-z]+(?:[-'’][A-Za-z]+)*"); if (!match.Success || match.Length < 2) return null;
            var rects = range.GetBoundingRectangles();
            for (var i = 0; rects is not null && i + 3 < rects.Length; i += 4)
            {
                var box = new Win32.RECT { Left = (int)rects[i], Top = (int)rects[i + 1], Right = (int)(rects[i] + rects[i + 2]), Bottom = (int)(rects[i + 1] + rects[i + 3]) };
                if (point.X >= box.Left - 2 && point.X <= box.Right + 2 && point.Y >= box.Top - 2 && point.Y <= box.Bottom + 2) return new Box<WordHit>(new WordHit(match.Value, box));
            }
            return null;
        }, timeout);
        return result?.Value;
    }

    private sealed record Box<T>(T Value);

    // NamedText 从指定窗口的 UIA 元素读取名称，找不到系统字幕元素时返回 null
    public static Task<string?> NamedText(IntPtr hwnd, string automationId) => Run(() =>
    {
        var visited = 0;
        string? Find(IUIAutomationElement? element, int depth)
        {
            if (element is null || depth > 16 || ++visited > 300) return null;
            if (element.GetCurrentPropertyValue(30011) is string id && id == automationId) return element.GetCurrentPropertyValue(30005) as string;
            for (var child = walker!.GetFirstChildElement(element); child is not null && visited <= 300; child = walker.GetNextSiblingElement(child))
                if (Find(child, depth + 1) is { } name) return name;
            return null;
        }
        return Find(automation!.ElementFromHandle(hwnd), 0);
    }, 450);

    // Locate 自动化测试用：在 hwnd 窗口的文档里查找 text，返回它在屏幕上的位置（物理像素：左,上,宽,高）
    public static Task<string?> Locate(IntPtr hwnd, string text) => Run(() =>
    {
        var visited = 0;
        string? Down(IUIAutomationElement? element, int depth)
        {
            if (element is null || depth > 30 || ++visited > 3000) return null;
            if (element.GetCurrentPattern(TextPatternId) is IUIAutomationTextPattern pattern && pattern.DocumentRange?.FindText(text, false, false) is { } range && range.GetBoundingRectangles() is { Length: >= 4 } rects)
                return $"{(int)rects[0]},{(int)rects[1]},{(int)rects[2]},{(int)rects[3]}";
            for (var child = walker!.GetFirstChildElement(element); child is not null; child = walker.GetNextSiblingElement(child)) if (Down(child, depth + 1) is { } hit) return hit;
            return null;
        }
        return Down(automation!.ElementFromHandle(hwnd), 0);
    }, 15000);

    // Probe 自动化测试用：在 hwnd 窗口里找支持文字接口的元素，读出选区文字，并在选区中点按单词取词；同时调用一遍焦点与坐标取元素，确认接口调用正常
    public static Task<string?> Probe(IntPtr hwnd, string? part = null) => Run(() =>
    {
        var visited = 0;
        IUIAutomationTextPattern? Down(IUIAutomationElement? element, int depth)
        {
            if (element is null || depth > 30 || ++visited > 3000) return null;
            if (element.GetCurrentPattern(TextPatternId) is IUIAutomationTextPattern found && found.GetSelection() is { Length: > 0 } chosen && chosen.GetElement(0).GetText(10).Trim().Length > 0) return found;
            for (var child = walker!.GetFirstChildElement(element); child is not null; child = walker.GetNextSiblingElement(child)) if (Down(child, depth + 1) is { } hit) return hit;
            return null;
        }
        var pattern = Down(automation!.ElementFromHandle(hwnd), 0);
        var focused = automation.GetFocusedElement(); FindTextPattern(focused, 6, out _);
        var under = automation.ElementFromPoint(new Win32.POINT { X = 20, Y = 20 }); FindTextPattern(under, 4, out _);
        if (pattern is null) return $"no-text-pattern visited={visited}";
        var ranges = pattern.GetSelection(); var count = ranges?.Length ?? 0;
        var selectedRange = count > 0 ? ranges!.GetElement(0) : null;
        var selected = selectedRange?.GetText(400) ?? "";
        var partRange = !string.IsNullOrWhiteSpace(part) ? selectedRange?.FindText(part, false, true) : selectedRange;
        var partText = partRange?.GetText(400) ?? "";
        var context = partRange is not null && SelectionEnglish(partText) is { } exact ? SelectionContext(partRange, partText, exact) : "";
        var word = "";
        if (count > 0 && ranges!.GetElement(0).GetBoundingRectangles() is { Length: >= 4 } rects)
        {
            var point = new Win32.POINT { X = (int)(rects[0] + rects[2] * 0.45), Y = (int)(rects[1] + rects[3] / 2) };
            var range = pattern.RangeFromPoint(point); range.ExpandToEnclosingUnit(TextUnitWord);
            word = range.GetText(80).Trim() + $" @{point.X},{point.Y} rects={rects.Length / 4}";
        }
        return $"selection={selected}|word={word}|part={partText}|context={context}";
    }, 15000);

    // FindTextPattern 从 element 起向上找支持文字接口的元素，最多 depth 层
    private static IUIAutomationTextPattern? FindTextPattern(IUIAutomationElement? element, int depth, out IUIAutomationElement? host)
    {
        host = null;
        for (var level = 0; element is not null && level < depth; level++)
        {
            if (element.GetCurrentPattern(TextPatternId) is IUIAutomationTextPattern pattern) { host = element; return pattern; }
            try { element = walker?.GetParentElement(element); } catch { return null; }
        }
        return null;
    }

    private static bool IsPassword(IUIAutomationElement? element) { try { return element?.GetCurrentPropertyValue(IsPasswordPropertyId) is true; } catch { return true; } }

    // —— COM 接口声明：只声明用到的方法，前面的方法用占位保持虚表顺序 ——
    [ComImport, Guid("ff48dba4-60ef-4201-aa87-54103eef594e")] private class CUIAutomation { }

    [ComImport, Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUIAutomation
    {
        void CompareElements(); void CompareRuntimeIds(); void GetRootElement();
        IUIAutomationElement ElementFromHandle(IntPtr hwnd);
        IUIAutomationElement ElementFromPoint(Win32.POINT point);
        IUIAutomationElement GetFocusedElement();
        void GetRootElementBuildCache(); void ElementFromHandleBuildCache(); void ElementFromPointBuildCache(); void GetFocusedElementBuildCache(); void CreateTreeWalker();
        IUIAutomationTreeWalker ControlViewWalker { get; }
    }

    [ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUIAutomationElement
    {
        void SetFocus(); void GetRuntimeId(); void FindFirst(); void FindAll(); void FindFirstBuildCache(); void FindAllBuildCache(); void BuildUpdatedCache();
        [return: MarshalAs(UnmanagedType.Struct)] object GetCurrentPropertyValue(int propertyId);
        void GetCurrentPropertyValueEx(); void GetCachedPropertyValue(); void GetCachedPropertyValueEx(); void GetCurrentPatternAs(); void GetCachedPatternAs();
        [return: MarshalAs(UnmanagedType.IUnknown)] object GetCurrentPattern(int patternId);
    }

    [ComImport, Guid("4042c624-389c-4afc-a630-9df854a541fc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUIAutomationTreeWalker
    {
        IUIAutomationElement GetParentElement(IUIAutomationElement element);
        IUIAutomationElement GetFirstChildElement(IUIAutomationElement element);
        IUIAutomationElement GetLastChildElement(IUIAutomationElement element);
        IUIAutomationElement GetNextSiblingElement(IUIAutomationElement element);
    }

    [ComImport, Guid("32eba289-3583-42c9-9c59-3b6d9a1e9b6a"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUIAutomationTextPattern
    {
        IUIAutomationTextRange RangeFromPoint(Win32.POINT point);
        void RangeFromChild();
        IUIAutomationTextRangeArray GetSelection();
        void GetVisibleRanges();
        IUIAutomationTextRange DocumentRange { get; }
    }

    [ComImport, Guid("ce4ae76a-e717-4c98-81ea-47371d028eb6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUIAutomationTextRangeArray
    {
        int Length { get; }
        IUIAutomationTextRange GetElement(int index);
    }

    [ComImport, Guid("a543cc6a-f4ae-494b-8239-c814481187a8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUIAutomationTextRange
    {
        IUIAutomationTextRange Clone();
        void Compare();
        int CompareEndpoints(int endpoint, IUIAutomationTextRange target, int targetEndpoint);
        void ExpandToEnclosingUnit(int unit);
        void FindAttribute();
        IUIAutomationTextRange FindText([MarshalAs(UnmanagedType.BStr)] string text, [MarshalAs(UnmanagedType.Bool)] bool backward, [MarshalAs(UnmanagedType.Bool)] bool ignoreCase);
        void GetAttributeValue();
        [return: MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_R8)] double[] GetBoundingRectangles();
        void GetEnclosingElement();
        [return: MarshalAs(UnmanagedType.BStr)] string GetText(int maxLength);
        void Move();
        int MoveEndpointByUnit(int endpoint, int unit, int count);
        void MoveEndpointByRange(int endpoint, IUIAutomationTextRange target, int targetEndpoint);
    }
}
