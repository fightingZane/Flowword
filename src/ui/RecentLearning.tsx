import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import type { LearningHistoryItem } from '../services/learning-history-messages';
import { SpeechButton } from './SpeechButton';
import { Icon } from './Icons';

// RecentLearning 显示最近二十句与学习断点，onClose返回词本，只在点击来源后请求后台回跳
export function RecentLearning({ onClose }: { onClose(): void }) {
  const [items, setItems] = useState<LearningHistoryItem[]>([]); const [error, setError] = useState('');
  // load 读取本机最近学习，无参数，不调用模型
  async function load() { try { const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_HISTORY_LIST' }); if (!response?.ok) throw new Error(response?.error || '学习记录读取失败'); setItems(response.items || []); } catch (failure) { setError(failure instanceof Error ? failure.message : '读取失败'); } }
  useEffect(() => { void load(); }, []);
  // open 返回item真实来源断点，网页只打开原文，视频由后台验证再定位
  async function open(item: LearningHistoryItem) { try { const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_CONTINUE_SOURCE', source: item.context }); if (!response?.ok) throw new Error(response?.error || '来源打开失败'); } catch (failure) { setError(failure instanceof Error ? failure.message : '来源打开失败'); } }
  // clear 清空最近学习，不删除词本或复习计划
  async function clear() { const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_HISTORY_CLEAR' }); if (response?.ok) setItems([]); else setError(response?.error || '清空失败'); }
  return <section className="fw-quick-book" aria-label="最近学习记录"><div className="fw-quick-book-heading"><h2>最近学习</h2><span>本机最近 20 句</span><button type="button" onClick={onClose}>返回词本</button></div>
    {error && <p className="fw-quick-book-message" role="alert">{error}</p>}
    <ul className="fw-quick-book-list">{items.map((item, index) => <li key={item.id} data-latest={index === 0}>
      <strong lang="en">{item.context.sentence}</strong>{item.context.translation && <p>{item.context.translation}</p>}
      <div className="fw-quick-book-meta"><span>{index === 0 ? '最近断点' : '已看过'}</span><button type="button" className="fw-quick-book-source" disabled={item.context.source?.kind === 'desktop'} onClick={() => void open(item)}>{item.context.title || (item.context.url ? new URL(item.context.url).hostname : '桌面')} · {item.context.source?.kind === 'desktop' ? '桌面 · ' + item.context.source.desktop?.process : item.context.source?.kind === 'web' ? '回到原文' : `继续学习 ${Math.floor((item.context.time || 0) / 60)}:${String(Math.floor((item.context.time || 0) % 60)).padStart(2, '0')}`}</button><SpeechButton text={item.context.sentence} /><time>{new Date(item.viewedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</time></div>
    </li>)}</ul>
    {!items.length && <p className="fw-quick-book-message">还没有学习记录，查看字幕后会自动记住最近位置</p>}
    {items.length > 0 && <button type="button" className="fw-retry fw-quick-book-clear" onClick={(event) => { if (event.nativeEvent.isTrusted) void clear().catch(() => setError('清空失败')); }}><Icon name="trash" size={16} />清空最近记录</button>}</section>;
}
