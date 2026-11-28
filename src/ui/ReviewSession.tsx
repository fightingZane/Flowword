import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import type { SourceKind, WordbookEntry } from '../core/types';
import { Headword } from './Headword';
import { Icon } from './Icons';
import { SpeechButton } from './SpeechButton';
import './review-session.css';

interface ReviewCard { entry: WordbookEntry; contexts?: { translation: string; capture: WordbookEntry['contexts'][number] }[] }
interface Props { sourceId?: string; sourceKind?: SourceKind; videoId?: string; onClose(): void; onUpdated?(): void }
const ratings = [['again', '重来'], ['hard', '困难'], ['good', '良好'], ['easy', '简单']] as const;

// ReviewSession 表示本地回忆练习，sourceId 限定来源，sourceKind 限定视频或网页
// videoId 兼容旧调用，onClose 返回词本，onUpdated 在评分成功后通知父列表
// 中文默认隐藏，评分只更新本地计划，不调用模型，也不会自动控制网页视频
export function ReviewSession({ sourceId, sourceKind, videoId, onClose, onUpdated }: Props) {
  const [cards, setCards] = useState<ReviewCard[]>([]);
  const [position, setPosition] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [completed, setCompleted] = useState(0);
  const operation = useRef(0);
  const repeated = useRef(new Set<string>());
  const completedIds = useRef(new Set<string>());
  const selectedSource = sourceId ?? videoId;
  useEffect(() => {
    const request = ++operation.current; repeated.current.clear(); completedIds.current.clear(); setCards([]); setLoading(true); setError(''); setPosition(0); setCompleted(0); setRevealed(false);
    void browser.runtime.sendMessage({ type: 'FLOWWORD_REVIEW_DUE', query: { sourceId: selectedSource, sourceKind, limit: 10 } }).then((result) => {
      if (!result?.ok) throw new Error(result?.error || '复习资料读取失败');
      if (request === operation.current) setCards(result.cards || []);
    }).catch((failure) => { if (request === operation.current) setError(failure instanceof Error ? failure.message : '复习读取失败'); })
      .finally(() => { if (request === operation.current) setLoading(false); });
    return () => { operation.current++; };
  }, [selectedSource, sourceKind]);
  const card = cards[position];
  const occurrence = card?.contexts?.[0];
  const context = occurrence?.capture || card?.entry.contexts.at(-1);
  // grade 保存当前卡片的 FSRS 四级评分
  // 后台成功才前进，失败留在本卡重试，避免未保存评分却跳过词句
  async function grade(value: typeof ratings[number][0]) {
    if (!card || busy) return;
    setBusy(true); setError('');
    try {
      const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_REVIEW_GRADE', id: card.entry.id, grade: value });
      if (!result?.ok) throw new Error(result?.error || '复习结果未保存');
      if (value === 'again' && !repeated.current.has(card.entry.id)) { repeated.current.add(card.entry.id); setCards((previous) => [...previous, card]); }
      completedIds.current.add(card.entry.id); setCompleted(completedIds.current.size); setPosition((previous) => previous + 1); setRevealed(false); onUpdated?.();
    } catch (failure) { setError(failure instanceof Error ? failure.message : '评分失败'); }
    finally { setBusy(false); }
  }
  // replay 表示回顾原句听力，无参数，将已保存来源交给后台定位并播放
  // 不调用模型，来源无效或网站不支持时显示明确原因
  async function replay() {
    if (!context) return;
    try { const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_REPLAY_SOURCE', source: context }); if (!result?.ok) throw new Error(result?.error || '来源暂时无法打开'); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '来源打开失败'); }
  }
  const keys = useRef<(key: string) => boolean>(() => false);
  keys.current = (key) => {
    if (!card || loading) return false;
    if (!revealed) { if (key === ' ' || key === 'Enter') { setRevealed(true); return true; } return false; }
    const value = ratings[Number(key) - 1]?.[0];
    if (!value) return false;
    void grade(value); return true;
  };
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    // keyboard 支持空格揭晓与 1 至 4 评分，输入控件和按钮聚焦时不接管
    const keyboard = (event: Event) => {
      const key = event as KeyboardEvent; const target = key.composedPath()[0];
      if (!key.isTrusted || key.repeat || key.ctrlKey || key.altKey || key.metaKey || target instanceof Element && target.closest('input,textarea,select,button,a,summary,[contenteditable]')) return;
      if (keys.current(key.key)) { key.preventDefault(); key.stopPropagation(); }
    };
    const owner = root.current?.getRootNode(); const scope: EventTarget = owner instanceof ShadowRoot ? root.current! : document;
    scope.addEventListener('keydown', keyboard); return () => scope.removeEventListener('keydown', keyboard);
  }, []);
  useEffect(() => { if (card && root.current?.getRootNode() instanceof ShadowRoot) root.current.focus({ preventScroll: true }); }, [card, revealed]);
  const short = card ? card.entry.text.length <= 28 : false;
  return <section ref={root} tabIndex={-1} className="fw-review" aria-label="词句回忆复习">
    <header className="fw-review-header"><div><h2>词句回忆</h2><p>本地复习 · 不调用模型</p></div><button type="button" onClick={onClose}>返回词本</button></header>
    {error && <p className="fw-review-error" role="alert">{error}</p>}
    {loading ? <p role="status">正在准备复习…</p> : card ? <>
      <div className="fw-review-progress"><span>第 {position + 1} / {cards.length} 条</span><span className="fw-review-ticks" aria-hidden="true">{cards.map((item, index) => <i key={index} data-state={index < position ? 'done' : index === position ? 'current' : 'next'} />)}</span></div>
      <article key={position} className="fw-review-card"><span className="fw-review-kind">{card.entry.kind === 'word' ? '单词' : card.entry.kind === 'phrase' ? '表达' : '整句'}</span><Headword text={card.entry.text} className={short ? '' : 'is-long'} />
        <SpeechButton key={card.entry.id} text={card.entry.text} />
        {context && <>{context.sentence !== card.entry.text && <p lang="en" className="fw-review-sentence">{context.sentence}</p>}{context.source?.kind !== 'desktop' && <button type="button" className="fw-review-listen" onClick={() => void replay()}>{context.source?.kind === 'web' ? '回到原文 ↗' : '听原句 ↗'}</button>}</>}
        {revealed ? <div className="fw-review-answer"><strong>{occurrence?.translation || card.entry.translation || '暂无释义，可返回词本补充'}</strong>{context?.translation && <p>{context.translation}</p>}</div> : <button className="fw-review-reveal fw-primary" type="button" aria-label="查看中文答案" onClick={() => setRevealed(true)}>查看中文答案<kbd>空格</kbd></button>}
      </article>
      {revealed && <div className="fw-review-grades">{ratings.map(([value, label], index) => <button key={value} type="button" data-grade={value} aria-label={label} disabled={busy} onClick={() => void grade(value)}>{label}<kbd>{index + 1}</kbd></button>)}</div>}
      <p className="fw-review-note">每轮最多 10 个词句，按记忆表现安排下次复习。选择重来的词句会在本轮再出现一次。</p>
    </> : <div className="fw-review-empty"><Icon name="check" size={34} /><h3>{completed ? `本次完成 ${completed} 条` : '今天的复习已完成'}</h3><p>{completed ? '结果已保存在本机，按计划再见' : '收藏新词句，或到下次复习时间再来'}</p><button type="button" className="fw-primary" onClick={onClose}>返回词本</button></div>}
  </section>;
}
