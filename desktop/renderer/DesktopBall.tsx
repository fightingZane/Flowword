import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { FlowMark, Icon } from '../../src/ui/Icons';
import { animateEntrance } from '../../src/ui/motion';
import '../../src/ui/floating.css';

const bridge = (window as any).flowwordDesktop;
type Layout = { expanded: boolean; side?: 'left' | 'right'; offset?: number };

// DesktopBall 是桌面常驻悬浮球，无参数：整个球都可拖动（移动超过 4px 才算拖动），松手吸边并弹性回位
// 悬停约 0.3 秒展开快捷菜单，移开收起；可锁定位置；左键打开主面板，右键打开设置；角标显示今日待复习数
export function DesktopBall() {
  const [layout, setLayout] = useState<Layout>({ expanded: false });
  const [locked, setLocked] = useState(false); const [snap, setSnap] = useState(true);
  const [dragging, setDragging] = useState(false); const [due, setDue] = useState(0);
  const gesture = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined); const menu = useRef<HTMLDivElement>(null);
  const frame = useRef(0); const pending = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    void bridge.invoke('ball:state').then((state: { locked: boolean; snap: boolean }) => { setLocked(state.locked); setSnap(state.snap); }).catch(() => {});
    // refresh 读取今日待复习数，失败时保持上次数字
    const refresh = () => void browser.runtime.sendMessage({ type: 'FLOWWORD_REVIEW_SUMMARY' }).then((summary: { ok?: boolean; count?: number }) => { if (summary?.ok) setDue(summary.count ?? 0); }).catch(() => {});
    refresh(); const timer = setInterval(refresh, 300000);
    const stop = bridge.subscribe((event: { message?: { type?: string } }) => { if (event.message?.type === 'FLOWWORD_BOOK_CHANGED') refresh(); });
    return () => { clearInterval(timer); stop(); };
  }, []);
  // 菜单展开时各项从球一侧依次滑入
  useEffect(() => { if (layout.expanded && menu.current) animateEntrance(menu.current.querySelectorAll('button'), { x: layout.side === 'left' ? 16 : -16 }, { duration: 250, stagger: 28 }); }, [layout.expanded]);

  // expand 请求主进程展开或收起菜单，open 为目标状态，拖动中不展开
  function expand(open: boolean) { void bridge.invoke('ball:expand', open).then((next: Layout | undefined) => setLayout(next ?? { expanded: false })).catch(() => {}); }
  // schedule 悬停或移开后延时切换菜单，避免光标掠过时闪烁
  function schedule(open: boolean, delay: number) { clearTimeout(hover.current); hover.current = setTimeout(() => { if (!gesture.current?.moved) expand(open); }, delay); }
  // run 收起菜单后执行 action，框选前先收起以免菜单进入截图
  function run(action: () => Promise<unknown>) { clearTimeout(hover.current); setLayout({ expanded: false }); void bridge.invoke('ball:expand', false).then(action).catch(() => {}); }
  // toggleLock 锁定或解锁球的位置
  function toggleLock() { void bridge.invoke('ball:menu', { locked: !locked }).then((state: { locked: boolean }) => setLocked(state.locked)).catch(() => {}); }

  const side = layout.side ?? 'right';
  const ballStyle = layout.expanded ? { position: 'absolute' as const, top: layout.offset ?? 0, [side === 'left' ? 'right' : 'left']: 0 } : undefined;
  return (
    <div className="dk-ball-wrap" data-expanded={layout.expanded} data-side={side} onMouseEnter={() => schedule(true, 300)} onMouseLeave={() => { if (!gesture.current) schedule(false, 380); }}>
      <div className="dk-ball-slot" style={ballStyle}>
        <button
          type="button"
          className="dk-ball-orb"
          data-dragging={dragging}
          data-locked={locked}
          aria-label="打开 FloWord 主面板"
          title={locked ? '左键打开主面板 · 右键设置 · 位置已锁定' : '左键打开主面板 · 右键设置 · 拖动移动'}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.removeAttribute('data-hover');
            gesture.current = { x: event.screenX, y: event.screenY, left: window.screenX + (layout.expanded && side === 'left' ? innerWidth - 68 : 0), top: window.screenY + (layout.offset ?? 0), moved: false };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const start = gesture.current;
            if (!start) {
              const rect = event.currentTarget.getBoundingClientRect();
              const nx = Math.max(-1, Math.min(1, (event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2 || 1)));
              const ny = Math.max(-1, Math.min(1, (event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2 || 1)));
              const style = event.currentTarget.style;
              style.setProperty('--fw-tilt-x', `${(nx * 4).toFixed(2)}px`);
              style.setProperty('--fw-tilt-y', `${(ny * 4).toFixed(2)}px`);
              style.setProperty('--fw-tilt-rx', `${(-ny * 14).toFixed(2)}deg`);
              style.setProperty('--fw-tilt-ry', `${(nx * 14).toFixed(2)}deg`);
              style.setProperty('--fw-tilt-gx', `${(nx * 1.4).toFixed(2)}px`);
              style.setProperty('--fw-tilt-gy', `${(ny * 1.4).toFixed(2)}px`);
              style.setProperty('--fw-spot-x', `${(50 + nx * 36).toFixed(1)}%`);
              style.setProperty('--fw-spot-y', `${(50 + ny * 36).toFixed(1)}%`);
              event.currentTarget.setAttribute('data-hover', 'true');
              return;
            }
            if (locked) return;
            const dx = event.screenX - start.x; const dy = event.screenY - start.y;
            if (!start.moved && Math.hypot(dx, dy) < 4) return;
            if (!start.moved) { start.moved = true; setDragging(true); clearTimeout(hover.current); if (layout.expanded) setLayout({ expanded: false }); }
            pending.current = { x: start.left + dx, y: start.top + dy };
            if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; if (pending.current) void bridge.invoke('ball:move', pending.current).catch(() => {}); });
          }}
          onPointerLeave={(event) => {
            event.currentTarget.removeAttribute('data-hover');
            const style = event.currentTarget.style;
            for (const prop of ['--fw-tilt-x', '--fw-tilt-y', '--fw-tilt-rx', '--fw-tilt-ry', '--fw-tilt-gx', '--fw-tilt-gy', '--fw-spot-x', '--fw-spot-y']) style.removeProperty(prop);
          }}
          onPointerUp={(event) => {
            const start = gesture.current; gesture.current = null; setDragging(false);
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
            if (start?.moved) { cancelAnimationFrame(frame.current); frame.current = 0; const last = pending.current; pending.current = null; void (last ? bridge.invoke('ball:move', last) : Promise.resolve()).then(() => bridge.invoke('ball:drop')).catch(() => {}); return; }
            if (start) run(() => bridge.invoke('open', 'home'));
          }}
          onPointerCancel={() => { gesture.current = null; setDragging(false); }}
          onContextMenu={(event) => { event.preventDefault(); run(() => bridge.invoke('open', 'settings')); }}
        >
          <FlowMark variant="ball" size={48} />
          <span className="fw-ball-spot" aria-hidden="true" />
          {due > 0 && <span className="dk-ball-badge" aria-label={`今日待复习 ${due} 个`}>{due > 99 ? '99+' : due}</span>}
          {locked && <span className="dk-ball-lock" aria-hidden="true"><Icon name="key" size={10} /></span>}
        </button>
      </div>
      {layout.expanded && (
        <div ref={menu} className="dk-ball-menu fw-app" data-theme="auto" role="menu" aria-label="FloWord 快捷菜单" style={{ top: Math.max(0, (layout.offset ?? 0) - 4), [side === 'left' ? 'left' : 'right']: 0 }}>
          <button type="button" role="menuitem" onClick={() => run(() => bridge.invoke('capture'))}><Icon name="crop" size={16} />框选翻译</button>
          <button type="button" role="menuitem" onClick={() => run(() => bridge.invoke('open', 'home'))}><Icon name="search" size={16} />查词与翻译</button>
          <button type="button" role="menuitem" onClick={() => run(() => bridge.invoke('open', 'wordbook'))}><Icon name="book" size={16} />单词本</button>
          <button type="button" role="menuitem" onClick={() => run(() => bridge.invoke('open', { mode: 'wordbook', review: true }))}><Icon name="review" size={16} />复习{due > 0 && <em>{due}</em>}</button>
          <button type="button" role="menuitem" onClick={() => run(() => bridge.invoke('open', 'settings'))}><Icon name="settings" size={16} />设置</button>
          <hr />
          <button type="button" role="menuitemcheckbox" aria-checked={locked} onClick={toggleLock}><Icon name={locked ? 'pinned' : 'pin'} size={16} />{locked ? '已锁定位置' : '锁定位置'}</button>
          <button type="button" role="menuitemcheckbox" aria-checked={snap} onClick={() => void bridge.invoke('ball:menu', { snap: !snap }).then((state: { snap: boolean }) => setSnap(state.snap)).catch(() => {})}><Icon name="layers" size={16} />{snap ? '松手吸边' : '自由停放'}</button>
        </div>
      )}
    </div>
  );
}
