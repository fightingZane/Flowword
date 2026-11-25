import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { knowledgeKey, type KnowledgeSnapshot } from '../core/word-knowledge';
import './vocabulary-feedback.css';

const EMPTY: KnowledgeSnapshot = { records: [], masteredKeys: [] };
// useVocabularyKnowledge 载入个人反馈与已掌握记录，active决定页面何时刷新，返回snapshot及刷新函数
// 错误保留原始排序，状态只在本机展示，不注入提示词或覆盖云端缓存
export function useVocabularyKnowledge(active = true, contextKey = '') {
  const [snapshot, setSnapshot] = useState<KnowledgeSnapshot>(EMPTY);
  const requestVersion = useRef(0);
  // refresh 刷新当前个人词汇状态，无参数，失败保留已有数据并返回供调用方显示错误
  async function refresh() { const version = ++requestVersion.current; const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_KNOWLEDGE_GET' }); if (!response?.ok) throw new Error(response?.error || '个人词汇读取失败'); if (version === requestVersion.current) setSnapshot({ records: response.records || [], masteredKeys: response.masteredKeys || [] }); }
  useEffect(() => {
    if (!active) return;
    void refresh().catch(() => {});
    // changed 响应个人反馈或词本状态变更，无关字幕采样消息不会触发读库
    const changed = (message: unknown) => { if (message && typeof message === 'object' && 'type' in message && ['FLOWWORD_KNOWLEDGE_CHANGED', 'FLOWWORD_BOOK_CHANGED'].includes(String(message.type))) void refresh().catch(() => {}); };
    browser.runtime.onMessage.addListener(changed); window.addEventListener('focus', refreshQuietly);
    // refreshQuietly 切回标签时刷新本机反馈，失败保留上次排序
    function refreshQuietly() { void refresh().catch(() => {}); }
    return () => { requestVersion.current++; browser.runtime.onMessage.removeListener(changed); window.removeEventListener('focus', refreshQuietly); };
  }, [active, contextKey]);
  return { snapshot, refresh };
}

// VocabularyFeedback 提供认识/不认识/重置按钮，text为原词，lemma可选词元，snapshot为共享本机反馈，onChange刷新父列表
// 仅真实点击写入，反馈不会改词本掌握状态或复习计划，重置仅撤销显式反馈
export function VocabularyFeedback({ text, lemma, snapshot, onChange }: { text: string; lemma?: string; snapshot: KnowledgeSnapshot; onChange(): Promise<void> }) {
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const key = knowledgeKey(lemma || text); const state = snapshot.records.find((record) => record.id === key)?.knowledge;
  // save 保存knowledge反馈，原词优先使用明确lemma形成统一键，完成后刷新共享排序
  async function save(knowledge: string) { setBusy(true); setError(''); try { const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_KNOWLEDGE_SET', text: lemma || text, knowledge }); if (!response?.ok) throw new Error(response?.error || '反馈保存失败'); await onChange(); } catch (failure) { setError(failure instanceof Error ? failure.message : '反馈保存失败'); } finally { setBusy(false); } }
  return <div className="fw-vocabulary-feedback" aria-label={`词汇反馈 ${text}`} title="个人反馈仅保存在本机，当前不包含在词本备份中"><span className="fw-vocabulary-label">对我来说</span>{(['known', 'unknown'] as const).map((value) => <button type="button" key={value} disabled={busy} aria-pressed={state === value} data-value={value} onClick={(event) => { if (event.nativeEvent.isTrusted) void save(value); }}>{value === 'known' ? '认识' : '不认识'}</button>)}{state && <button type="button" disabled={busy} onClick={(event) => { if (event.nativeEvent.isTrusted) void save('reset'); }}>重置</button>}{error && <span role="alert">{error}</span>}</div>;
}
