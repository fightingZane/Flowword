import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { Icon } from './Icons';

// SentenceAnalysis 按显式点击解析text句子的主干与从句，换句或卸载取消旧任务，不自动请求模型
export function SentenceAnalysis({ text }: { text: string }) {
  const [result, setResult] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState('');
  const current = useRef('');
  useEffect(() => { setResult(''); setPreview(''); setError(''); setBusy(false); return () => { const id = current.current; current.current = ''; if (id) void browser.runtime.sendMessage({ type: 'FLOWWORD_ANALYZE_CANCEL', requestId: id }).catch(() => {}); }; }, [text]);
  // analyze 发送当前原句，无参数，结果只在同一任务仍有效时显示
  async function analyze() {
    const id = crypto.randomUUID(); current.current = id; setBusy(true); setError(''); setPreview('');
    const receive = (update: { type?: string; requestId?: string; text?: string }, sender: { id?: string }) => {
      if (sender.id === browser.runtime.id && current.current === id && update?.type === 'FLOWWORD_ANALYSIS_PREVIEW' && update.requestId === id &&
          typeof update.text === 'string' && update.text.length <= 4000) setPreview(update.text);
    };
    browser.runtime.onMessage?.addListener(receive);
    try { const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_ANALYZE', text, requestId: id, stream: true }); if (current.current !== id) return; if (!response?.ok) throw new Error(response?.error || '句子解析失败'); setResult(response.analysis); }
    catch (failure) { if (current.current === id) setError(failure instanceof Error ? failure.message : '解析失败'); }
    finally { browser.runtime.onMessage?.removeListener(receive); if (current.current === id) { setBusy(false); setPreview(''); } }
  }
  return <div className="fw-sentence-analysis"><button type="button" className="fw-retry" disabled={busy} onClick={(event) => { if (event.isTrusted) void analyze(); }}><Icon name="layers" size={16} />{busy ? '正在解析句子…' : result ? '重新解析句子' : '解析句子结构'}</button>{(preview || result) && <details open><summary>句子主干与语法 · AI解析</summary><p style={{ whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>{preview || result}</p></details>}{error && <p role="status">{error}</p>}</div>;
}
