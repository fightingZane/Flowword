import type { SentenceContext, SubtitleSegment, SubtitleSnapshot } from './types';

export const SENTENCE_LIMITS = { seconds: 24, segments: 24, characters: 2000, gap: 0.55 } as const;

// normalizeText 意为整理空白，text为原始字幕，只合并换行和空格，不改写词语或标点
// 捕获、组句和来源核对共用本函数，不用于猜测缺失的字幕内容
export function normalizeText(text: string): string {
  return text.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '').replace(/\s+/g, ' ').trim();   // 清理不可见排版控制符，保留实际词语
}

// joinObserved 意为拼接滚动字幕，left为较早的可见片段，right为较晚的可见片段
// 只移除词序一致的首尾重叠，原生不重叠时间片段应直接保留各自重复词
export function joinObserved(left: string, right: string): string {
  const first = normalizeText(left);
  const second = normalizeText(right);
  if (!first) return second;
  if (!second) return first;
  const a = first.split(' ');
  const b = second.split(' ');
  const key = (word: string) => word.toLowerCase().replace(/[.,!?;:]+$/g, '');
  for (let count = Math.min(a.length, b.length); count > 0; count--) {
    if (a.slice(-count).every((word, index) => key(word) === key(b[index] ?? ''))) {
      return [...a.slice(0, -count), ...b].join(' ');   // 自动字幕滚动时去掉真实重复的词
    }
  }
  return `${first} ${second}`;
}

// hasSentenceEnd 意为检查可确认的句末标点，text为真实字幕，不把称谓缩写的句点当成句末
// 省略号和无标点片段保留未完成标识，不能据此生成原文中不存在的结束时间
function hasSentenceEnd(text: string): boolean {
  const value = normalizeText(text).replace(/["'”’\])}]+$/u, '');
  if (/[!?]$/u.test(value)) return true;
  if (!/\.$/u.test(value) || /\.{2,}$/u.test(value)) return false;
  return !/\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|e\.g|i\.e)\.$/iu.test(value);
}

// sentenceParts 意为选择参与原句的真实片段，snapshot提供选中字幕和已加载或已观测邻片段
// 原生轨道可沿真实cue向后补到句末，DOM只向前回看已观测片段，限额触发时保留partial
function sentenceParts(snapshot: SubtitleSnapshot): { parts: SubtitleSegment[]; text: string; limited: boolean } {
  const selected = snapshot.selected;
  const dom = selected.source === 'youtube-dom';
  const parts = [selected];
  let text = normalizeText(selected.text); let limited = false;
  const available = snapshot.segments.filter((item) => item.source === selected.source && item.language === selected.language
    && Number.isFinite(item.start) && Number.isFinite(item.end) && item.start >= 0 && item.end >= item.start && normalizeText(item.text));
  // canInclude 检查item加入后是否超过真实跨度和显示长度，joined为尚未采纳的合成文本
  // 只拒绝继续扩大范围，不截断或改写已经选中的真实字幕
  const canInclude = (item: SubtitleSegment, joined: string): boolean => parts.length < SENTENCE_LIMITS.segments
    && Math.max(item.end, ...parts.map((part) => part.end)) - Math.min(item.start, parts[0]!.start) <= SENTENCE_LIMITS.seconds
    && joined.length <= SENTENCE_LIMITS.characters;
  for (const item of available.filter((item) => item.start < selected.start - 0.01 && (!dom || item.end <= snapshot.targetTime + 0.01)).sort((a, b) => b.start - a.start)) {
    const first = parts[0]!;
    if (item.start >= first.start - 0.01) continue;
    if (first.start - item.end > SENTENCE_LIMITS.gap || hasSentenceEnd(item.text)) break;
    const joined = dom || item.end > first.start + 0.01 ? joinObserved(item.text, text) : normalizeText(`${item.text} ${text}`);
    if (!canInclude(item, joined)) { limited = true; break; }
    parts.unshift(item); text = joined;
  }
  if (!dom) for (const item of available.filter((item) => item.start > selected.start + 0.01).sort((a, b) => a.start - b.start)) {
    if (hasSentenceEnd(text)) break;
    const last = parts.at(-1)!;
    if (item.start <= last.start + 0.01) continue;
    if (item.start - last.end > SENTENCE_LIMITS.gap) break;
    const joined = last.end > item.start + 0.01 ? joinObserved(text, item.text) : normalizeText(`${text} ${item.text}`);
    if (!canInclude(item, joined)) { limited = true; break; }
    parts.push(item); text = joined;
  }
  return { parts, text, limited };
}

// sentenceRange 意为取得与原句文字一致的时间范围，snapshot为本次捕获输入
// 重听、收藏和上下文共用本函数，DOM的end仍只是最后观测终点而非推测句末
export function sentenceRange(snapshot: SubtitleSnapshot): { start: number; end: number } {
  const { parts } = sentenceParts(snapshot);
  return { start: parts[0]!.start, end: Math.max(...parts.map((part) => part.end)) };
}

// assembleSentence 意为整理原句，snapshot保留当前视频和原选中cue，返回真实字幕组成的文字
// 完整轨道可以提供已加载后文，DOM不能生成未出现的未来内容，未到句末或触发限额标为片段
export function assembleSentence(snapshot: SubtitleSnapshot): SentenceContext {
  const { text, limited } = sentenceParts(snapshot);
  return { ...snapshot, text, isPartial: limited || !hasSentenceEnd(text) };
}
