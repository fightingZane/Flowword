import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { Theme, HoverPanelConfig } from '../core/types';
import { hoverWordAt, type HoverWord } from '../core/hover-word';
import { WordLookup } from './WordLookup';
import { hoverPanelGeometry, sanitizeHoverPanel } from '../core/hover-panel';
import { ExitMotion } from './motion';
// HoverLookup 在已授权页面按明确开关采样鼠标停留，enabled为联网授权，blocked避免覆盖框选或设置面板
// 仅真实鼠标移动可启动消抖，换词离开滚动切页即卸载旧查询，插件内部操作保留当前词
export function HoverLookup({ enabled, blocked, theme, fontSize, pageUrl, panel, modifier }: { enabled: boolean; blocked: boolean; theme: Theme; fontSize: number; pageUrl: string; panel?: HoverPanelConfig; modifier?: 'shift' }) {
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
      if (modifier === 'shift' && !event.shiftKey) { clear(); return; }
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
    const release = (event: KeyboardEvent) => { if (event.isTrusted && modifier === 'shift' && !event.shiftKey) clear(); };
    // outside 仅页面外部按下或滚动时关闭，插件内部发音和复制不应卸载气泡
    const outside = (event: Event) => { if (!event.composedPath().some((node) => node instanceof Element && node.tagName === 'FLOWWORD-SELECTION-UI')) clear(); };
    document.addEventListener('pointermove', move, true); document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', key); window.addEventListener('scroll', outside, true); window.addEventListener('blur', clear); window.addEventListener('pagehide', clear); window.addEventListener('resize', clear); document.addEventListener('visibilitychange', clear);
    window.addEventListener('keyup', release, true);
    return () => { clearTimeout(timer); clearTimeout(leaveTimer); document.removeEventListener('pointermove', move, true); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key); window.removeEventListener('keyup', release, true); window.removeEventListener('scroll', outside, true); window.removeEventListener('blur', clear); window.removeEventListener('pagehide', clear); window.removeEventListener('resize', clear); document.removeEventListener('visibilitychange', clear); };
  }, [enabled, blocked, pageUrl, modifier]);
  if (!word || !enabled || blocked) return null;
  const geometry = hoverPanelGeometry(word.rect, { width: innerWidth, height: innerHeight }, panel); const placement = sanitizeHoverPanel(panel).placement;
  // 高度随内容伸缩，设置里的高度是上限；靠下放置或在词上方弹出时以底边对齐，居中时以中线对齐，避免短词条留下大片空白
  const bottomAnchored = placement.startsWith('bottom') || placement === 'follow' && geometry.top < word.rect.top;
  const position: React.CSSProperties = { left: geometry.left, width: geometry.width, maxHeight: geometry.maxHeight, ...(bottomAnchored ? { bottom: innerHeight - geometry.top - geometry.height } : placement === 'center' ? { top: innerHeight / 2, translate: '0 -50%' } : { top: geometry.top }) };
  return <section ref={root} className="fw-app fw-hover-lookup" data-theme={theme} aria-label="FloWord 悬浮查词" role="dialog" style={{ ...position, '--fw-font': `${Math.max(16, fontSize)}px` } as React.CSSProperties}><WordLookup key={word.text} initialText={word.text} autoSearch compact dictionaryOnly onClose={() => { active.current = ''; setWord(null); }} /><ExitMotion /></section>;
}
