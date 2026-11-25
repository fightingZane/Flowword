import type { ElementType } from 'react';

// Headword 以系统标题字体展示当前学习的词，text 为原文，as 指定语义标签，className 供各界面调整字号
// 只负责排版，不改变原文文本
export function Headword({ text, as: Tag = 'h3', className = '' }: { text: string; as?: ElementType; className?: string }) {
  return <Tag lang="en" className={`fw-headword${className ? ` ${className}` : ''}`}>{text}</Tag>;
}
