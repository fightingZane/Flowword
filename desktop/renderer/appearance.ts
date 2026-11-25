const bridge = (window as any).flowwordDesktop;
interface Appearance { accent: string; dark: boolean; mica: boolean }
const channels = (hex: string) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
const luminance = (hex: string) => { const [r, g, b] = channels(hex).map((value) => { const unit = value / 255; return unit <= .04045 ? unit / 12.92 : ((unit + .055) / 1.055) ** 2.4; }) as [number, number, number]; return .2126 * r + .7152 * g + .0722 * b; };
const contrast = (left: string, right: string) => { const a = luminance(left); const b = luminance(right); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); };
// shade 把系统强调色向 target 靠近，直到与 surface 达到 minimum 对比，明暗两侧与系统强调色的 Dark1、Light2 接近
function shade(accent: string, target: string, surface: string, minimum: number): string {
  const from = channels(accent); const to = channels(target);
  for (let step = 0; step <= 20; step++) {
    const mixed = '#' + from.map((value, index) => Math.round(value + (to[index]! - value) * step / 20).toString(16).padStart(2, '0')).join('');
    if (contrast(mixed, surface) >= minimum) return mixed;
  }
  return target;
}

// apply 把系统强调色与窗口材质写到根节点，value 来自主进程，只影响主面板与设置
function apply(value: Appearance) {
  const root = document.documentElement; const dark = value.dark;
  const accent = shade(value.accent, dark ? '#ffffff' : '#000000', dark ? '#2b2b2b' : '#f3f3f3', dark ? 7 : 5.4);
  root.style.setProperty('--sys-accent', accent);
  root.style.setProperty('--sys-on-accent', contrast(accent, '#ffffff') >= 4.5 ? '#ffffff' : '#000000');
  root.dataset.material = value.mica ? 'mica' : 'solid';
}

// followSystemAppearance 同步系统明暗、强调色与云母材质，无参数，主面板与设置启动时调用一次
export function followSystemAppearance(): void {
  void bridge.invoke('appearance').then(apply).catch(() => {});
  bridge.subscribe((event: { appearance?: Appearance }) => { if (event.appearance) apply(event.appearance); });
}

// followTitleBar 让窗口按钮颜色跟随界面主题，target 为主题所在元素，用于自带主题的词本与 PDF 窗口
export function followTitleBar(target: () => Element | null): () => void {
  let last = '';
  // sync 读取主题文字色并通知主进程，无参数，颜色未变化时不重复发送
  const sync = () => {
    const element = target(); if (!element) return;
    const parts = getComputedStyle(element).color.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
    const color = '#' + parts.map((part) => Math.round(part).toString(16).padStart(2, '0')).join('');
    if (/^#[0-9a-f]{6}$/i.test(color) && color !== last) { last = color; void bridge.invoke('titlebar', color).catch(() => {}); }
  };
  const observer = new MutationObserver(() => requestAnimationFrame(sync));
  observer.observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['data-theme', 'data-book-theme'], childList: true });
  sync(); return () => observer.disconnect();
}
