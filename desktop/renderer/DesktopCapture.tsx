import { useEffect, useRef, useState } from 'react';
import { adjustImageSelection, drawImageSelection, type ImageSelectionHandle } from '../../src/ui/ImageLearningApp';
import type { ImageRect } from '../../src/core/image-capture';

const bridge = (window as any).flowwordDesktop;
const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;

// DesktopCapture 管理本地屏幕框选，无参数，复用原八向调整规则，确认后才发送本机OCR
export function DesktopCapture() {
  const [image, setImage] = useState('');
  const [rect, setRect] = useState<ImageRect>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const gesture = useRef<{ x: number; y: number; rect: ImageRect; handle: ImageSelectionHandle | 'draw' } | undefined>(undefined);
  const recognizing = useRef(false);
  const confirm = useRef<() => void>(() => {});

  useEffect(() => {
    void bridge.invoke('capture:image').then(setImage);
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void bridge.invoke('close');
      else if (event.key === 'Enter') {
        event.preventDefault();
        confirm.current();
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  // recognize 根据rect与截图实际像素比例裁剪，无参数，重复确认只识别一次
  async function recognize() {
    if (!rect || rect.width < 12 || rect.height < 12 || recognizing.current) return;
    recognizing.current = true;
    setBusy(true);
    setError('');
    try {
      const img = new Image();
      img.src = image;
      await img.decode();
      const sx = img.width / innerWidth;
      const sy = img.height / innerHeight;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(rect.width * sx);
      canvas.height = Math.round(rect.height * sy);
      canvas.getContext('2d')!.drawImage(img, rect.left * sx, rect.top * sy, rect.width * sx, rect.height * sy, 0, 0, canvas.width, canvas.height);
      await bridge.invoke('ocr', canvas.toDataURL());
      await bridge.invoke('close');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '识别失败');
      setBusy(false);
      recognizing.current = false;
    }
  }
  confirm.current = () => void recognize();

  const valid = Boolean(rect && rect.width >= 12 && rect.height >= 12);

  return (
    <div
      className="capture"
      style={{ backgroundImage: `url(${image})` }}
      onDragStart={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (busy || (event.target as HTMLElement).closest('button')) return;
        event.preventDefault(); // 阻止浏览器原生拖放抢走手柄的指针捕获
        const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset.handle as ImageSelectionHandle | undefined;
        gesture.current = { x: event.clientX, y: event.clientY, rect: rect || { left: event.clientX, top: event.clientY, width: 0, height: 0 }, handle: handle || 'draw' };
        if (!handle) setRect({ left: event.clientX, top: event.clientY, width: 0, height: 0 });
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = gesture.current;
        if (!start || event.buttons !== 1) return;
        const viewport = { width: innerWidth, height: innerHeight };
        setRect(
          start.handle === 'draw'
            ? drawImageSelection(start, { x: event.clientX, y: event.clientY }, viewport)
            : adjustImageSelection(start.rect, start.handle, { x: event.clientX - start.x, y: event.clientY - start.y }, viewport),
        );
      }}
      onPointerUp={() => {
        gesture.current = undefined;
      }}
      onPointerCancel={() => {
        gesture.current = undefined;
      }}
    >
      {rect && (
        <div className="selection" data-handle="move" style={rect}>
          {valid && (
            <span className="dk-capture-size">
              {Math.round(rect.width)} × {Math.round(rect.height)}
            </span>
          )}
          {handles.map((handle) => (
            <span
              key={handle}
              className={'capture-handle capture-' + handle}
              data-handle={handle}
              aria-label={'调整选区 ' + handle}
              role="button"
            />
          ))}
        </div>
      )}

      <aside className="dk-capture-hud">
        <span className={`dk-capture-hint ${error ? 'is-error' : ''}`}>
          {error ? error : busy ? '正在本地 OCR 识别…' : <>拖动框选 · 八向调整 · <kbd className="dk-kbd">Enter</kbd> 确认 · <kbd className="dk-kbd">Esc</kbd> 取消</>}
        </span>
        <div className="dk-capture-actions">
          <button type="button" className="dk-btn dk-btn-primary" disabled={busy || !valid} onClick={() => void recognize()}>
            识别选区
          </button>
          <button
            type="button"
            className="dk-btn dk-btn-secondary"
            disabled={busy}
            onClick={() => {
              setRect(undefined);
              setError('');
            }}
          >
            重新框选
          </button>
          <button type="button" className="dk-btn dk-btn-ghost" onClick={() => void bridge.invoke('close')}>
            取消
          </button>
        </div>
      </aside>
    </div>
  );
}
