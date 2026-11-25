import { describe, expect, it } from 'vitest';
import { assembleSentence, joinObserved, normalizeText, sentenceRange, SENTENCE_LIMITS } from '../src/core/sentence';
import type { SubtitleSegment, SubtitleSnapshot } from '../src/core/types';

// segment 构造单元测试输入，text和起止时间是人工样本，不作为真实网站读取证据
const segment = (text: string, start: number, end: number): SubtitleSegment => ({ text, start, end, source: 'youtube-dom', language: 'und' });
// snapshot 构造捕获快照，segments为已观测输入，targetTime为用户定位时间，默认选中最后一条
function snapshot(segments: SubtitleSegment[], targetTime = 6): SubtitleSnapshot {
  return { segments, selected: segments.at(-1)!, targetTime, capturedTime: targetTime, offset: 0, videoKey: 'test', title: 'test', url: 'https://www.youtube.com/watch?v=test' };
}

describe('整理已观测字幕', () => {
  it('只处理空白，不改写英文', () => expect(normalizeText('  I\ncame\tacross it.  ')).toBe('I came across it.'));
  it('拼接滚动字幕时去除重叠单词', () => expect(joinObserved('I came across', 'came across a reference.')).toBe('I came across a reference.'));
  it('完全重复的字幕只显示一次', () => expect(joinObserved('Look at this.', 'Look at this.')).toBe('Look at this.'));
  it('保留非重复的正常词语', () => expect(joinObserved('It is very', 'very interesting.')).toBe('It is very interesting.'));
  it('允许整理紧邻的未完成句', () => {
    const value = assembleSentence(snapshot([segment('I came across', 3, 5), segment('an obscure reference.', 5.3, 7)]));
    expect(value.text).toBe('I came across an obscure reference.');
  });
  it('在上句结束标点处停止', () => {
    const value = assembleSentence(snapshot([segment('That is all.', 3, 5), segment('A new idea', 5.3, 7)]));
    expect(value.text).toBe('A new idea');
    expect(value.isPartial).toBe(true);
  });
  it('不拼接中间存在较大时间空白的字幕', () => {
    expect(assembleSentence(snapshot([segment('an old fragment', 0, 2), segment('current fragment', 5, 7)])).text).toBe('current fragment');
  });
  it('不使用点击之后才开始的未来片段', () => {
    const current = segment('current fragment', 4, 6);
    const value = assembleSentence({ ...snapshot([current]), selected: current, segments: [current, segment('future words', 8, 9)] });
    expect(value.text).toBe('current fragment');
  });
});

// nativeSnapshot 构造完整原生轨道输入，texts按时间提供真实cue替身，index选择当前cue
// 当前目标在选中cue内部，后续cue仍属于已加载轨道，不冒充DOM已经显示过的内容
function nativeSnapshot(texts: string[], index = 0): SubtitleSnapshot {
  const segments = texts.map((text, position): SubtitleSegment => ({ text, start: position * 2, end: position * 2 + 2, source: 'text-track', language: 'en' }));
  return { ...snapshot(segments, index * 2 + 0.2), selected: segments[index]! };
}

describe('原生轨道完整组句与真实范围', () => {
  it('从句中cue前后组到真实句末，任一cue捕获的文字和范围一致', () => {
    for (const index of [1, 2, 3]) {
      const value = nativeSnapshot(['Before.', 'A telephoto', 'lens captures', 'distant objects.', 'After.'], index);
      expect(assembleSentence(value).text).toBe('A telephoto lens captures distant objects.');
      expect(assembleSentence(value).isPartial).toBe(false); expect(sentenceRange(value)).toEqual({ start: 2, end: 8 });
      expect(assembleSentence(value).selected).toBe(value.selected);
    }
  });
  it('同一cue包含多句时保留完整原文和cue范围，不捏造内部句子的时间戳', () => {
    const value = nativeSnapshot(['She left. Then they arrived.', 'A different sentence.']);
    expect(assembleSentence(value).text).toBe('She left. Then they arrived.'); expect(sentenceRange(value)).toEqual({ start: 0, end: 2 });
  });
  it('原生相邻cue真实重复词保留，时间重叠的滚动cue才去除重叠', () => {
    const repeated = nativeSnapshot(['It is very', 'very interesting.']);
    expect(assembleSentence(repeated).text).toBe('It is very very interesting.');
    const rolling = nativeSnapshot(['I came across', 'came across a reference.']); rolling.segments[0]!.end = 2.8;
    expect(assembleSentence(rolling).text).toBe('I came across a reference.');
  });
  it('DOM不补未观测后文，也不混入另一个字幕来源', () => {
    const value = nativeSnapshot(['The current', 'sentence ends.']);
    value.selected = { ...value.selected, source: 'youtube-dom', language: 'und' }; value.segments[0] = value.selected;
    expect(assembleSentence(value).text).toBe('The current'); expect(assembleSentence(value).isPartial).toBe(true);
    expect(sentenceRange(value)).toEqual({ start: 0, end: 2 });
  });
  it('DOM可以回看超过两条实际观测片段，文字和范围使用同一规则', () => {
    const value = snapshot([segment('I came', 0, 1), segment('across a', 1, 2), segment('rather obscure', 2, 3), segment('reference.', 3, 4)], 3.5);
    expect(assembleSentence(value).text).toBe('I came across a rather obscure reference.'); expect(sentenceRange(value)).toEqual({ start: 0, end: 4 });
  });
  it('称谓缩写不截断后文，较长字幕空隙仍停止拼接', () => {
    expect(assembleSentence(nativeSnapshot(['Dr.', 'Gomez spoke.'])).text).toBe('Dr. Gomez spoke.');
    const value = nativeSnapshot(['An unfinished', 'different fragment.']); value.segments[1]!.start = 3;
    expect(assembleSentence(value).text).toBe('An unfinished'); expect(assembleSentence(value).isPartial).toBe(true);
  });
  it('达到跨度或cue数量限额时保留partial，不能因剩余真实后文存在就硬凑长句', () => {
    const long = nativeSnapshot([...Array.from({ length: 13 }, (_value, index) => `word${index}`), 'the end.']);
    expect(sentenceRange(long).end).toBe(SENTENCE_LIMITS.seconds); expect(assembleSentence(long).isPartial).toBe(true);
    const many = nativeSnapshot(Array.from({ length: 30 }, (_value, index) => index === 29 ? 'end.' : `word${index}`), 29);
    many.segments.forEach((item, index) => { item.start = index / 10; item.end = (index + 1) / 10; }); many.targetTime = 3;
    expect(assembleSentence(many).text.split(' ')).toHaveLength(SENTENCE_LIMITS.segments); expect(assembleSentence(many).isPartial).toBe(true);
  });
  it('字符限额只阻止扩大范围，不能截断原cue或改写其时间', () => {
    const value = nativeSnapshot(['A ' + 'long '.repeat(350), 'a '.repeat(200) + 'sentence.']);
    expect(assembleSentence(value).text).toBe(normalizeText(value.selected.text)); expect(assembleSentence(value).isPartial).toBe(true);
    expect(sentenceRange(value)).toEqual({ start: 0, end: 2 });
  });
});
