using Microsoft.UI.Xaml.Controls;

namespace FlowWord.UI.Pages;

// AppPage 是主窗口各页面的基类：页面实例缓存复用，每次切到该页时调用 Shown 并带上参数（如要查的词）
internal abstract class AppPage : Page
{
    public virtual void Shown(object? parameter) { }
}
