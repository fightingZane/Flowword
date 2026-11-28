import { assembleSentence, normalizeText, sentenceRange } from './sentence';
import { subtitleTimeline, type TimelineItem } from '../adapters/html5-subtitles';
import type { SubtitleSegment, SubtitleSnapshot } from './types';

export interface AssembleInput {
  segments: { text: string; start: number; end: number; language?: 'en' | 'und' }[];
  time?: number;
  offset?: number;
  selectedIndex?: number;
  videoKey?: string;
  title?: string;
  url?: string;
}

export interface AssembleOutput {
  ok: boolean;
  error?: string;
  text?: string;
  isPartial?: boolean;
  start?: number;
  end?: number;
  selectedIndex?: number;
  previousIndex?: number | null;
  nextIndex?: number | null;
  timeline?: TimelineItem[];
}

// pickCueIndex 按目标时间在已排序字幕表中定位当前片段；刚结束的字幕在 3.5 秒容差内仍可命中
export function pickCueIndex(segments: SubtitleSegment[], targetTime: number): number {
  if (!segments.length || !Number.isFinite(targetTime)) return -1;
  let active = -1;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg.start <= targetTime + 0.08 && seg.end >= targetTime - 0.08) active = i;
  }
  if (active >= 0) return active;

  let preceding = -1;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i]!.end <= targetTime + 0.08) preceding = i;
    else break;
  }
  if (preceding >= 0 && targetTime - segments[preceding]!.end <= 3.5) return preceding;

  const upcoming = segments.findIndex((seg) => seg.start > targetTime);
  if (upcoming >= 0 && segments[upcoming]!.start - targetTime <= 0.8) return upcoming;

  return -1;
}

// assembleFromSegments 复用扩展的 assembleSentence / sentenceRange / subtitleTimeline 规则，
// 为桌面版读取到的本地字幕文件或内嵌轨道组装整句、精确起止时间及上下句索引
export function assembleFromSegments(input: AssembleInput): AssembleOutput {
  const raw = Array.isArray(input?.segments) ? input.segments : [];
  const segments: SubtitleSegment[] = [];
  for (const item of raw) {
    const text = normalizeText(String(item?.text ?? ''));
    const start = Number(item?.start);
    const end = Number(item?.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) continue;
    segments.push({
      text,
      start,
      end,
      source: 'text-track',
      language: item?.language === 'und' ? 'und' : 'en',
    });
  }
  segments.sort((a, b) => a.start - b.start || a.end - b.end);
  if (!segments.length) return { ok: false, error: '字幕列表为空' };

  const offset = Number.isFinite(Number(input.offset)) ? Number(input.offset) : 0;
  const rawTime = Number.isFinite(Number(input.time)) ? Number(input.time) : 0;
  const targetTime = Math.max(0, rawTime + offset);

  let selectedIndex = typeof input.selectedIndex === 'number' && Number.isInteger(input.selectedIndex)
    && input.selectedIndex >= 0 && input.selectedIndex < segments.length
    ? input.selectedIndex
    : pickCueIndex(segments, targetTime);

  if (selectedIndex < 0) return { ok: false, error: '当前播放位置附近没有字幕' };
  const selected = segments[selectedIndex]!;

  // 裁剪为目标附近最多 120 段传给组句，既覆盖 24 秒整句及上下句，又避免超大字幕表拖慢
  const windowStart = Math.max(0, selectedIndex - 40);
  const windowEnd = Math.min(segments.length, selectedIndex + 80);
  const localSegments = segments.slice(windowStart, windowEnd);

  const snapshot: SubtitleSnapshot = {
    segments: localSegments,
    selected,
    capturedTime: rawTime,
    targetTime: typeof input.selectedIndex === 'number' ? selected.start : targetTime,
    offset,
    videoKey: input.videoKey || 'local-subtitle',
    title: input.title || '',
    url: input.url || '',
  };

  const assembled = assembleSentence(snapshot);
  const range = sentenceRange(snapshot);
  const timeline = subtitleTimeline(snapshot, assembled);

  let previousIndex: number | null = null;
  for (let i = selectedIndex - 1; i >= 0; i--) {
    const candidate = segments[i]!;
    if (candidate.end <= range.start + 0.01 && candidate.start < range.start - 0.05) {
      previousIndex = i;
      break;
    }
  }
  let nextIndex: number | null = null;
  for (let i = selectedIndex + 1; i < segments.length; i++) {
    const candidate = segments[i]!;
    if (candidate.start > selected.start + 0.05 && candidate.start >= range.end - 0.05) {
      nextIndex = i;
      break;
    }
  }

  return {
    ok: true,
    text: assembled.text,
    isPartial: assembled.isPartial,
    start: range.start,
    end: range.end,
    selectedIndex,
    previousIndex,
    nextIndex,
    timeline,
  };
}
