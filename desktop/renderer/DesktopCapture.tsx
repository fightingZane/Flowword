import { useEffect, useRef, useState } from 'react';
import { adjustImageSelection, drawImageSelection, type ImageSelectionHandle } from '../../src/ui/ImageLearningApp';
import type { ImageRect } from '../../src/core/image-capture';
import { flyFrom, reduceMotion } from '../../src/ui/motion';
import { captureCardLayout } from '../../src/core/capture-layout';

const bridge = (window as any).flowwordDesktop;
const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Phase = 'select' | 'adjust' | 'flying';

// DesktopCapture 是常驻复用的屏幕框选层，无参数；默认松手即识别，设置为「Enter 确认」时保留八向调整
// 识别前只在本机裁剪图片，结果交给结果卡窗口；图片沿弧线飞到结果卡顶部后再无缝交接
export function DesktopCapture() {
  const [image, setImage] = useState('');
  const [rect, setRect] = useState<ImageRect>();
  const [phase, setPhase] = useState<Phase>('select');
  const [error, setError] = useState('');
  const [pointer, setPointer] = useState<{ x: number; y: number }>();
  const [flight, setFlight] = useState<{ crop: string; target: ImageRect; card: ImageRect }>();
  const confirmMode = useRef<'release' | 'enter'>('release');
  const gesture = useRef<{ x: number; y: number; rect: ImageRect; handle: ImageSelectionHandle | 'draw' } | undefined>(undefined);
  const working = useRef(false);
  const latest = useRef<{ rect?: ImageRect; phase: Phase; image: string }>({ phase: 'select', image: '' });
  latest.current = { rect, phase, image };
  const ghost = useRef<HTMLImageElement>(null); const silhouette = useRef<HTMLDivElement>(null); const dim = useRef<HTMLDivElement>(null);

  // reset 清空选框与错误，next 为新截图，新一轮框选从头开始
  function reset(next: string) { gesture.current = undefined; working.current = false; setRect(undefined); setPhase('select'); setError(''); setFlight(undefined); setImage((previous) => { if (previous.startsWith('blob:') && previous !== next) URL.revokeObjectURL(previous); return next; }); }
  // present 解码 next 截图并等两帧（隐藏窗口不出帧时最多等 34ms）后通知主进程显示窗口，避免闪出上一张截图
  function present(next: string) { reset(next); const img = new Image(); img.src = next; void img.decode().catch(() => {}).then(() => new Promise<void>((done) => { const timer = setTimeout(done, 34); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); done(); })); })).then(() => void bridge.invoke('capture:ready', true).catch(() => {})); }
  // grab 用缓存的屏幕源取一帧冻结画面，source 含源编号与物理像素尺寸，画面只留在本窗口内存里
  async function grab(source: { id: string; width: number; height: number }) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: source.id, minWidth: source.width, maxWidth: source.width, minHeight: source.height, maxHeight: source.height } } as MediaTrackConstraints });
    try {
      // 优先直接从采集轨道取一帧（不依赖页面出帧，后台窗口也能用），不支持时退回视频元素
      const canvas = document.createElement('canvas'); const context = canvas.getContext('2d')!;
      const Capture = (window as any).ImageCapture;
      const frame: ImageBitmap | undefined = Capture ? await new Capture(stream.getVideoTracks()[0]).grabFrame().catch(() => undefined) : undefined;
      if (frame) { canvas.width = frame.width; canvas.height = frame.height; context.drawImage(frame, 0, 0); frame.close(); }
      else {
        const video = document.createElement('video'); video.muted = true; video.srcObject = stream; await video.play();
        await new Promise<void>((done) => { const timer = setTimeout(done, 400); video.requestVideoFrameCallback(() => { clearTimeout(timer); done(); }); });
        canvas.width = video.videoWidth; canvas.height = video.videoHeight; context.drawImage(video, 0, 0);
      }
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', .94)); if (!blob) throw new Error('取帧失败');
      return URL.createObjectURL(blob);
    } finally { stream.getTracks().forEach((track) => track.stop()); }
  }

  useEffect(() => {
    void bridge.invoke('capture:image').then((value: string) => { if (value) reset(value); }).catch(() => {});
    // 预热：挂载后按真实尺寸空取一帧并立即丢弃，画面不显示也不保留，只为让首次按键不再等采集管线初始化
    void bridge.invoke('capture:warm').then((source?: { id: string; width: number; height: number }) => source && grab(source).then((url) => URL.revokeObjectURL(url))).catch(() => {});
    const stop = bridge.subscribe((event: { screenshot?: string; grab?: { id: string; width: number; height: number }; capture?: { confirm?: 'release' | 'enter' } }) => {
      if (event.capture?.confirm) confirmMode.current = event.capture.confirm;
      if (event.grab) { void Promise.race([grab(event.grab), new Promise<string>((_, reject) => setTimeout(() => reject(new Error('取帧超时')), 1200))]).then(present).catch((failure) => { console.warn('快速取帧失败，改用系统截图', failure); void bridge.invoke('capture:ready', { error: failure instanceof Error ? failure.message : String(failure) }).catch(() => {}); }); return; }
      if (event.screenshot === undefined) return;
      if (event.screenshot) present(event.screenshot); else reset('');
    });
    const key = (event: KeyboardEvent) => {
      const current = latest.current;
      if (event.key === 'Escape') { if (current.phase !== 'flying') void bridge.invoke('close'); return; }
      if (event.key === 'Enter' && current.rect && current.phase !== 'flying') { event.preventDefault(); void finish(current.rect); return; }
      const step = event.shiftKey ? 10 : 1; const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[event.key] && current.rect && current.phase === 'adjust') {
        event.preventDefault(); const [dx, dy] = moves[event.key]!;
        setRect(adjustImageSelection(current.rect, 'move', { x: dx, y: dy }, { width: innerWidth, height: innerHeight }));
      }
    };
    addEventListener('keydown', key);
    return () => { stop(); removeEventListener('keydown', key); };
  }, []);

  // crop 按截图实际像素比例裁剪 area，返回 PNG，供本机 OCR 与结果卡顶部展示
  async function crop(area: ImageRect): Promise<string> {
    const img = new Image(); img.src = latest.current.image; await img.decode();
    const sx = img.width / innerWidth; const sy = img.height / innerHeight;
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(area.width * sx)); canvas.height = Math.max(1, Math.round(area.height * sy));
    canvas.getContext('2d')!.drawImage(img, area.left * sx, area.top * sy, area.width * sx, area.height * sy, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  }

  // finish 确认选区 area：裁剪、请结果卡就位，同时播放图片飞入动画，两者都完成后交接窗口
  async function finish(area: ImageRect) {
    if (working.current || area.width < 12 || area.height < 12) return;
    working.current = true; setPhase('flying'); setError(''); setPointer(undefined);
    try {
      const image = await crop(area);
      const layout = captureCardLayout(area, { width: innerWidth, height: innerHeight });
      const target = { left: layout.card.x + layout.imageBox.x, top: layout.card.y + layout.imageBox.y, width: layout.imageBox.width, height: layout.imageBox.height };
      const opened = bridge.invoke('card:open', { image, card: layout.card, imageBox: layout.imageBox, margin: layout.margin });
      setFlight({ crop: image, target, card: { left: layout.card.x, top: layout.card.y, width: layout.card.width, height: layout.imageBox.height + 16 } });
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
      const duration = reduceMotion() ? 120 : 420;
      const animations = [
        ghost.current && flyFrom(ghost.current, area, { duration }),
        silhouette.current?.animate([{ opacity: 0, transform: 'scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: duration * .8, delay: duration * .2, easing: 'cubic-bezier(0, 0, 0, 1)', fill: 'backwards' }),
        dim.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing: 'linear', fill: 'forwards' }),
      ].filter(Boolean) as Animation[];
      await Promise.all([opened, ...animations.map((animation) => animation.finished.catch(() => {}))]);
      await bridge.invoke('card:handoff');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '识别失败，请重新框选'); setFlight(undefined); setPhase(confirmMode.current === 'enter' ? 'adjust' : 'select'); working.current = false;
    }
  }

  const valid = Boolean(rect && rect.width >= 12 && rect.height >= 12);
  const loupe = pointer && phase !== 'flying' && image ? pointer : undefined;

  return (
    <div
      className="capture"
      data-phase={phase}
      style={{ backgroundImage: image ? `url(${image})` : undefined }}
      onDragStart={(event) => event.preventDefault()}
      onContextMenu={(event) => { event.preventDefault(); if (phase === 'flying') return; if (rect) { setRect(undefined); setPhase('select'); } else void bridge.invoke('close'); }}
      onPointerDown={(event) => {
        if (phase === 'flying' || event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
        event.preventDefault(); // 阻止浏览器原生拖放抢走手柄的指针捕获
        const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset.handle as ImageSelectionHandle | undefined;
        gesture.current = { x: event.clientX, y: event.clientY, rect: rect || { left: event.clientX, top: event.clientY, width: 0, height: 0 }, handle: handle || 'draw' };
        if (!handle) { setRect({ left: event.clientX, top: event.clientY, width: 0, height: 0 }); setPhase('select'); }
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        setPointer({ x: event.clientX, y: event.clientY });
        const start = gesture.current;
        if (!start || event.buttons !== 1) return;
        const viewport = { width: innerWidth, height: innerHeight };
        setRect(start.handle === 'draw' ? drawImageSelection(start, { x: event.clientX, y: event.clientY }, viewport) : adjustImageSelection(start.rect, start.handle, { x: event.clientX - start.x, y: event.clientY - start.y }, viewport));
      }}
      onPointerUp={() => {
        const start = gesture.current; gesture.current = undefined;
        const area = latest.current.rect; if (!start || !area) return;
        if (area.width < 12 || area.height < 12) { if (start.handle === 'draw') setRect(undefined); return; }
        if (confirmMode.current === 'release' && start.handle === 'draw') void finish(area); else setPhase('adjust');
      }}
      onPointerCancel={() => { gesture.current = undefined; }}
      onPointerLeave={() => setPointer(undefined)}
    >
      <div ref={dim} className="capture-dim" data-hidden={Boolean(rect) && phase !== 'flying'} />
      {rect && phase !== 'flying' && (
        <div className="selection" data-handle="move" style={rect}>
          {valid && <span className="dk-capture-size">{Math.round(rect.width)} × {Math.round(rect.height)}</span>}
          {phase === 'adjust' && handles.map((handle) => <span key={handle} className={'capture-handle capture-' + handle} data-handle={handle} aria-label={'调整选区 ' + handle} role="button" />)}
        </div>
      )}
      {loupe && (
        <div className="capture-loupe" aria-hidden="true" style={{ left: Math.min(loupe.x + 22, innerWidth - 140), top: Math.min(loupe.y + 22, innerHeight - 164), backgroundImage: `url(${image})`, backgroundSize: `${innerWidth * 4}px ${innerHeight * 4}px`, backgroundPosition: `${-(loupe.x * 4 - 59)}px ${-(loupe.y * 4 - 49)}px` }}>
          <span>{Math.round(loupe.x * devicePixelRatio)}, {Math.round(loupe.y * devicePixelRatio)}</span>
        </div>
      )}
      {flight && <>
        <div ref={silhouette} className="fw-app dk-fly-card" data-theme="auto" style={flight.card} />
        <img ref={ghost} className="dk-fly-image" src={flight.crop} alt="" style={flight.target} />
      </>}
      {phase !== 'flying' && (
        <aside className="dk-capture-hud">
          <span className={`dk-capture-hint ${error ? 'is-error' : ''}`}>
            {error ? error : phase === 'adjust' ? <>拖动或方向键微调 · <kbd className="dk-kbd">Enter</kbd> 识别翻译 · 右键重选 · <kbd className="dk-kbd">Esc</kbd> 取消</> : confirmMode.current === 'release' ? <>拖动框选文字，松手即翻译 · 右键或 <kbd className="dk-kbd">Esc</kbd> 取消</> : <>拖动框选 · 八向调整 · <kbd className="dk-kbd">Enter</kbd> 确认 · <kbd className="dk-kbd">Esc</kbd> 取消</>}
          </span>
          <div className="dk-capture-actions">
            {phase === 'adjust' && <button type="button" className="dk-btn dk-btn-primary" disabled={!valid} onClick={() => rect && void finish(rect)}>识别选区</button>}
            {rect && <button type="button" className="dk-btn dk-btn-secondary" onClick={() => { setRect(undefined); setPhase('select'); setError(''); }}>重新框选</button>}
            <button type="button" className="dk-btn dk-btn-ghost" onClick={() => void bridge.invoke('close')}>取消</button>
          </div>
        </aside>
      )}
    </div>
  );
}
