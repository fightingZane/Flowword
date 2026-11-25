import { useEffect, useRef, useState } from 'react';
import { englishSelectionText } from '../core/selection';
import { requestLearningMessage } from '../services/learning';
import { SpeechButton } from './SpeechButton';
import { SentenceAnalysis } from './SentenceAnalysis';
// PastedTranslation 仅翻译用户输入文本，onClose返回原选区，不把粘贴内容冒充当前网页收藏来源
export function PastedTranslation({ onClose }: { onClose(): void }) {
  const [text, setText] = useState(''); const [translation, setTranslation] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  // translate 校验最多1500字符英文后显式请求，无参数，新请求取消旧任务且不上传网址
  async function translate() {
    const input = englishSelectionText(text); if (!input) { setError('请输入1500字符以内的英文文本'); return; }
    active.current?.abort(); const controller = new AbortController(); active.current = controller; setBusy(true); setError(''); setTranslation('');
    try { const response = await requestLearningMessage({ type: 'FLOWWORD_TRANSLATE', sentence: input, context: [] }, controller.signal); if (!controller.signal.aborted) { if (!response?.ok) throw new Error(response?.error || '翻译暂不可用'); setTranslation(response.translation || ''); } }
    catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : '翻译失败'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <section className="fw-pasted-translation"><h2>粘贴翻译</h2><label>英文文本<textarea aria-label="粘贴英文文本" lang="en" maxLength={1500} rows={6} value={text} onChange={(event) => { active.current?.abort(); setBusy(false); setText(event.target.value); setTranslation(''); }} /></label><p className="fw-selection-muted">只在点击翻译后发送输入文本，不附加页面内容</p>
    <div className="fw-selection-result-actions"><button type="button" className="fw-primary" disabled={busy || !text.trim()} onClick={(event) => { if (event.nativeEvent.isTrusted) void translate(); }}>{busy ? '翻译中…' : '翻译输入文本'}</button><button type="button" onClick={onClose}>返回选区</button></div>
    {error && <p role="alert">{error}</p>}{translation && <><p className="fw-selection-translation">{translation}</p><SpeechButton text={text} /><SentenceAnalysis text={text} /></>}</section>;
}
