import { useRef, useState } from 'react';
import { IMAGE_LIMITS } from '../core/image-capture';
import type { CaptureDisplayMode, TranslationUnit } from '../core/ocr-layout';
import type { KnowledgeSnapshot } from '../core/word-knowledge';
import type { ContextExpression } from '../services/cloud';
import { ExpressionCard } from './ExpressionCard';
import { MarkedSentence } from './MarkedSentence';

type MarkState = 'new' | 'saved' | 'known' | 'unknown';

const DISPLAY_MODES: ReadonlyArray<{ value: CaptureDisplayMode; label: string }> = [
  { value: 'bilingual', label: '对照' },
  { value: 'original', label: '仅原文' },
  { value: 'translation', label: '仅译文' },
];

// CaptureBody 是桌面框选结果卡与扩展图片翻译卡共用的正文：支持按块保留格式（标题、列表缩进、代码行）与段落对照视图
// 单组短句沿用「上原文、下译文」；多组长文默认对照，可切换「对照 / 仅原文 / 仅译文」并按组收藏
export function CaptureBody({ text, onText, textLabel = '图片识别文字', editorFirst = true, recognizing, translation, translating, expressions, explaining, saved, stateOf, snapshot, onRefresh, onCollect, onWord, units, blockTranslations, failedUnits, onRetryUnit, displayMode = 'bilingual', onDisplayMode, onCollectUnit }: {
  text: string; onText(value: string): void; textLabel?: string; editorFirst?: boolean; recognizing?: boolean;
  translation: string; translating: boolean; expressions: ContextExpression[]; explaining: boolean;
  saved: string[]; stateOf(text: string): MarkState; snapshot: KnowledgeSnapshot; onRefresh(): Promise<void>;
  onCollect(text: string, meaning: string, kind: ContextExpression['kind'], part: string): void; onWord?(word: string): void;
  units?: TranslationUnit[]; blockTranslations?: Record<string, string>;
  failedUnits?: Record<string, string>; onRetryUnit?(unit: TranslationUnit): void;
  displayMode?: CaptureDisplayMode; onDisplayMode?(mode: CaptureDisplayMode): void;
  onCollectUnit?(unit: TranslationUnit, translated: string): void;
}) {
  const [editing, setEditing] = useState(false); const [active, setActive] = useState<string>(); const host = useRef<HTMLDivElement>(null);
  if (recognizing) return <div className="fw-capture-wait"><div className="fw-skeleton" aria-hidden="true"><i /><i /><i /></div><p role="status" className="fw-selection-muted">正在本机识别文字，截图不会上传</p></div>;
  const hasBlockTranslation = Boolean(blockTranslations && Object.keys(blockTranslations).length > 0);
  const structured = Boolean(units && units.length > 0 && (units.length >= 2 || units.some((u) => u.kind !== 'paragraph' || u.level > 0)));
  const multiGroup = Boolean(units && units.length >= 2);
  const showEditor = editing || (editorFirst && !translation && !hasBlockTranslation && !structured) || !text;
  const marks = expressions.map((item) => ({ text: item.text, meaning: item.meaning, state: stateOf(item.text) }));
  // pick 从原句标注跳到对应表达卡，value 为表达原文，只滚动不请求
  const pick = (value: string) => { setActive(value); [...host.current?.querySelectorAll<HTMLElement>('.fw-candidate') ?? []].find((item) => item.dataset.text === value)?.scrollIntoView({ block: 'nearest' }); };

  return <div ref={host} className="fw-capture-body">
    {showEditor ? <label className="fw-image-text">识别文字，可修改<textarea aria-label={textLabel} lang="en" maxLength={IMAGE_LIMITS.text} value={text} onChange={(event) => onText(event.target.value)} /></label>
      : structured && units ? <>
        {multiGroup && onDisplayMode && <div className="fw-capture-modes" role="tablist" aria-label="长文显示方式">
          {DISPLAY_MODES.map((item) => <button key={item.value} type="button" role="tab" aria-selected={displayMode === item.value} onClick={() => onDisplayMode(item.value)}>{item.label}</button>)}
        </div>}
        <div className="fw-capture-blocks" data-mode={displayMode}>
          {units.map((unit) => {
            const zh = unit.translatable ? (blockTranslations?.[unit.id] ?? '') : '';
            const showOriginal = !multiGroup || displayMode !== 'translation' || !unit.translatable;
            const showZh = unit.translatable && (!multiGroup ? Boolean(zh) : displayMode !== 'original');
            const indentStyle = unit.level > 0 ? { paddingLeft: `${unit.level * 16}px` } : undefined;
            return <div key={unit.id} className="fw-capture-block" data-kind={unit.kind} style={indentStyle}>
              {showOriginal && (unit.kind === 'code'
                ? <pre className="fw-capture-code"><code>{unit.text}</code></pre>
                : <div className="fw-capture-line">
                    {unit.kind === 'list' && <span className="fw-capture-marker" aria-hidden="true">{unit.marker ?? '•'}</span>}
                    <MarkedSentence className={`fw-capture-original fw-capture-kind-${unit.kind}`} text={unit.text} gloss marks={marks} active={active} onPick={pick} onWord={onWord} />
                  </div>)}
              {showZh && (zh
                ? <p className="fw-capture-block-zh">{displayMode === 'translation' && unit.kind === 'list' ? `${unit.marker ?? '•'} ` : ''}{zh}</p>
                : failedUnits?.[unit.id]
                  ? <p className="fw-selection-muted">{failedUnits[unit.id]}{onRetryUnit && <> <button type="button" className="fw-link fw-capture-unit-save" onClick={() => onRetryUnit(unit)}>重试</button></>}</p>
                  : translating ? <div className="fw-skeleton fw-capture-block-wait" aria-hidden="true"><i /></div> : null)}
              {multiGroup && unit.translatable && onCollectUnit && zh && <button type="button" className="fw-link fw-capture-unit-save" disabled={saved.includes(unit.text)} onClick={() => onCollectUnit(unit, zh)}>{saved.includes(unit.text) ? '已收藏' : '收藏这几句'}</button>}
            </div>;
          })}
        </div>
      </>
      : <MarkedSentence className="fw-capture-original" text={text} gloss marks={marks} active={active} onPick={pick} onWord={onWord} />}
    {(translation || hasBlockTranslation || structured || !editorFirst) && text && <button type="button" className="fw-link fw-capture-edit" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? '收起编辑' : '修改识别文字'}</button>}
    {!multiGroup && translating && !translation && <div className="fw-skeleton" aria-hidden="true"><i /><i /></div>}
    {!multiGroup && translation && <p className="fw-selection-translation">{translation}</p>}
    {expressions.map((item) => <ExpressionCard key={item.text} text={item.text} kind={item.partOfSpeech} meaning={item.meaning} reason={item.reason} active={active === item.text} state={stateOf(item.text)} saved={saved.includes(item.text)} snapshot={snapshot} onRefresh={onRefresh} onAdd={() => onCollect(item.text, item.meaning, item.kind, item.partOfSpeech)} />)}
    {explaining && <p className="fw-selection-muted">正在补充语境表达…</p>}
  </div>;
}
