import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import type { ArchiveCapture } from '../storage/archive';
import './word-lookup.css';
import { SpeechButton } from './SpeechButton';
import { getCuratedMeaning } from '../core/curated-meanings';
import { Headword } from './Headword';
import { Icon } from './Icons';

interface LookupResult { translation: string; examples: { sentence: string; translation: string }[] }

// WordLookup 复用查词面板，onClose关闭入口，initialText预填词，compact用于气泡布局
// autoSearch仅供可信点击或已明确开启的悬浮调用，普通词本保持提交查找才请求模型与本地原句
// 生成例句明确标注为AI内容，不伪造视频来源，不自动收藏，旧请求在改查或卸载后忽略
export function WordLookup({ onClose, initialText = '', autoSearch = false, compact = false, dictionaryOnly = false }: { onClose(): void; initialText?: string; autoSearch?: boolean; compact?: boolean; dictionaryOnly?: boolean }) {
  const [text, setText] = useState(initialText); const [query, setQuery] = useState('');
  const [result, setResult] = useState<LookupResult>(); const [matches, setMatches] = useState<ArchiveCapture[]>([]);
  const [total, setTotal] = useState(0); const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''); const [localError, setLocalError] = useState(''); const [notice, setNotice] = useState('');
  const operation = useRef(0);
  const activeRequest = useRef('');
  const [dictionary, setDictionary] = useState<{ translation: string; phonetic: string }>();
  const quickMeaning = getCuratedMeaning(query || initialText)?.meaning;
  useEffect(() => () => { operation.current++; if (activeRequest.current) void browser.runtime.sendMessage({ type: 'FLOWWORD_LOOKUP_CANCEL', requestId: activeRequest.current }).catch(() => {}); }, []);
  // lookup 提交当前单词或词组，无参数，两类请求独立完成，模型失败仍显示本地命中
  async function lookup(supplied?: string) {
    const value = (supplied ?? text).normalize('NFKC').trim().replace(/\s+/g, ' ');
    if (!value || value.length > 120) { setError('请输入 120 字以内的单词或词组'); return; }
    if (activeRequest.current) void browser.runtime.sendMessage({ type: 'FLOWWORD_LOOKUP_CANCEL', requestId: activeRequest.current }).catch(() => {});
    const id = ++operation.current; const requestId = crypto.randomUUID(); activeRequest.current = requestId;
    setQuery(value); setResult(undefined); setDictionary(undefined); setMatches([]); setTotal(0); setError(''); setLocalError(''); setNotice(''); setBusy(true);
    const definition = browser.runtime.sendMessage({ type: 'FLOWWORD_DICTIONARY', text: value }).then((response) => { if (id !== operation.current) return; if (response?.ok && response.entry) setDictionary(response.entry); else if (dictionaryOnly) setError('离线词典暂未收录此词，不会自动请求大模型'); }).catch(() => { if (id === operation.current && dictionaryOnly) setError('本地词典读取失败，请重试'); });
    const local = browser.runtime.sendMessage({ type: 'FLOWWORD_LOOKUP_LOCAL', text: value }).then((response) => {
      if (id !== operation.current) return;
      if (!response?.ok) throw new Error(response?.error || '收藏原句暂不可用');
      setMatches(Array.isArray(response.matches) ? response.matches : []); setTotal(response.total || 0);
    }).catch((failure) => { if (id === operation.current) setLocalError(failure instanceof Error ? failure.message : '收藏原句读取失败'); });
    const generated = dictionaryOnly ? Promise.resolve() : browser.runtime.sendMessage({ type: 'FLOWWORD_LOOKUP', text: value, requestId }).then((response) => {
      if (id !== operation.current) return;
      if (!response?.ok) throw new Error(response?.error || '查词服务暂不可用，请检查模型设置');
      setResult({ translation: response.translation || '', examples: Array.isArray(response.examples) ? response.examples : [] });
    }).catch((failure) => { if (id === operation.current) setError(failure instanceof Error ? failure.message : '查词失败'); });
    await Promise.all([local, generated, definition]); if (id === operation.current) { activeRequest.current = ''; setBusy(false); }
  }
  useEffect(() => { if (autoSearch && initialText) void lookup(initialText); }, [initialText, autoSearch]);
  // copy 复制本次释义和生成例句，无参数，只在用户点击后写剪贴板
  async function copy() {
    try { await navigator.clipboard.writeText([query, result?.translation, ...result?.examples.map((example) => `${example.sentence}\n${example.translation}`) || []].filter(Boolean).join('\n\n')); setNotice('已复制'); }
    catch { setNotice('复制失败，请手动选择文字'); }
  }
  // openSource 打开真实收藏来源，source保留原网页定位与视频时间，后台校验权限
  async function openSource(source: ArchiveCapture) {
    try { const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_REPLAY_SOURCE', source }); if (!response?.ok) throw new Error(response?.error || '来源打开失败'); }
    catch (failure) { setNotice(failure instanceof Error ? failure.message : '来源打开失败'); }
  }
  const shownWord = query || initialText;
  return <section className={`fw-word-lookup${compact ? ' fw-word-lookup-compact' : ''}${dictionaryOnly ? ' fw-word-lookup-hover' : ''}`} aria-label="查单词与词组">
    <header><div><h2>查词</h2><p>{dictionaryOnly ? "离线词典、发音与收藏原句" : "释义、例句与自己的收藏原句"}</p></div><button type="button" aria-label={compact ? '关闭查词' : '返回词本'} onClick={onClose}>{dictionaryOnly ? <Icon name="close" size={18} /> : compact ? '关闭查词' : <><Icon name="back" size={17} />返回词本</>}</button></header>
    <form onSubmit={(event) => { event.preventDefault(); if (event.nativeEvent.isTrusted && !busy) void lookup(); }}><label htmlFor="fw-lookup-text">单词或词组</label><div className="fw-lookup-input"><input id="fw-lookup-text" lang="en" maxLength={120} value={text} placeholder="例如 take for granted" onChange={(event) => setText(event.target.value)} /><button type="submit" className="fw-primary" aria-label={busy ? '查找中…' : '查找'} disabled={busy || !text.trim()}>{dictionaryOnly ? <Icon name="search" size={17} /> : busy ? '查找中…' : '查找'}</button></div><small>{dictionaryOnly ? '离线词典与本地收藏原句，不会自动请求模型' : autoSearch ? '已按当前入口查询，AI例句可能消耗模型额度' : '点击查找后生成例句，可能产生模型费用'}</small></form>
    <div className="fw-lookup-result">
    {busy && !result && !dictionary && <p role="status" className="fw-lookup-hint">正在查义…</p>}
    {!result && (dictionary || quickMeaning) && <div className="fw-lookup-preview"><div className="fw-lookup-title"><Headword text={shownWord} as="strong" /><SpeechButton text={shownWord} /></div>{dictionary?.phonetic && <p className="fw-phonetic">/{dictionary.phonetic}/</p>}<p className="fw-lookup-meaning">{dictionary?.translation || quickMeaning}</p><p className="fw-lookup-hint">本地参考释义</p></div>}
    {error && (dictionary || quickMeaning ? <details className="fw-result-details"><summary>AI 详细解释暂不可用</summary><p role="alert">{error}</p></details> : <p role="alert" className="fw-lookup-alert">{error}</p>)}
    {result && <article className="fw-lookup-definition"><div className="fw-lookup-title"><Headword text={query} /><SpeechButton text={query} /><button type="button" onClick={() => void copy()}><Icon name="copy" size={16} />复制</button></div>{dictionary?.phonetic && <p className="fw-phonetic">/{dictionary.phonetic}/</p>}<p className="fw-lookup-meaning">{result.translation}</p><h4>AI 生成例句</h4>{result.examples.map((example, index) => <blockquote key={index}><p lang="en">{example.sentence}</p><SpeechButton text={example.sentence} /><p>{example.translation}</p></blockquote>)}</article>}
    {query && <section className="fw-lookup-sources"><h3>收藏中的原句 <span>{total} 条</span></h3>{localError ? <p role="alert" className="fw-lookup-alert">{localError}</p> : matches.length ? <><p className="fw-lookup-hint">来自真实收藏，最多显示 20 条</p>{matches.map((source) => <article key={source.id}><p lang="en">{source.sentence}</p>{source.translation && <p>{source.translation}</p>}<button type="button" disabled={source.source?.kind === 'desktop'} onClick={() => void openSource(source)}>{source.title || (source.url ? new URL(source.url).hostname : '桌面')} · {source.source?.kind === 'desktop' ? '桌面 · ' + source.source.desktop?.process : source.source?.kind === 'web' ? '回到原文' : '听原句'}</button></article>)}</> : <p className="fw-lookup-hint">{busy ? '正在搜索收藏原句…' : '收藏中没有包含这个词或词组的原句'}</p>}</section>}
    </div>
    {notice && <p role="status" className="fw-lookup-hint">{notice}</p>}
  </section>;
}
