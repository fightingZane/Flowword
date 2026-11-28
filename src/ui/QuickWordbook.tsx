import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import type { WordbookEntry } from '../core/types';
import { ReviewSession } from './ReviewSession';
import { RecentLearning } from './RecentLearning';
import { WordLookup } from './WordLookup';
import { Icon } from './Icons';

// quickWordbookQuery 表示快捷词本分页条件，search 是搜索词，offset 是服务器偏移
// 每次最多获取二十条，排序与搜索交给后台索引，不拉取整个词本
export function quickWordbookQuery(search: string, offset: number) { return { search: search.normalize('NFKC').trim(), sort: 'recent', offset: Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0, limit: 20 }; }
// quickSourceLabel 表示来源简短文案，source 为真实保存的上下文
// 网页不显示虚构时间，旧视频上下文仍按视频时间显示
export function quickSourceLabel(source: WordbookEntry['contexts'][number]): string {
  if (source.source?.kind === 'desktop') return '桌面 · ' + (source.source.desktop?.process ?? '未知程序');
  const title = (source.title || (source.source?.kind === 'web' ? '来源网页' : '来源视频')).slice(0, 28);
  if (source.source?.kind === 'web') return `↗ ${title} · 回到原文`;
  const seconds = Math.max(0, Math.floor(source.time ?? 0)); return `▷ ${title} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// QuickWordbook 表示悬浮快捷词本，从后台读取最近收藏并提供搜索和刷新
// onOpenFull 用于打开完整词本，由父组件控制窗口，不会自行跳转或暂停视频
export function QuickWordbook({ onOpenFull }: { onOpenFull(): void }) {
  const [recent, setRecent] = useState(false);
  const [dueCount, setDueCount] = useState<number>();
  const [entries, setEntries] = useState<WordbookEntry[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  useEffect(() => { void browser.runtime.sendMessage({ type: 'FLOWWORD_REVIEW_DUE', query: { limit: 100 } }).then((response) => { if (response?.ok) setDueCount(response.cards?.length || 0); }).catch(() => {}); }, [reviewing]);
  const [lookingUp, setLookingUp] = useState(false);
  const operation = useRef(0);
  // reload 表示刷新收藏，无参数，通过后台消息获取数据并忽略卸载后的旧响应
  // 请求失败保留现有列表并显示原因，刷新按钮可重新尝试
  async function reload() {
    const request = ++operation.current; setLoading(true); setError('');
    try {
      const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_BOOK_QUERY', query: quickWordbookQuery(search, offset) });
      if (!result?.ok || !Array.isArray(result.entries)) throw new Error(result?.error || '暂时无法读取单词本');
      if (request === operation.current) { if (!result.entries.length && result.total > 0 && offset >= result.total) { setOffset(Math.floor((result.total - 1) / 20) * 20); return; } setEntries(result.entries); setTotal(result.total || 0); }
    } catch (error) { if (request === operation.current) setError(error instanceof Error ? error.message : '读取失败'); }
    finally { if (request === operation.current) setLoading(false); }
  }
  useEffect(() => {
    // changed 表示后台收藏更新通知，message 只有匹配词本变更类型才触发刷新
    const changed = (message: unknown) => { if (message && typeof message === 'object' && 'type' in message && message.type === 'FLOWWORD_BOOK_CHANGED') void reload(); };
    const timer = setTimeout(() => void reload(), search ? 180 : 0); browser.runtime.onMessage.addListener(changed);
    return () => { clearTimeout(timer); operation.current++; browser.runtime.onMessage.removeListener(changed); };
  }, [search, offset]);
  // replay 表示快捷词本听原句，source 为保存的视频语境，后台负责权限与准确时间校验
  async function replay(source: WordbookEntry['contexts'][number]) {
    try { const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_REPLAY_SOURCE', source }); if (!result?.ok) throw new Error(result?.error || '来源暂时无法播放'); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '来源打开失败'); }
  }
  if (recent) return <RecentLearning onClose={() => setRecent(false)} />;
  if (lookingUp) return <WordLookup onClose={() => setLookingUp(false)} />;
  if (reviewing) return <ReviewSession onClose={() => { setReviewing(false); void reload(); }} />;
  const visible = entries;
  return <section className="fw-quick-book" aria-label="悬浮单词本">
    <label className="fw-quick-book-search"><span>搜索词句</span><Icon name="search" size={18} /><input type="search" aria-label="搜索悬浮单词本" placeholder="词句、译文或来源标题" value={search} onChange={(event) => { setSearch(event.target.value); setOffset(0); }} /></label>
    <div className="fw-quick-book-actions">
      <button type="button" className="fw-quick-book-review" data-due={Boolean(dueCount)} aria-label="开始词句复习 · 不调用模型" onClick={() => setReviewing(true)}><Icon name="review" /><span>复习</span>{dueCount !== undefined && <span className="fw-quick-book-due">今日待复习 {dueCount === 100 ? '100+' : dueCount} 条</span>}</button>
      <button type="button" className="fw-quick-book-review" aria-label="最近学习 · 继续断点" onClick={() => setRecent(true)}><Icon name="history" /><span>最近学习</span></button>
      <button type="button" className="fw-quick-book-review" aria-label="查单词与词组" onClick={() => setLookingUp(true)}><Icon name="search" /><span>查单词</span></button>
    </div>
    <div className="fw-quick-book-heading"><h2>最近收藏</h2><span>{visible.length} / {total} 条</span><button type="button" className="fw-icon-button fw-quick-book-refresh" aria-label="刷新" title="刷新" onClick={() => void reload()} disabled={loading}><Icon name="refresh" size={17} /></button></div>
    {error && <p className="fw-quick-book-message" role="alert">{error}</p>}
    {loading && !entries.length ? <p className="fw-quick-book-message" role="status">正在读取收藏…</p> : visible.length ? <ul className="fw-quick-book-list">{visible.map((entry) => <li key={entry.id}>
      <strong lang="en">{entry.text}</strong><p>{entry.translation || '暂无译文'}</p>
      <div className="fw-quick-book-meta"><span>{entry.kind === 'word' ? '单词' : entry.kind === 'phrase' ? '表达' : '整句'}</span>{entry.contexts.at(-1) && <button type="button" className="fw-quick-book-source" disabled={entry.contexts.at(-1)?.source?.kind === 'desktop'} title={entry.contexts.at(-1)!.title || entry.contexts.at(-1)!.url} onClick={() => void replay(entry.contexts.at(-1)!)}>{quickSourceLabel(entry.contexts.at(-1)!)}</button>}<time dateTime={new Date(entry.updatedAt).toISOString()}>{new Date(entry.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</time></div>
    </li>)}</ul> : !error && <p className="fw-quick-book-message">{search.trim() ? '没有匹配的词句，试试其他关键词' : '还没有收藏，在翻译框中收藏词句后会显示在这里'}</p>}
    {total > 20 && <div className="fw-quick-book-pages"><button type="button" disabled={!offset || loading} onClick={() => setOffset(Math.max(0, offset - 20))}>上一页</button><span>{Math.floor(offset / 20) + 1} / {Math.ceil(total / 20)}</span><button type="button" disabled={offset + 20 >= total || loading} onClick={() => setOffset(offset + 20)}>下一页</button></div>}
    <footer className="fw-quick-book-footer"><span>按更新时间排序</span><button type="button" onClick={onOpenFull}>打开完整词本 ↗</button></footer>
  </section>;
}
