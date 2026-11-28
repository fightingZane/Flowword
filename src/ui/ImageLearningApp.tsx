import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { IMAGE_LIMITS, imageRect, sameImageViewport, type ImageRect, type ImageViewport } from '../core/image-capture';
import { formatBilingualText, formatTranslationText, layoutOcrText, type CaptureDisplayMode, type TranslationUnit } from '../core/ocr-layout';
import { hasMeaning, hasSourceSpan } from '../core/learning-view';
import type { Theme, WordbookEntry } from '../core/types';
import type { ContextExpression } from '../services/cloud';
import { requestLearningMessage } from '../services/learning';
import { SaveEntryForm } from './SaveEntryForm';
import { EmbeddedSettings } from './EmbeddedSettings';
import { FlowMark, Icon } from './Icons';
import { CaptureBody } from './CaptureBody';
import { useVocabularyKnowledge } from './VocabularyFeedback';
import { knowledgeKey } from '../core/word-knowledge';
import { captureCardLayout } from '../core/capture-layout';
import { flyFrom } from './motion';

export interface ImageCaptureRequest { requestId: string; url: string; title: string; expires: number }
type ImagePhase = 'selecting' | 'adjusting' | 'snapshotting' | 'recognizing' | 'ready' | 'error';
export type ImageSelectionHandle = 'move' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
const SELECTION_HANDLES = [['nw', '左上角'], ['n', '上边'], ['ne', '右上角'], ['e', '右边'], ['se', '右下角'], ['s', '下边'], ['sw', '左下角'], ['w', '左边']] as const;

// drawImageSelection 计算两点框选，first为按下位置，last为当前指针，viewport限制可见范围
// 拖动超出窗口时只停在视口边缘，允许反向拖动，松手后仍由imageRect做最小尺寸校验
export function drawImageSelection(first: { x: number; y: number }, last: { x: number; y: number }, viewport: { width: number; height: number }): ImageRect {
  const x = Math.max(0, Math.min(viewport.width, first.x)); const y = Math.max(0, Math.min(viewport.height, first.y));
  const endX = Math.max(0, Math.min(viewport.width, last.x)); const endY = Math.max(0, Math.min(viewport.height, last.y));
  return { left: Math.min(x, endX), top: Math.min(y, endY), width: Math.abs(endX - x), height: Math.abs(endY - y) };
}

// adjustImageSelection 移动或调整选框，rect为手势开始框，handle指定八向手柄或整体移动
// delta是本次手势总位移，viewport约束窗口范围，边界交叉时保留至少12像素而不反转选框
export function adjustImageSelection(rect: ImageRect, handle: ImageSelectionHandle, delta: { x: number; y: number }, viewport: { width: number; height: number }): ImageRect {
  if (handle === 'move') return { ...rect, left: Math.max(0, Math.min(viewport.width - rect.width, rect.left + delta.x)), top: Math.max(0, Math.min(viewport.height - rect.height, rect.top + delta.y)) };
  let left = rect.left; let right = rect.left + rect.width; let top = rect.top; let bottom = rect.top + rect.height;
  if (handle.includes('w')) left = Math.max(0, Math.min(right - IMAGE_LIMITS.minimumSide, rect.left + delta.x));
  if (handle.includes('e')) right = Math.min(viewport.width, Math.max(left + IMAGE_LIMITS.minimumSide, right + delta.x));
  if (handle.includes('n')) top = Math.max(0, Math.min(bottom - IMAGE_LIMITS.minimumSide, rect.top + delta.y));
  if (handle.includes('s')) bottom = Math.min(viewport.height, Math.max(top + IMAGE_LIMITS.minimumSide, bottom + delta.y));
  return { left, top, width: right - left, height: bottom - top };
}

// ImageLearningApp 提供用户框选和图片文字气泡，request固定本次页面来源，偏好由独立入口读取
// onClose取消本次OCR与翻译，不保留截图，识别结果可手动修正后再用现有服务翻译
export function ImageLearningApp({ request, onClose, autoTranslate, online, fontSize = 18, theme = 'auto' }: { request: ImageCaptureRequest; onClose(): void; autoTranslate: boolean; online: boolean; fontSize?: number; theme?: Theme }) {
  const [phase, setPhase] = useState<ImagePhase>('selecting'); const [rect, setRect] = useState<ImageRect | null>(null); const [text, setText] = useState('');
  const [units, setUnits] = useState<TranslationUnit[]>([]); const [blockTranslations, setBlockTranslations] = useState<Record<string, string>>({}); const [failedUnits, setFailedUnits] = useState<Record<string, string>>({});
  const [displayMode, setDisplayMode] = useState<CaptureDisplayMode>('bilingual');
  const [translation, setTranslation] = useState(''); const [expressions, setExpressions] = useState<ContextExpression[]>([]); const [translating, setTranslating] = useState(false); const [explaining, setExplaining] = useState(false);
  const [error, setError] = useState(''); const [confidence, setConfidence] = useState<number>(); const [draft, setDraft] = useState<WordbookEntry | null>(null); const [notice, setNotice] = useState(''); const [saved, setSaved] = useState<string[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false); const [preview, setPreview] = useState(''); const anchor = useRef<ImageRect | null>(null); const previewRef = useRef<HTMLImageElement>(null);
  const knowledge = useVocabularyKnowledge(phase === 'ready', text);
  const [position, setPosition] = useState<{ left: number; top: number; width?: number }>({ left: Math.max(12, innerWidth - 500), top: 60 });
  const gesture = useRef<{ pointerId: number; x: number; y: number; handle: ImageSelectionHandle | 'draw'; rect: ImageRect | null } | null>(null);
  const selectionViewport = useRef<ImageViewport | null>(null); const rectRef = useRef(rect); rectRef.current = rect; const phaseRef = useRef(phase); phaseRef.current = phase;
  const confirmRef = useRef<() => void>(() => {}); const overlayRef = useRef<HTMLDivElement | null>(null); const capturing = useRef(false);
  const operation = useRef<AbortController | null>(null); const generation = useRef(0); const currentText = useRef(''); const currentUnits = useRef<TranslationUnit[]>([]);
  const displayFont = Math.max(18, fontSize);
  const moving = useRef<{ x: number; y: number; left: number; top: number; width?: number } | null>(null);
  useEffect(() => {
    void browser.storage.local.get('flowword.captureDisplay.v1').then((stored) => {
      const savedMode = stored['flowword.captureDisplay.v1'];
      if (savedMode === 'bilingual' || savedMode === 'original' || savedMode === 'translation') setDisplayMode(savedMode);
    }).catch(() => {});
  }, []);
  function chooseDisplayMode(mode: CaptureDisplayMode) {
    setDisplayMode(mode);
    void browser.storage.local.set({ 'flowword.captureDisplay.v1': mode }).catch(() => {});
  }
  // close 关闭当前图片气泡，无参数，通知后台终止本次OCR，旧网络结果不再更新本卡
  function close() { generation.current++; operation.current?.abort(); void browser.runtime.sendMessage({ type: 'FLOWWORD_IMAGE_CANCEL', requestId: request.requestId }).catch(() => {}); onClose(); }
  useEffect(() => {
    // keyboard 只处理当前图片操作的Esc，event为真实浏览器按键，不覆盖普通输入快捷键
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      else if (event.isTrusted && event.key === 'Enter' && phaseRef.current === 'adjusting' && !event.composedPath().some((node) => node instanceof Element && node.matches('button,input,textarea,select'))) { event.preventDefault(); event.stopPropagation(); confirmRef.current(); }
    };
    // stale 检查页面是否已离开，避免固定气泡把旧图片文本收藏到新页面
    const stale = () => { if (location.href !== request.url || document.hidden) close(); };
    // message 只接受后台对本request的截图完成或取消通知，不接收图片字节
    const message = (value: { type?: string; requestId?: string }, sender: { id?: string; tab?: unknown }) => {
      if (sender.id !== browser.runtime.id || sender.tab || value.requestId !== request.requestId) return;
      if (value.type === 'FLOWWORD_IMAGE_PROGRESS') setPhase('recognizing');
      if (value.type === 'FLOWWORD_IMAGE_CLOSE') { generation.current++; operation.current?.abort(); onClose(); }
    };
    const timer = setInterval(stale, 250); const expiry = setTimeout(() => { if (['selecting', 'adjusting'].includes(phaseRef.current)) close(); }, Math.max(1, request.expires - Date.now()));
    document.addEventListener('keydown', keyboard, true); window.addEventListener('pagehide', close); document.addEventListener('visibilitychange', stale); browser.runtime.onMessage.addListener(message);
    return () => { generation.current++; operation.current?.abort(); clearInterval(timer); clearTimeout(expiry); document.removeEventListener('keydown', keyboard, true); window.removeEventListener('pagehide', close); document.removeEventListener('visibilitychange', stale); browser.runtime.onMessage.removeListener(message); };
  }, [request.requestId]);
  useEffect(() => { if (phase === 'selecting' || phase === 'adjusting') overlayRef.current?.focus({ preventScroll: true }); }, [phase]);
  // translate 把value识别文字交给现有翻译服务，task限定整段或表达；多块长文按编号批量对照翻译，首屏优先
  async function translate(value = currentText.current, task: 'translate' | 'context' = 'translate', activeUnits = currentUnits.current) {
    if (location.href !== request.url) { close(); return; }
    if (!online) { setError('请先在总设置中开启联网翻译，截图仍只在本机识别'); return; }
    const sentence = value.replace(/\s+/g, ' ').trim(); if (!sentence || sentence.length > IMAGE_LIMITS.text) return;
    operation.current?.abort(); operation.current = new AbortController(); const signal = operation.current.signal; const version = ++generation.current;
    setError(''); if (task === 'translate') { setTranslating(true); setExplaining(false); setBlockTranslations({}); setFailedUnits({}); } else { setExplaining(true); setTranslating(false); }
    try {
      const translatable = activeUnits.filter((u) => u.translatable);
      if (task === 'translate' && activeUnits.length >= 2 && translatable.length >= 1) {
        const batches: TranslationUnit[][] = translatable.length > 6
          ? [translatable.slice(0, 4), ...Array.from({ length: Math.ceil((translatable.length - 4) / 8) }, (_, i) => translatable.slice(4 + i * 8, 12 + i * 8))]
          : [translatable];
        const merged: Record<string, string> = {};
        const failed: Record<string, string> = {};
        for (const batch of batches) {
          try {
            const response = await requestLearningMessage({ type: 'FLOWWORD_TRANSLATE_BLOCKS', units: batch.map((u) => ({ id: u.id, text: u.text })) }, signal);
            if (signal.aborted || version !== generation.current || location.href !== request.url) return;
            if (response?.ok) {
              Object.assign(merged, response.translations ?? {});
              for (const unit of batch) {
                if (!merged[unit.id]) failed[unit.id] = response.failed?.[unit.id] || '这一组翻译失败';
              }
            } else {
              const msg = response?.error || '这一组翻译失败';
              for (const unit of batch) failed[unit.id] = msg;
            }
          } catch (batchError) {
            if (signal.aborted || version !== generation.current) return;
            const msg = batchError instanceof Error ? batchError.message : '这一组翻译失败';
            for (const unit of batch) failed[unit.id] = msg;
          }
          setBlockTranslations({ ...merged });
          setFailedUnits({ ...failed });
          if (Object.keys(merged).length > 0) setTranslation(formatTranslationText(activeUnits, merged));
        }
        if (Object.keys(merged).length === 0) setError(Object.values(failed)[0] || '图片文字翻译失败');
        return;
      }
      const response = await requestLearningMessage({ type: task === 'translate' ? 'FLOWWORD_TRANSLATE' : 'FLOWWORD_CONTEXT', sentence, context: [] }, signal);
      if (signal.aborted || version !== generation.current || location.href !== request.url) return;
      if (!response?.ok) throw new Error(response?.error || '图片文字翻译失败');
      if (task === 'translate') {
        if (!hasMeaning(response.translation)) throw new Error('暂没有有效中文译文');
        setTranslation(response.translation);
        if (translatable.length === 1) setBlockTranslations({ [translatable[0]!.id]: response.translation });
      }
      else setExpressions((response.expressions ?? []).filter((item: ContextExpression) => hasMeaning(item.meaning) && hasSourceSpan(sentence, item.text)));
    } catch (failure) { if (!signal.aborted && version === generation.current) setError(failure instanceof Error ? failure.message : '翻译失败'); }
    finally { if (version === generation.current) { setTranslating(false); setExplaining(false); } }
  }
  // beginSelection 开始真实指针手势，handle区分绘制、移动和八个调节方向
  // 只接受可信左键，保存最初视口供确认时复核，页面合成事件不能替用户截图
  function beginSelection(event: React.PointerEvent, handle: ImageSelectionHandle | 'draw') {
    if (!event.nativeEvent.isTrusted || event.button !== 0 || capturing.current || gesture.current) return;
    event.preventDefault(); event.stopPropagation();
    if (handle === 'draw') {
      selectionViewport.current = { width: innerWidth, height: innerHeight, scrollX, scrollY, scale: visualViewport?.scale ?? 1 };
      setPhase('selecting'); setRect(null); setError('');
    } else if (!rectRef.current) return;
    gesture.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, handle, rect: rectRef.current };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  // selectionArea 计算gesture本次手势的完整结果，point是当前指针，不积累逐帧误差
  function selectionArea(point: { x: number; y: number }): ImageRect | null {
    const active = gesture.current; if (!active) return null;
    const viewport = { width: innerWidth, height: innerHeight };
    return active.handle === 'draw' ? drawImageSelection({ x: active.x, y: active.y }, point, viewport)
      : active.rect ? adjustImageSelection(active.rect, active.handle, { x: point.x - active.x, y: point.y - active.y }, viewport) : null;
  }
  // moveSelection 更新event真实指针位置对应的预览，仅改变矩形，不截图也不请求OCR
  function moveSelection(event: React.PointerEvent) {
    if (!event.nativeEvent.isTrusted || event.pointerId !== gesture.current?.pointerId) return;
    const area = selectionArea({ x: event.clientX, y: event.clientY }); if (area) setRect(area);
  }
  // finishSelection 松手后保留可调整选框，event只用于完成本次真实手势，不执行截图
  function finishSelection(event: React.PointerEvent) {
    if (!event.nativeEvent.isTrusted || event.pointerId !== gesture.current?.pointerId) return;
    event.preventDefault(); event.stopPropagation(); const area = selectionArea({ x: event.clientX, y: event.clientY }); gesture.current = null;
    try { if (!area || !selectionViewport.current) return; imageRect(area, selectionViewport.current); setRect(area); setPhase('adjusting'); setError(''); }
    catch (failure) { setRect(null); setPhase('selecting'); setError(failure instanceof Error ? failure.message : '框选过小，请重新拖动'); }
  }
  // restartSelection 清除尚未提交的矩形，无参数，用户可重新拖动，不触发截图或网络
  function restartSelection() { gesture.current = null; selectionViewport.current = null; setRect(null); setPhase('selecting'); setError(''); overlayRef.current?.focus(); }
  // confirmSelection 确认用户已经调好的矩形，无参数，仅真实按钮或Enter调用
  // 对比最初视口防止滚动错裁，隐藏覆盖层后才发截图请求，旧安全路由仍在后台独立复核
  async function confirmSelection() {
    if (phaseRef.current !== 'adjusting' || !rectRef.current || !selectionViewport.current || capturing.current) return;
    const viewport = selectionViewport.current; let area: ImageRect;
    try {
      if (!sameImageViewport(viewport, { width: innerWidth, height: innerHeight, scrollX, scrollY, scale: visualViewport?.scale ?? 1 })) throw new Error('页面位置或视口已变化，请重新框选');
      area = imageRect(rectRef.current, viewport);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '请重新框选'); return; }
    capturing.current = true; const version = ++generation.current; setPhase('snapshotting'); setError(''); setPreview('');
    anchor.current = rectRef.current; const layout = captureCardLayout(rectRef.current, { width: innerWidth, height: innerHeight }); setPosition({ left: layout.card.x, top: layout.card.y, width: layout.card.width });   // 每次框选后宽度按选区适配，仍可拖右下角改大小
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    if (version !== generation.current || location.href !== request.url) return;
    try {
      const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_IMAGE_CAPTURE', requestId: request.requestId, rect: area, viewport });
      if (version !== generation.current || location.href !== request.url) return;
      if (!response?.ok || typeof response.text !== 'string' || response.url !== request.url) throw new Error(response?.error || '本地图片识别失败');
      const nextUnits: TranslationUnit[] = Array.isArray(response.units) && response.units.length ? response.units : layoutOcrText(response.text).units;
      currentText.current = response.text; currentUnits.current = nextUnits;
      setText(response.text); setUnits(nextUnits); setBlockTranslations({}); setConfidence(response.confidence); setPreview(typeof response.preview === 'string' ? response.preview : ''); setPhase('ready');
      if (autoTranslate && online) void translate(response.text, 'translate', nextUnits);
    } catch (failure) { if (version === generation.current) { setPhase('error'); setError(failure instanceof Error ? failure.message : '图片识别失败'); } }
    finally { capturing.current = false; }
  }
  confirmRef.current = () => { void confirmSelection(); };
  // 预览图出现时让它从原选区位置沿弧线飞到卡片顶部，与桌面框选的过渡一致
  useLayoutEffect(() => { if (preview && previewRef.current && anchor.current) { const from = anchor.current; anchor.current = null; const img = previewRef.current; void img.decode().catch(() => {}).then(() => flyFrom(img, from, { duration: 420 })); } }, [preview]);
  // stateOf 汇总表达在本机的掌握状态，value 为表达原文，只决定颜色
  function stateOf(value: string) { const key = knowledgeKey(value); const feedback = knowledge.snapshot.records.find((record) => record.id === key)?.knowledge; if (feedback === 'unknown') return 'unknown' as const; return feedback === 'known' || knowledge.snapshot.masteredKeys.includes(key) ? 'known' as const : saved.includes(value) ? 'saved' as const : 'new' as const; }
  // retryUnit 对单个失败的组单独补译，不影响已译好的其他组
  async function retryUnit(unit: TranslationUnit) {
    if (location.href !== request.url || !online) return;
    const version = generation.current;
    setFailedUnits((prev) => { const next = { ...prev }; delete next[unit.id]; return next; });
    try {
      const response = await requestLearningMessage({ type: 'FLOWWORD_TRANSLATE', sentence: unit.text, context: [] }, new AbortController().signal);
      if (version !== generation.current || location.href !== request.url) return;
      if (!response?.ok || !hasMeaning(response.translation)) throw new Error(response?.error || '补译失败');
      setBlockTranslations((prev) => {
        const next = { ...prev, [unit.id]: response.translation };
        setTranslation(formatTranslationText(currentUnits.current, next));
        return next;
      });
    } catch (failure) {
      if (version === generation.current) setFailedUnits((prev) => ({ ...prev, [unit.id]: failure instanceof Error ? failure.message : '补译失败' }));
    }
  }
  // editText 修改value本地OCR结果，立即取消旧翻译并清除关联收藏状态，避免把旧译文配给新原文
  function editText(value: string) { generation.current++; operation.current?.abort(); const nextUnits = layoutOcrText(value).units; currentText.current = value; currentUnits.current = nextUnits; setText(value); setUnits(nextUnits); setBlockTranslations({}); setFailedUnits({}); setTranslation(''); setExpressions([]); setDraft(null); setSaved([]); setTranslating(false); setExplaining(false); }
  // collect 创建textValue对应收藏草稿，meaning为用户已看到的有效中文义，类型可由表单调整
  // 来源是当前网页的图片OCR，超过两千字符的上下文仅保留包含目标词的真实识别文字窗口
  function collect(textValue: string, meaning: string, kind: WordbookEntry['kind'], part = '未分类', unitContext?: string) {
    if (location.href !== request.url) { close(); return; }
    const raw = unitContext ?? currentText.current; const index = Math.max(0, raw.toLowerCase().indexOf(textValue.toLowerCase())); const begin = Math.max(0, Math.min(index - 500, raw.length - 2000)); const sentence = raw.length <= 2000 ? raw : raw.slice(begin, begin + 2000);
    const now = Date.now(); setDraft({ id: '', kind, text: textValue, lemma: textValue, translation: meaning, partOfSpeech: part, examTags: [], tags: ['图片OCR'], createdAt: now, updatedAt: now,
      contexts: [{ source: { kind: 'web' }, url: request.url, title: request.title, sentence, ...(sentence.length <= 2000 && (unitContext ? meaning : translation) ? { translation: unitContext ? meaning : translation } : {}) }] });
  }
  // save 保存用户确认后的entry，不再截图或调用模型，后台确认成功后才标记已加入
  async function save(entry: WordbookEntry) { const version = generation.current; if (location.href !== request.url) throw new Error('页面已切换，请重新框选'); const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_BOOK_SAVE', entry }); if (!result?.ok) throw new Error(result?.error || '收藏失败'); if (version === generation.current) { setSaved((old) => [...old, entry.text]); setDraft(null); setNotice('已加入单词本'); } }
  if (phase === 'snapshotting') return null;
  if (phase === 'selecting' || phase === 'adjusting') return <div ref={overlayRef} className="fw-app fw-image-overlay" data-theme={theme} style={{ fontSize: displayFont }} tabIndex={-1} role="dialog" aria-modal="true" aria-label="图片文字框选" onPointerDown={(event) => { if (!(event.target as Element).closest('.fw-image-toolbar')) beginSelection(event, 'draw'); }} onPointerMove={moveSelection} onPointerUp={finishSelection} onPointerCancel={() => { gesture.current = null; }}>
    <div className="fw-image-instructions">{phase === 'adjusting' ? '拖动选框移动 · 拖动边角调整 · Enter 识别 · Esc 取消' : '拖动框选图片文字 · 截图仅在确认后于本机处理 · Esc 取消'}{error && <p role="status">{error}</p>}</div>
    {rect && <div className="fw-image-area" data-adjustable={phase === 'adjusting'} aria-label="已选择图片区域" style={rect} onPointerDown={(event) => beginSelection(event, 'move')}>
      {phase === 'adjusting' && SELECTION_HANDLES.map(([handle, label]) => <button type="button" key={handle} className="fw-image-handle" data-handle={handle} aria-label={`调整框选 ${label}`} onPointerDown={(event) => beginSelection(event, handle)} />)}
    </div>}
    {rect && <div className="fw-image-dimensions" style={{ left: Math.max(10, Math.min(rect.left, innerWidth - 190)), top: Math.max(10, rect.top - 42) }}>{Math.round(rect.width)} × {Math.round(rect.height)} px</div>}
    {phase === 'adjusting' && rect && <div className="fw-image-toolbar" aria-label="图片框选操作" style={{ left: Math.max(12, Math.min(rect.left + rect.width - 420, innerWidth - 432)), top: Math.max(12, Math.min(rect.top + rect.height + 14, innerHeight - (innerWidth < 500 ? 120 : 72))) }} onPointerDown={(event) => event.stopPropagation()}>
      <button type="button" className="fw-image-confirm" onClick={(event) => { if (event.nativeEvent.isTrusted) void confirmSelection(); }}>识别翻译</button><button type="button" onClick={restartSelection}>重新框选</button><button type="button" onClick={close}>取消</button>
    </div>}
  </div>;
  return <section className="fw-app fw-selection fw-image-result" data-theme={theme} data-expanded="true" aria-label="FloWord 图片翻译" style={{ ...position, height: settingsOpen ? Math.min(640, innerHeight - position.top - 12) : undefined, maxHeight: Math.max(180, innerHeight - position.top - 12), resize: 'both', overflow: 'hidden', minWidth: 240, minHeight: 180, fontSize: displayFont, '--fw-font': `${displayFont}px` } as React.CSSProperties}>
    <header data-draggable="true" onPointerDown={(event) => { if ((event.target as Element).closest('button')) return; moving.current = { x: event.clientX, y: event.clientY, ...position }; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={(event) => { const move = moving.current; if (move) setPosition({ left: Math.max(12, Math.min(innerWidth - 240, move.left + event.clientX - move.x)), top: Math.max(12, Math.min(innerHeight - 100, move.top + event.clientY - move.y)), width: move.width }); }} onPointerUp={() => { moving.current = null; }}>
      <span className="fw-selection-brand"><FlowMark size={18} /></span><strong>图片翻译</strong><span className="fw-selection-actions"><button type="button" onClick={() => setSettingsOpen((value) => !value)}>{settingsOpen ? '返回翻译' : '设置'}</button><button type="button" className="fw-icon-button" onClick={close} aria-label="关闭图片翻译"><Icon name="close" size={18} /></button></span>
    </header><div className="fw-selection-content">
      {settingsOpen && <EmbeddedSettings view="image" />}
      {!settingsOpen && preview && <figure className="fw-capture-figure"><img ref={previewRef} src={preview} alt="框选区域截图" draggable={false} /></figure>}
      {phase === 'recognizing' && <CaptureBody recognizing text="" onText={() => {}} translation="" translating={false} expressions={[]} explaining={false} saved={saved} stateOf={stateOf} snapshot={knowledge.snapshot} onRefresh={knowledge.refresh} onCollect={() => {}} />}
      {phase === 'ready' && !draft && !settingsOpen && <>
        <CaptureBody text={text} onText={editText} textLabel="图片识别文字" translation={translation} translating={translating} expressions={expressions} explaining={explaining} saved={saved} stateOf={stateOf} snapshot={knowledge.snapshot} onRefresh={knowledge.refresh} onCollect={(value, meaning, kind, part) => collect(value, meaning, kind, part)} units={units} blockTranslations={blockTranslations} failedUnits={failedUnits} onRetryUnit={(unit) => void retryUnit(unit)} displayMode={displayMode} onDisplayMode={chooseDisplayMode} onCollectUnit={(unit, zh) => collect(unit.text, zh, 'sentence', '句子', unit.text)} />
        <div className="fw-selection-result-actions"><button className="fw-selection-primary" type="button" disabled={translating || !text.trim()} onClick={() => void translate()}>{translating ? '正在翻译' : translation ? '重试翻译' : '翻译文字'}</button><button type="button" disabled={explaining || !text.trim()} onClick={() => void translate(undefined, 'context')}>{explaining ? '正在释义' : '词语释义'}</button><button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setNotice('已复制识别文字')).catch(() => setNotice('复制失败，请手动选择'))}><Icon name="copy" size={16} />复制原文</button>{translation && <button type="button" onClick={() => void navigator.clipboard.writeText(translation).then(() => setNotice('已复制译文')).catch(() => setNotice('复制失败，请手动选择'))}><Icon name="copy" size={16} />复制译文</button>}{units.length >= 2 && Object.keys(blockTranslations).length > 0 && <button type="button" onClick={() => void navigator.clipboard.writeText(formatBilingualText(units, blockTranslations)).then(() => setNotice('已复制对照')).catch(() => setNotice('复制失败，请手动选择'))}><Icon name="copy" size={16} />复制对照</button>}{translation && <button type="button" disabled={saved.includes(text) || text.length > 2000} onClick={() => collect(text, translation, 'sentence')}><Icon name="bookmark" size={16} />{saved.includes(text) ? '已加入' : '收藏这段文字'}</button>}</div>
        {text.length > 2000 && <p className="fw-selection-muted">整段收藏最多两千字符，可先精简识别文字再收藏</p>}
        <p className="fw-selection-muted">本地 OCR{confidence !== undefined ? ` · 识别置信度 ${Math.round(confidence)}%` : ''} · 请核对专有名词和小字</p>
      </>}
      {draft && !settingsOpen && <SaveEntryForm draft={draft} onSave={save} onCancel={() => setDraft(null)} />}
      {error && <p role="alert">{error}</p>}{notice && <p role="status" className="fw-selection-status">{notice}</p>}
    </div>
  </section>;
}
