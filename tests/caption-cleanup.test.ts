import { describe, expect, it } from 'vitest';
import { captionWindowText } from '../src/adapters/youtube';
import { normalizeText } from '../src/core/sentence';
import { readTrackSegments } from '../src/adapters/html5-subtitles';

describe('字幕窗口去重与排版清理', () => {
  it('同时渲染的相同窗口只保留一份，句内重复保留', () => {
    expect(captionWindowText(['I just bought this entire grocery store--', ' I just bought this entire grocery store-- '])).toBe('I just bought this entire grocery store--');
    expect(captionWindowText(['I I really mean it', 'This is a different line'])).toBe('I I really mean it This is a different line');
  });
  it('清除零宽和双向排版控制符，合并不换行空白', () => {
    expect(normalizeText('\uFEFFI\u200B just\u00A0 bought\u202E this\n store')).toBe('I just bought this store');
  });
  it('原生相同时间重复cue只读一次，不删除不同时间的真实重复', () => {
    const track = { cues: [{ text: 'Hello', startTime: 0, endTime: 1 }, { text: 'Hello', startTime: 0, endTime: 1 }, { text: 'Hello', startTime: 1, endTime: 2 }] } as unknown as TextTrack;
    expect(readTrackSegments(track)).toHaveLength(2);
  });
});
