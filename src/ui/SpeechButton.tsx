import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icons';
let activeUtterance: SpeechSynthesisUtterance | undefined;

// SpeechButton 用浏览器语音朗读text，lang默认英语，不调用翻译模型，实际音色和离线能力由浏览器决定
// 只有真实点击发音，再点可重播，卸载只取消本组件尚在朗读的内容；compact 时合并为一个按钮，左键美音，右键或 Shift 加点击英音
export function SpeechButton({ text, lang = 'en-US', compact = false }: { text: string; lang?: string; compact?: boolean }) {
  const [error, setError] = useState(''); const utterance = useRef<SpeechSynthesisUtterance | undefined>(undefined);
  useEffect(() => () => { if (utterance.current && utterance.current === activeUtterance && window.speechSynthesis?.speaking) { window.speechSynthesis.cancel(); activeUtterance = undefined; } }, []);
  // speak 朗读当前词句，无参数，语音不可用时显示原因，不回退到付费API
  function speak(accent = lang) {
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') { setError('当前浏览器不支持朗读'); return; }
    window.speechSynthesis.cancel(); const next = new SpeechSynthesisUtterance(text.slice(0, 1500)); next.lang = accent; next.rate = .9;
    const voices = window.speechSynthesis.getVoices().filter((voice) => voice.lang.toLowerCase() === accent.toLowerCase());
    next.voice = voices.find((voice) => voice.localService) || voices[0] || null;
    next.onerror = (event) => { if (!['canceled', 'interrupted'].includes(event.error)) setError('朗读不可用，请检查浏览器语音'); };
    utterance.current = next; activeUtterance = next; next.onend = () => { if (activeUtterance === next) activeUtterance = undefined; }; setError(''); window.speechSynthesis.speak(next);
  }
  if (compact) return <span className="fw-speech" data-compact="true"><button type="button" className="fw-icon-button" aria-label={`朗读 ${text}`} title="朗读（美音）· 右键或 Shift 加点击为英音" onClick={(event) => { if (event.nativeEvent.isTrusted) speak(event.shiftKey ? 'en-GB' : 'en-US'); }} onContextMenu={(event) => { event.preventDefault(); if (event.nativeEvent.isTrusted) speak('en-GB'); }}><Icon name="speaker" size={16} /></button>{error && <span role="status">{error}</span>}</span>;
  return <span className="fw-speech"><button type="button" aria-label={`朗读 ${text}`} title="美式英语朗读，可重复点击" onClick={(event) => { if (event.nativeEvent.isTrusted) speak('en-US'); }}><Icon name="speaker" size={16} />美</button><button type="button" aria-label={`英音朗读 ${text}`} title="英式英语朗读，实际声音由浏览器可用语音决定" onClick={(event) => { if (event.nativeEvent.isTrusted) speak('en-GB'); }}><Icon name="speaker" size={16} />英</button>{error && <span role="status">{error}</span>}</span>;
}
