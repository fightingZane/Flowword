import { useEffect, useRef, useState } from 'react';
import type { Theme, HoverPanelConfig } from '../core/types';
import { hoverWordAt, type HoverWord } from '../core/hover-word';
import { WordLookup } from './WordLookup';
import { hoverPanelGeometry } from '../core/hover-panel';
// HoverLookup 在已授权页面按明确开关采样鼠标停留，enabled为联网授权，blocked避免覆盖框选或设置面板
// 仅真实鼠标移动可启动消抖，换词离开滚动切页即卸载旧查询，插件内部操作保留当前词
export function HoverLookup({ enabled, blocked, theme, fontSize, pageUrl, panel }: { enabled: boolean; blocked: boolean; theme: Theme; fontSize: number; pageUrl: string; panel?: HoverPanelConfig }) {
  const [word, setWord] = useState<HoverWord | null>(null); const active = useRef(''); const root = useRef<HTMLElement>(null);
  useEffect(() => {
    active.current = ''; setWord(null); if (!enabled || blocked) return;
    let timer: ReturnType<typeof setTimeout> | undefined; let leaveTimer: ReturnType<typeof setTimeout> | undefined;
    let lastPoint: { x: number; y: number } | null = null;
    // clear 停止停留计时和当前词查询，无参数，WordLookup卸载负责取消后台订阅
    const clear = () => { clearTimeout(timer); clearTimeout(leaveTimer); lastPoint = null; active.current = ''; setWord(null); };
    // move 校验真实鼠标event，先防抖记录坐标并在停留180ms后做一次词命中检测，避免移动期间高频强制回流
    const move = (event: PointerEvent) => {
      if (!event.isTrusted || event.buttons || event.pointerType && event.pointerType !== 'mouse') return;
      if (event.composedPath().some((node) => node instanceof Element && node.tagName === 'FLOWWORD-SELECTION-UI')) { clearTimeout(timer); clearTimeout(leaveTimer); lastPoint = null; return; }
      const selection = getSelection(); if (selection && !selection.isCollapsed) { clear(); return; }
      lastPoint = { x: event.clientX, y: event.clientY };
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.hidden || !lastPoint) return;
        const currentSelection = getSelection();
        if (currentSelection && !currentSelection.isCollapsed) { clear(); return; }
        const next = hoverWordAt(document, lastPoint.x, lastPoint.y);
        if (!next) {
          if (active.current) { clearTimeout(leaveTimer); leaveTimer = setTimeout(clear, 270); }
          return;
        }
        clearTimeout(leaveTimer);
        if (active.current === next.text) return;
        active.current = next.text;
        setWord(next);
      }, 180);
    };
    // key 允许Esc立即关闭，无参数之外只读取键名，不采样编辑内容
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') clear(); };
    // outside 仅页面外部按下或滚动时关闭，插件内部发音和复制不应卸载气泡
    const outside = (event: Event) => { if (!event.composedPath().some((node) => node instanceof Element && node.tagName === 'FLOWWORD-SELECTION-UI')) clear(); };
    document.addEventListener('pointermove', move, true); document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', key); window.addEventListener('scroll', outside, true); window.addEventListener('blur', clear); window.addEventListener('pagehide', clear); window.addEventListener('resize', clear); document.addEventListener('visibilitychange', clear);
    return () => { clearTimeout(timer); clearTimeout(leaveTimer); document.removeEventListener('pointermove', move, true); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key); window.removeEventListener('scroll', outside, true); window.removeEventListener('blur', clear); window.removeEventListener('pagehide', clear); window.removeEventListener('resize', clear); document.removeEventListener('visibilitychange', clear); };
  }, [enabled, blocked, pageUrl]);
  if (!word || !enabled || blocked) return null;
  const position = hoverPanelGeometry(word.rect, { width: innerWidth, height: innerHeight }, panel);
  return <section ref={root} className="fw-app fw-hover-lookup" data-theme={theme} aria-label="FlowWord 悬浮查词" role="dialog" style={{ boxSizing: 'border-box', position: 'fixed', zIndex: 2147483647, ...position, overflow: 'auto', background: 'var(--fw-paper)', color: 'var(--fw-ink)', border: '1px solid var(--fw-line)', borderRadius: 14, boxShadow: 'var(--fw-shadow)', padding: 16, fontSize: Math.max(16, fontSize) }}><WordLookup key={word.text} initialText={word.text} autoSearch compact dictionaryOnly onClose={() => { active.current = ''; setWord(null); }} /></section>;
}
