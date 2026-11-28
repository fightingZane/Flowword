import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { hasMeaning, hasSourceSpan } from '../../src/core/learning-view';
import { BRAND_NAME } from '../../src/core/brand';
import { formatBilingualText, formatTranslationText, layoutOcrText, type CaptureDisplayMode, type TranslationUnit } from '../../src/core/ocr-layout';
import { knowledgeKey } from '../../src/core/word-knowledge';
import type { WordbookEntry } from '../../src/core/types';
import type { ContextExpression } from '../../src/services/cloud';
import { requestLearningMessage } from '../../src/services/learning';
import { CaptureBody } from '../../src/ui/CaptureBody';
import { SaveEntryForm } from '../../src/ui/SaveEntryForm';
import { WordLookup } from '../../src/ui/WordLookup';
import { useVocabularyKnowledge } from '../../src/ui/VocabularyFeedback';
import { FlowMark, Icon } from '../../src/ui/Icons';
import { animateEntrance, revealDown } from '../../src/ui/motion';
import '../../src/ui/floating.css';
import '../../src/ui/selection.css';
import '../../src/ui/image-learning.css';

const bridge = (window as any).flowwordDesktop;
interface CardInit { image: string; imageBox: { x: number; y: number; width: number; height: number }; margin: number; width: number; maxHeight: number }

// DesktopCaptureCard 是屏幕框选后的竖长结果卡窗口，无参数，图片在最上方，下面沿用网页划词的原文 / 译文 / 重点表达格式
// 窗口预建复用；识别只在本机进行，联网开启时才把识别文字交给已配置的翻译服务；未钉住时失去焦点自动关闭
export function DesktopCaptureCard() {
  const [init, setInit] = useState<CardInit>();
  const [shown, setShown] = useState(false);
  const [recognizing, setRecognizing] = useState(true);
  const [text, setText] = useState('');
  const [units, setUnits] = useState<TranslationUnit[]>([]);
  const [blockTranslations, setBlockTranslations] = useState<Record<string, string>>({});
  const [failedUnits, setFailedUnits] = useState<Record<string, string>>({});
  const [displayMode, setDisplayMode] = useState<CaptureDisplayMode>('bilingual');
  const [confidence, setConfidence] = useState<number>();
  const [translation, setTranslation] = useState(''); const [translating, setTranslating] = useState(false);
  const [expressions, setExpressions] = useState<ContextExpression[]>([]); const [explaining, setExplaining] = useState(false);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [saved, setSaved] = useState<string[]>([]); const [draft, setDraft] = useState<WordbookEntry | null>(null);
  const [pinned, setPinned] = useState(false); const [lookup, setLookup] = useState('');
  const card = useRef<HTMLElement>(null); const content = useRef<HTMLDivElement>(null);
  const generation = useRef(0); const operation = useRef<AbortController | null>(null);
  const knowledge = useVocabularyKnowledge(Boolean(text), text);

  useEffect(() => bridge.subscribe((event: { card?: CardInit; cardShow?: boolean }) => {
    if (event.card) { setInit(event.card); void start(event.card); }
    if (event.cardShow) setShown(true);
  }), []);
  // 卡片收到内容后告诉主进程可以交接；显示后从图片下沿向下展开，正文依次进入
  useLayoutEffect(() => { if (init && !shown) requestAnimationFrame(() => requestAnimationFrame(() => void bridge.invoke('card:ready').catch(() => {}))); }, [init]);
  useLayoutEffect(() => {
    if (!shown || !card.current || !init) return;
    revealDown(card.current, init.imageBox.height + 16, { duration: 380 });
    if (content.current) animateEntrance(content.current.querySelectorAll(':scope > *, :scope .fw-capture-body > *'), { y: -10 }, { duration: 250, stagger: 35 });
  }, [shown]);
  // 窗口高度跟随卡片内容，最高不超过框选时算好的上限
  useEffect(() => {
    if (!init || !card.current) return;
    const observer = new ResizeObserver(() => { if (card.current) void bridge.invoke('card:resize', card.current.offsetHeight + init.margin * 2).catch(() => {}); });
    observer.observe(card.current); return () => observer.disconnect();
  }, [init]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !draft && !lookup) void bridge.invoke('close'); };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [draft, lookup]);

  // start 识别 value 中的图片并按设置决定是否自动翻译，只在本窗口生命周期内有效
  async function start(value: CardInit) {
    const version = ++generation.current; setRecognizing(true); setError('');
    const config = await bridge.invoke('storage:get').catch(() => ({}));
    const allowed = config['flowword.onlineTranslation.v1'] === true; setOnline(allowed);
    const savedMode = config['flowword.captureDisplay.v1'];
    if (savedMode === 'bilingual' || savedMode === 'original' || savedMode === 'translation') setDisplayMode(savedMode);
    try {
      const result = await bridge.invoke('ocr:card', value.image);
      if (version !== generation.current) return;
      const recognized = String(result?.text ?? '').trim();
      const nextUnits: TranslationUnit[] = Array.isArray(result?.units) && result.units.length ? result.units : layoutOcrText(recognized).units;
      setText(recognized); setUnits(nextUnits); setBlockTranslations({}); setConfidence(result?.confidence); setRecognizing(false);
      if (!recognized) { setError('没有识别到英文文字，可以重新框选'); return; }
      if (allowed && config['flowword.image.settings.v1']?.autoTranslate !== false) void translate(recognized, nextUnits);
    } catch (failure) { if (version === generation.current) { setRecognizing(false); setError(failure instanceof Error ? failure.message : '本地识别失败'); } }
  }
  function chooseDisplayMode(mode: CaptureDisplayMode) {
    setDisplayMode(mode);
    void bridge.invoke('storage:set', { 'flowword.captureDisplay.v1': mode }).catch(() => {});
  }
  // translate 把识别文字交给已配置的翻译服务，长文按编号批量对照翻译；不发送截图
  async function translate(value = text, activeUnits = units) {
    const sentence = value.replace(/\s+/g, ' ').trim(); if (!sentence) return;
    if (!online && !(await bridge.invoke('storage:get'))['flowword.onlineTranslation.v1']) { setError('联网翻译尚未开启，可在设置中开启；截图只在本机识别'); return; }
    setOnline(true); operation.current?.abort(); const controller = new AbortController(); operation.current = controller; const version = ++generation.current;
    setError(''); setTranslating(true); setTranslation(''); setBlockTranslations({}); setFailedUnits({}); setExpressions([]);
    const info = await browser.runtime.sendMessage({ type: 'FLOWWORD_PROVIDER_PUBLIC' }).catch(() => ({}));
    const contextual = info?.mode === 'cloud' || info?.mode === 'codex-cli'; setExplaining(contextual);
    const translatable = activeUnits.filter((u) => u.translatable);
    const translateTask = activeUnits.length >= 2 && translatable.length >= 1
      ? (async () => {
          const batches: TranslationUnit[][] = translatable.length > 6
            ? [translatable.slice(0, 4), ...Array.from({ length: Math.ceil((translatable.length - 4) / 8) }, (_, i) => translatable.slice(4 + i * 8, 12 + i * 8))]
            : [translatable];
          const merged: Record<string, string> = {};
          const failed: Record<string, string> = {};
          for (const batch of batches) {
            try {
              const response = await requestLearningMessage({ type: 'FLOWWORD_TRANSLATE_BLOCKS', units: batch.map((u) => ({ id: u.id, text: u.text })) }, controller.signal);
              if (controller.signal.aborted || version !== generation.current) return;
              if (response?.ok) {
                Object.assign(merged, response.translations ?? {});
                for (const unit of batch) if (!merged[unit.id]) failed[unit.id] = response.failed?.[unit.id] || '这一组翻译失败';
              } else {
                const msg = response?.error || '这一组翻译失败';
                for (const unit of batch) failed[unit.id] = msg;
              }
            } catch (batchError) {
              if (controller.signal.aborted || version !== generation.current) return;
              const msg = batchError instanceof Error ? batchError.message : '这一组翻译失败';
              for (const unit of batch) failed[unit.id] = msg;
            }
            setBlockTranslations({ ...merged });
            setFailedUnits({ ...failed });
            if (Object.keys(merged).length > 0) setTranslation(formatTranslationText(activeUnits, merged));
          }
          if (Object.keys(merged).length === 0) throw new Error(Object.values(failed)[0] || '暂没有有效中文译文');
        })()
      : requestLearningMessage({ type: 'FLOWWORD_TRANSLATE', sentence, context: [] }, controller.signal).then((response) => {
          if (controller.signal.aborted || version !== generation.current) return;
          if (!response?.ok || !hasMeaning(response.translation)) throw new Error(response?.error || '暂没有有效中文译文');
          setTranslation(response.translation);
          if (translatable.length === 1) setBlockTranslations({ [translatable[0]!.id]: response.translation });
        });
    await Promise.all([
      translateTask.catch((failure) => { if (!controller.signal.aborted && version === generation.current) setError(failure instanceof Error ? failure.message : '翻译失败'); }).finally(() => { if (version === generation.current) setTranslating(false); }),
      contextual ? requestLearningMessage({ type: 'FLOWWORD_CONTEXT', sentence, context: [] }, controller.signal).then((response) => {
        if (controller.signal.aborted || version !== generation.current || !response?.ok) return;
        setExpressions((response.expressions ?? []).filter((item: ContextExpression) => hasMeaning(item.meaning) && hasSourceSpan(sentence, item.text)));
      }).catch(() => {}).finally(() => { if (version === generation.current) setExplaining(false); }) : Promise.resolve(),
    ]);
  }
  async function retryUnit(unit: TranslationUnit) {
    const version = generation.current;
    setFailedUnits((prev) => { const next = { ...prev }; delete next[unit.id]; return next; });
    try {
      const response = await requestLearningMessage({ type: 'FLOWWORD_TRANSLATE', sentence: unit.text, context: [] }, new AbortController().signal);
      if (version !== generation.current) return;
      if (!response?.ok || !hasMeaning(response.translation)) throw new Error(response?.error || '补译失败');
      setBlockTranslations((prev) => {
        const next = { ...prev, [unit.id]: response.translation };
        setTranslation(formatTranslationText(units, next));
        return next;
      });
    } catch (failure) {
      if (version === generation.current) setFailedUnits((prev) => ({ ...prev, [unit.id]: failure instanceof Error ? failure.message : '补译失败' }));
    }
  }
  // editText 修改识别结果 value，立即取消旧请求并清掉旧译文，避免旧译文配新原文
  function editText(value: string) { generation.current++; operation.current?.abort(); setText(value); setUnits(layoutOcrText(value).units); setBlockTranslations({}); setFailedUnits({}); setTranslation(''); setExpressions([]); setTranslating(false); setExplaining(false); setSaved([]); }
  // collect 为 value 建收藏草稿，屏幕截图没有网页来源，所以不伪造语境，只加标签
  function collect(value: string, meaning: string, kind: WordbookEntry['kind'], part = '未分类') { const now = Date.now(); setDraft({ id: '', kind, text: value, lemma: value, translation: meaning, partOfSpeech: part, tags: ['屏幕框选'], examTags: [], contexts: [], createdAt: now, updatedAt: now }); }
  // save 保存用户确认后的 entry，成功后标记已加入
  async function save(entry: WordbookEntry) { const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_BOOK_SAVE', entry }); if (!result?.ok) throw new Error(result?.error || '收藏失败'); setSaved((old) => [...old, entry.text]); setDraft(null); flash('已加入单词本'); }
  // flash 短暂显示 message 提示
  function flash(message: string) { setNotice(message); setTimeout(() => setNotice((current) => current === message ? '' : current), 2200); }
  // copy 复制 value 到剪贴板，label 用于提示
  function copy(value: string, label: string) { void navigator.clipboard.writeText(value).then(() => flash(`已复制${label}`)).catch(() => flash('复制失败，请手动选择')); }
  // togglePin 钉住或取消钉住，钉住后失去焦点也不关闭
  function togglePin() { const next = !pinned; setPinned(next); void bridge.invoke('card:pin', next).catch(() => {}); }
  // stateOf 汇总表达状态，只决定颜色
  function stateOf(value: string) { const key = knowledgeKey(value); const feedback = knowledge.snapshot.records.find((record) => record.id === key)?.knowledge; if (feedback === 'unknown') return 'unknown' as const; return feedback === 'known' || knowledge.snapshot.masteredKeys.includes(key) ? 'known' as const : saved.includes(value) ? 'saved' as const : 'new' as const; }

  if (!init) return null;
  const visible = init.imageBox.height + 16;
  return <div className="dk-card-root" style={{ padding: init.margin }}>
    <section ref={card} className="fw-app fw-selection dk-capture-card" data-theme="auto" data-expanded="true" aria-label={`${BRAND_NAME} 框选翻译`} style={{ width: init.width, maxHeight: init.maxHeight, ...(shown ? {} : { clipPath: `inset(0 0 calc(100% - ${visible}px) 0 round 8px)` }) }}>
      <figure className="dk-capture-figure" style={{ height: init.imageBox.height }}>
        <img src={init.image} alt="框选区域截图" draggable={false} style={{ left: init.imageBox.x - 8, width: init.imageBox.width, height: init.imageBox.height }} />
        <div className="dk-card-tools">
          <button type="button" className="fw-icon-button" aria-pressed={pinned} aria-label={pinned ? '取消钉住结果卡' : '钉住结果卡'} title={pinned ? '已钉住，点击外部不会关闭' : '钉住后点击外部不关闭，可同时钉住多张'} onClick={togglePin}><Icon name={pinned ? 'pinned' : 'pin'} size={16} /></button>
          <button type="button" className="fw-icon-button" aria-label="关闭结果卡" onClick={() => void bridge.invoke('close')}><Icon name="close" size={16} /></button>
        </div>
      </figure>
      <div ref={content} className="fw-selection-content">
        {lookup ? <WordLookup initialText={lookup} autoSearch compact onClose={() => setLookup('')} />
          : draft ? <SaveEntryForm key={draft.text} draft={draft} onSave={save} onCancel={() => setDraft(null)} />
          : <CaptureBody text={text} onText={editText} textLabel="识别文字" editorFirst={false} recognizing={recognizing} translation={translation} translating={translating} expressions={expressions} explaining={explaining} saved={saved} stateOf={stateOf} snapshot={knowledge.snapshot} onRefresh={knowledge.refresh} onCollect={collect} onWord={(word) => setLookup(word)} units={units} blockTranslations={blockTranslations} failedUnits={failedUnits} onRetryUnit={(unit) => void retryUnit(unit)} displayMode={displayMode} onDisplayMode={chooseDisplayMode} onCollectUnit={(unit, zh) => collect(unit.text, zh, 'sentence', '句子')} />}
        {!recognizing && !online && !translation && !draft && !lookup && text && <p className="fw-learning-note">联网翻译尚未开启，当前只做本机识别 <button type="button" onClick={() => void bridge.invoke('open', 'settings')}>去设置</button></p>}
        {error && <p role="alert">{error}{text && online && <button type="button" onClick={() => void translate()}>重试翻译</button>}</p>}
        {notice && <p role="status" className="fw-selection-status">{notice}</p>}
      </div>
      {!draft && !lookup && !recognizing && <footer className="fw-selection-footer">
        <div className="fw-selection-result-actions">
          {!translation && <button type="button" className="fw-primary" disabled={translating || !text.trim()} onClick={() => void translate()}><Icon name="translate" size={16} />{translating ? '正在翻译…' : '翻译'}</button>}
          {translation && <button type="button" onClick={() => copy(translation, '译文')}><Icon name="copy" size={16} />复制译文</button>}
          {units.length >= 2 && Object.keys(blockTranslations).length > 0 && <button type="button" onClick={() => copy(formatBilingualText(units, blockTranslations), '对照')}><Icon name="copy" size={16} />复制对照</button>}
          <button type="button" disabled={!text.trim()} onClick={() => copy(text, '原文')}><Icon name="copy" size={16} />复制原文</button>
          <button type="button" disabled={!text.trim() || saved.includes(text)} onClick={() => collect(text, translation, text.split(/\s+/).length <= 4 ? 'phrase' : 'sentence', text.split(/\s+/).length <= 4 ? '未分类' : '句子')}><Icon name="bookmark" size={16} />{saved.includes(text) ? '已收藏' : '收藏'}</button>
          <button type="button" className="fw-icon-button" aria-label="在主面板打开识别文字" title="在主面板打开" disabled={!text.trim()} onClick={() => void bridge.invoke('card:home', text)}><Icon name="external" size={16} /></button>
        </div>
        <p className="fw-selection-muted"><FlowMark size={12} /> 本机 OCR{confidence !== undefined ? ` · 置信度 ${Math.round(confidence)}%` : ''} · 截图不上传</p>
      </footer>}
    </section>
  </div>;
}
