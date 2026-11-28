import { useState, type ReactNode } from 'react';
import type { KnowledgeSnapshot } from '../core/word-knowledge';
import { SpeechButton } from './SpeechButton';
import { VocabularyFeedback } from './VocabularyFeedback';
import { Icon } from './Icons';

export interface ExpressionCardProps {
  text: string; meaning: string; kind?: string; reason?: string; note?: ReactNode; lemma?: string; dataKey?: string; rank?: number; className?: string;
  state: 'new' | 'saved' | 'known' | 'unknown'; active?: boolean; saved: boolean; snapshot: KnowledgeSnapshot;
  onRefresh(): Promise<void>; onAdd(): void;
}

// ExpressionCard 是视频面板、划词卡与截图结果卡共用的表达卡，text 为原文表达，meaning 为语境释义
// 标题行只放朗读与加入，释义占满整行；用法说明与认识 / 不认识收在释义下方一行小字按钮，不额外请求模型
export function ExpressionCard({ text, meaning, kind, reason, note, lemma, dataKey, rank, className, state, active, saved, snapshot, onRefresh, onAdd }: ExpressionCardProps) {
  const [usage, setUsage] = useState(false);
  const usable = Boolean(reason || note);
  return <article className={className ? `fw-candidate ${className}` : 'fw-candidate'} data-key={dataKey ?? lemma ?? text} data-text={text} data-active={active === true} data-state={state}>
    <div className="fw-candidate-title">{rank !== undefined && <span className="fw-rank">{rank}</span>}<strong lang="en">{text}</strong>{kind && <span className="fw-kind">{kind}</span>}
      <SpeechButton text={text} compact />
      <button type="button" className="fw-save" data-saved={saved} aria-label={`加入单词本 ${text}`} title={saved ? '已收藏，可再次点击记录当前语境' : '加入单词本'} onClick={onAdd}><Icon name="bookmark" size={15} />{saved ? '已加入' : '加入'}</button></div>
    <p className="fw-candidate-meaning">{meaning}</p>
    <div className="fw-candidate-tools">{usable && <button type="button" className="fw-usage-toggle" aria-expanded={usage} onClick={() => setUsage(!usage)}>用法说明<Icon name="down" size={12} /></button>}<VocabularyFeedback text={text} lemma={lemma} snapshot={snapshot} onChange={onRefresh} /></div>
    {usage && usable && <div className="fw-candidate-usage"><span className="fw-candidate-reason">{reason}</span>{note}</div>}
  </article>;
}
