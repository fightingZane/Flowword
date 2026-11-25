import { useMemo, type ReactNode } from 'react';

export interface SentenceMark { text: string; meaning: string; state: 'new' | 'saved' | 'known' | 'unknown' }

// shortGloss 把完整释义压成行间旁注，meaning 为释义全文，只取第一个义项并去掉词性与括号
export function shortGloss(meaning: string): string {
  const plain = meaning.replace(/[（(][^）)]*[）)]/g, '').replace(/^\s*(?:[a-z]{1,5}\.\s*|[一-鿿]{1,4}[：:]\s*)/i, '');
  const first = plain.split(/[；;，,、/\n]/)[0]!.trim();
  return first.length > 7 ? `${first.slice(0, 7)}…` : first;
}

// markRanges 在原句中定位不重叠的完整表达，text 为原句，marks 按推荐优先级排列
// 大小写不敏感且要求词边界，找不到的表达忽略，不改写原句
export function markRanges(text: string, marks: SentenceMark[]): { start: number; end: number; mark: SentenceMark }[] {
  const ranges: { start: number; end: number; mark: SentenceMark }[] = [];
  for (const mark of marks) {
    const body = mark.text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const match = body && new RegExp(`(?<![A-Za-z])${body}(?![A-Za-z])`, 'i').exec(text);
    if (!match) continue;
    const start = match.index; const end = start + match[0].length;
    if (!ranges.some((range) => start < range.end && end > range.start)) ranges.push({ start, end, mark });
  }
  return ranges.sort((left, right) => left.start - right.start);
}

// MarkedSentence 展示原句并在行间标注推荐表达，gloss 控制旁注显示，active 为当前查看的表达
// onPick 只切换下方对应表达，不请求模型，旁注由样式生成所以复制与朗读仍是原句
export function MarkedSentence({ text, marks, gloss, active, onPick }: { text: string; marks: SentenceMark[]; gloss: boolean; active?: string; onPick(text: string): void }) {
  const ranges = useMemo(() => markRanges(text, marks), [text, marks]);
  const parts: ReactNode[] = []; let cursor = 0;
  for (const { start, end, mark } of ranges) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(<span key={start} className="fw-mark" role="button" tabIndex={0} data-state={mark.state} data-active={active === mark.text} data-gloss={shortGloss(mark.meaning)} title={mark.meaning}
      onClick={() => onPick(mark.text)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPick(mark.text); } }}><span>{text.slice(start, end)}</span></span>);
    cursor = end;
  }
  parts.push(text.slice(cursor));
  return <p className="fw-sentence" lang="en" data-gloss={gloss && ranges.length > 0}>{parts}</p>;
}
