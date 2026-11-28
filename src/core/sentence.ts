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

const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'fig', 'no', 'vol', 'eq',
  'inc', 'ltd', 'co', 'corp', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept',
  'oct', 'nov', 'dec', 'al', 'approx', 'dept', 'est', 'min', 'max', 'ref', 'rev', 'sec', 'ch', 'pp', 'ed',
]);

// splitSentences 把长段落按真实句子切分，避开常见缩写（e.g. / Dr.）、文件名（MainWindow.cpp）、版本号（0.10.2）和编号前缀
// 只在句末标点后紧跟空白时切分，保留原文字符不改写
export function splitSentences(text: string): string[] {
  const clean = normalizeText(text);
  if (!clean) return [];
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    let end = i + 1;
    // 跳过连续句点（省略号）或感叹/问号组合
    while (end < clean.length && (clean[end] === '.' || clean[end] === '!' || clean[end] === '?')) end++;
    const ellipsis = ch === '.' && end - i >= 2;
    // 跳过紧随的闭合引号/括号
    while (end < clean.length && /["'”’)\]]/.test(clean[end]!)) end++;
    // 句末必须到达字符串尾或后接空白；文件名（MainWindow.cpp）和版本号（v1.2.3）后紧跟字母或数字，不会切开
    if (end < clean.length && !/\s/.test(clean[end]!)) { i = end - 1; continue; }
    const nextStart = end < clean.length ? end + 1 : end;
    const nextChar = clean[nextStart] ?? '';
    if (ellipsis && nextChar && /^[a-z]/.test(nextChar)) { i = end - 1; continue; }
    if (ch === '.' && !ellipsis) {
      const prefix = clean.slice(start, i);
      // 跳过行首列表编号，例如 "1. Fix"
      if (/^\d{1,3}$/.test(prefix.trim())) { i = end - 1; continue; }
      const token = prefix.match(/([A-Za-z](?:\.[A-Za-z])*|[A-Za-z]+)$/)?.[1]?.toLowerCase() ?? '';
      // 跳过 e.g. / i.e. / U.S. / a.m. / 常见缩写 / 姓名首字母缩略
      if (token && (ABBREVIATIONS.has(token) || token.includes('.') || (token.length === 1 && nextChar && /^[A-Z]/.test(nextChar)))) {
        i = end - 1;
        continue;
      }
    }
    const piece = clean.slice(start, end).trim();
    if (piece) sentences.push(piece);
    start = end;
    while (start < clean.length && /\s/.test(clean[start]!)) start++;
    i = start - 1;
  }
  const rest = clean.slice(start).trim();
  if (rest) sentences.push(rest);
  return sentences;
}
