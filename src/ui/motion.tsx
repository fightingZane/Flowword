import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

// 时长与曲线对照 WinUI：83 / 167 / 250 / 333ms，进入用减速曲线，离开用加速曲线
const DECELERATE = 'cubic-bezier(0,0,0,1)';
const ACCELERATE = 'cubic-bezier(1,0,1,1)';
// reducedMotion 读取系统「动画效果」开关，无参数，关闭时所有脚本动效直接跳过
function reducedMotion(): boolean { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return true; } }
// canAnimate 判断元素能否播放脚本动效，element 缺少动画接口或系统关闭动画时返回假
function canAnimate(element: Element | null | undefined): element is HTMLElement { return Boolean(element && typeof element.animate === 'function' && !reducedMotion()); }

// pickerOpen 判断按键是否应先交给展开的下拉框，target 为事件目标，旧浏览器没有自绘下拉框时返回假
export function pickerOpen(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const select = target.closest('select'); if (!select) return false;
  try { return select.matches(':open'); } catch { return false; }
}

// useSelectionIndicator 让选中条从旧项滑到新项，host 为导航容器，selected 变化时播放，axis 为滑动方向，size 为选中条长度
// 选中条是各项的伪元素，先向目标拉伸再收拢，与 NavigationView 一致，不改变布局与焦点
export function useSelectionIndicator(host: RefObject<HTMLElement | null>, selected: unknown, axis: 'x' | 'y', pseudo: '::before' | '::after' = '::before', size = 16) {
  const previous = useRef<{ center: number } | null>(null);
  useLayoutEffect(() => {
    const item = host.current?.querySelector<HTMLElement>('[aria-pressed="true"],[aria-current="page"]');
    if (!item) { previous.current = null; return; }
    const box = item.getBoundingClientRect(); const base = host.current!.getBoundingClientRect();
    const center = axis === 'y' ? box.top + box.height / 2 - base.top + host.current!.scrollTop : box.left + box.width / 2 - base.left + host.current!.scrollLeft;
    const from = previous.current; previous.current = { center };
    if (!from || Math.abs(from.center - center) < 1 || !canAnimate(item)) return;
    const delta = from.center - center; const distance = Math.abs(delta);
    const frame = (shift: number, length: number) => axis === 'y' ? { transform: `translateY(calc(-50% + ${shift}px))`, height: `${length}px` } : { transform: `translateX(calc(-50% + ${shift}px))`, width: `${length}px` };
    try {
      item.animate([{ ...frame(delta, size), easing: 'cubic-bezier(.9,.1,1,.2)' }, { ...frame(delta / 2, distance + size), offset: .33, easing: 'cubic-bezier(.1,.9,.2,1)' }, frame(0, size)], { duration: 500, pseudoElement: pseudo });
    } catch { /* 不支持伪元素动画时直接显示最终位置 */ }
  }, [selected]);
}

// animateEntrance 播放内容进入，elements 按顺序错开 33ms，from 为起始位移，只用于已挂载节点
export function animateEntrance(elements: Iterable<Element>, from: { x?: number; y?: number }, options: { duration?: number; stagger?: number } = {}) {
  let index = 0;
  for (const element of elements) {
    if (!canAnimate(element)) return;
    element.animate([{ opacity: 0, transform: `translate(${from.x ?? 0}px, ${from.y ?? 0}px)` }, { opacity: 1, transform: 'none' }], { duration: options.duration ?? 300, delay: Math.min(index++, 8) * (options.stagger ?? 0), easing: DECELERATE, fill: 'backwards' });
  }
}

// useEntrance 在 key 变化后播放容器子项的进入动效，host 为容器，skipFirst 为真时首次挂载不播放
export function useEntrance(host: RefObject<HTMLElement | null>, key: unknown, from: { x?: number; y?: number }, options: { duration?: number; stagger?: number; skipFirst?: boolean; select?: string } = {}) {
  const first = useRef(true);
  useLayoutEffect(() => {
    const initial = first.current; first.current = false;
    if (initial && options.skipFirst || !host.current) return;
    animateEntrance(options.select ? host.current.querySelectorAll(options.select) : host.current.children, from, options);
  }, [key]);
}

// useSlide 按切换方向横向滑入新页，host 为容器，index 为当前页序号，select 限定参与的子项
export function useSlide(host: RefObject<HTMLElement | null>, index: number, select?: string) {
  const previous = useRef(index);
  useLayoutEffect(() => {
    const before = previous.current; previous.current = index;
    if (before === index || !host.current) return;
    animateEntrance(select ? host.current.querySelectorAll(select) : host.current.children, { x: index > before ? 36 : -36 }, { duration: 300 });
  }, [index]);
}

// useListMotion 让列表增删与排序平滑过渡，host 为列表，ids 为当前顺序的键，子项需带 data-key
// 已有项滑到新位置，新增项淡入上移，删除项留下残影淡出，首次加载错开进入
export function useListMotion(host: RefObject<HTMLElement | null>, ids: string[]) {
  const boxes = useRef<Map<string, { x: number; y: number }> | null>(null);
  // measure 记录各项相对容器的位置，list 为列表，布局偏移不受滚动和动画影响
  const measure = (list: HTMLElement) => new Map([...list.querySelectorAll<HTMLElement>(':scope > [data-key]')].map((item) => [item.dataset.key!, { x: item.offsetLeft, y: item.offsetTop }]));
  const observed = useRef<{ list: HTMLElement; observer: ResizeObserver } | null>(null);
  useEffect(() => () => observed.current?.observer.disconnect(), []);
  useLayoutEffect(() => {
    const list = host.current;
    if (!list) { boxes.current = null; return; }
    if (observed.current?.list !== list) { observed.current?.observer.disconnect(); const observer = new ResizeObserver(() => { boxes.current = measure(list); }); observer.observe(list); observed.current = { list, observer }; }
    const items = [...list.querySelectorAll<HTMLElement>(':scope > [data-key]')]; const before = boxes.current;
    boxes.current = measure(list);
    if (!items.length || reducedMotion()) return;
    const kept = before ? items.filter((item) => before.has(item.dataset.key!)) : [];
    if (!before || !kept.length) { animateEntrance(items, { y: 20 }, { stagger: 33 }); return; }
    for (const item of items) {
      const old = before.get(item.dataset.key!); const now = boxes.current.get(item.dataset.key!)!;
      if (!old) { animateEntrance([item], { y: 12 }); continue; }
      const x = old.x - now.x; const y = old.y - now.y;
      if (Math.abs(x) > 1 || Math.abs(y) > 1) item.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], { duration: 300, easing: DECELERATE });
    }
  }, [ids.join('\n')]);
}

const sheets = new WeakMap<Node, CSSStyleSheet>();
// sheetFor 收集节点所在文档或 ShadowRoot 的样式，root 为根节点，结果缓存，供离场残影使用
function sheetFor(root: Node): CSSStyleSheet {
  const cached = sheets.get(root); if (cached) return cached;
  const text = root instanceof ShadowRoot ? [...root.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n')
    : [...document.styleSheets].map((sheet) => { try { return [...sheet.cssRules].map((rule) => rule.cssText).join('\n'); } catch { return ''; } }).join('\n');
  const sheet = new CSSStyleSheet(); sheet.replaceSync(text); sheets.set(root, sheet); return sheet;
}

// leaveGhost 在元素移除前复制一份只读残影播放离场，element 为即将移除的浮层，kind 决定离场方式
// 残影放在封闭 ShadowRoot 中，不接收操作、不进入读屏与页面查询，内嵌设置页不会被重新加载
export function leaveGhost(element: HTMLElement, kind: 'flyout' | 'dialog' = 'flyout') {
  try {
    if (!canAnimate(element) || !element.isConnected || document.hidden) return;
    const box = element.getBoundingClientRect(); if (!box.width || !box.height) return;
    const root = element.getRootNode(); const home = root instanceof ShadowRoot ? root.querySelector('body') ?? root : document.body;
    const copy = element.cloneNode(true) as HTMLElement; copy.removeAttribute('id');
    copy.querySelectorAll('iframe,script,video,audio').forEach((node) => node.remove());
    const sources = element.querySelectorAll<HTMLInputElement>('input,textarea,select'); copy.querySelectorAll<HTMLInputElement>('input,textarea,select').forEach((field, index) => { field.value = sources[index]?.value ?? ''; field.removeAttribute('name'); });
    let tree = copy; let parent = element.parentElement;
    // 只保留主题祖先的外壳，去掉它们自身的背景与布局，让残影沿用同一组颜色
    while (parent && parent !== home) { if (parent.classList.contains('fw-app')) { const shell = parent.cloneNode(false) as HTMLElement; shell.style.cssText += ';position:static!important;display:contents!important;background:none!important'; shell.append(tree); tree = shell; } parent = parent.parentElement; }
    const host = document.createElement('div'); host.setAttribute('aria-hidden', 'true'); host.setAttribute('inert', '');
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;overflow:visible';
    const shadow = host.attachShadow({ mode: 'closed' }); shadow.adoptedStyleSheets = [sheetFor(root)]; shadow.append(tree); home.append(host);
    const scrolled = '.fw-body,.fw-selection-content,.book-editor,.dk-dialog'; const tops = [...element.querySelectorAll(scrolled)].map((node) => node.scrollTop); [...copy.querySelectorAll(scrolled)].forEach((node, index) => { node.scrollTop = tops[index] ?? 0; });
    if (element.scrollTop) copy.scrollTop = element.scrollTop;
    copy.style.animation = 'none';
    const surface = kind === 'dialog' ? copy.firstElementChild as HTMLElement | null : null; if (surface) { surface.style.animation = 'none'; surface.animate([{ transform: 'none' }, { transform: 'scale(1.05)' }], { duration: 167, easing: ACCELERATE, fill: 'forwards' }); }
    const done = copy.animate(kind === 'dialog' ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-4px)' }], { duration: kind === 'dialog' ? 133 : 120, easing: 'linear', fill: 'forwards' });
    const clear = () => host.remove(); done.onfinish = clear; done.oncancel = clear; setTimeout(clear, 400);
  } catch { /* 离场动效失败不影响关闭 */ }
}

// ExitMotion 放在浮层内部即可获得离场动效，kind 与浮层类型对应，自身不显示内容
export function ExitMotion({ kind = 'flyout' }: { kind?: 'flyout' | 'dialog' }) {
  const anchor = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => () => { const surface = anchor.current?.parentElement; if (surface) leaveGhost(surface, kind); }, []);
  return <span ref={anchor} hidden />;
}

// reduceMotion 读取系统是否要求减少动态效果，无参数，动画工具据此退化为淡入
export function reduceMotion(): boolean { return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches; }

// flyFrom 让元素从起点矩形沿弧线飞到当前位置，from 为起点在视口中的矩形，用于框选图片飞入结果卡等共享元素过渡
export function flyFrom(element: HTMLElement, from: { left: number; top: number; width: number; height: number }, options: { duration?: number; arc?: number } = {}) {
  if (reduceMotion()) return element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 167 });
  const to = element.getBoundingClientRect(); if (!to.width || !to.height) return undefined;
  const sx = from.width / to.width; const sy = from.height / to.height; const dx = from.left - to.left; const dy = from.top - to.top; const arc = options.arc ?? -18;
  return element.animate([
    { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
    { transformOrigin: '0 0', transform: `translate(${dx * .42}px, ${dy * .42 + arc}px) scale(${(sx + 1) / 2}, ${(sy + 1) / 2})`, offset: .55 },
    { transformOrigin: '0 0', transform: 'none' },
  ], { duration: options.duration ?? 420, easing: 'cubic-bezier(.2, .8, .2, 1)' });
}

// revealDown 让卡片从顶部 visible 像素高度向下展开，element 为卡片，用于结果卡从图片下沿长出
export function revealDown(element: HTMLElement, visible: number, options: { duration?: number; delay?: number; radius?: number } = {}) {
  if (reduceMotion()) return element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 167 });
  const hidden = Math.max(0, element.offsetHeight - visible); const round = `round ${options.radius ?? 8}px`;
  return element.animate([{ clipPath: `inset(0 0 ${hidden}px 0 ${round})` }, { clipPath: `inset(0 0 0 0 ${round})` }], { duration: options.duration ?? 380, delay: options.delay ?? 0, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' });
}

// ProgressRing 是 WinUI 不确定进度环，size 为边长，弧长随旋转伸缩
export function ProgressRing({ size = 20 }: { size?: number }) {
  return <svg className="fw-spinner" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" pathLength="100" /></svg>;
}
