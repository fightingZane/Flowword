import { describe, expect, it } from 'vitest';
import { assembleFromSegments, pickCueIndex } from '../src/core/subtitle-assemble';
import { titleMatches } from '../src/services/desktop-bridge';

describe('subtitle-assemble', () => {
  const sampleCues = [
    { start: 1.0, end: 2.8, text: 'First we need to look closely.' },
    { start: 3.0, end: 4.5, text: 'So I bought more' },
    { start: 4.55, end: 6.2, text: 'than we originally planned' },
    { start: 6.25, end: 8.1, text: 'for Dr. Smith yesterday.' },
    { start: 8.5, end: 11.0, text: 'Now everything is ready!' },
  ];

  it('assembles a full multi-cue sentence forward and backward with exact range', () => {
    const result = assembleFromSegments({ segments: sampleCues, time: 5.0 });
    expect(result.ok).toBe(true);
    expect(result.text).toBe('So I bought more than we originally planned for Dr. Smith yesterday.');
    expect(result.isPartial).toBe(false);
    expect(result.start).toBeCloseTo(3.0, 2);
    expect(result.end).toBeCloseTo(8.1, 2);
    expect(result.previousIndex).toBe(0);
    expect(result.nextIndex).toBe(4);
    expect(result.timeline?.map((item) => item.text)).toEqual([
      'First we need to look closely.',
      'So I bought more than we originally planned for Dr. Smith yesterday.',
      'Now everything is ready!',
    ]);
  });

  it('supports stepping to previous and next sentences via selectedIndex', () => {
    const mid = assembleFromSegments({ segments: sampleCues, time: 5.0 });
    const prev = assembleFromSegments({ segments: sampleCues, selectedIndex: mid.previousIndex! });
    const next = assembleFromSegments({ segments: sampleCues, selectedIndex: mid.nextIndex! });
    expect(prev.text).toBe('First we need to look closely.');
    expect(prev.previousIndex).toBeNull();
    expect(next.text).toBe('Now everything is ready!');
    expect(next.nextIndex).toBeNull();
  });

  it('applies subtitle time offset when picking cues', () => {
    const shifted = assembleFromSegments({ segments: sampleCues, time: 2.2, offset: 1.2 });
    expect(shifted.ok).toBe(true);
    expect(shifted.text).toBe('So I bought more than we originally planned for Dr. Smith yesterday.');
  });

  it('picks recently ended cue within short gap and fails far from any cue', () => {
    const segments = sampleCues.map((c) => ({ ...c, source: 'text-track' as const, language: 'en' as const }));
    expect(pickCueIndex(segments, 12.5)).toBe(4);
    expect(pickCueIndex(segments, 40)).toBe(-1);
    expect(assembleFromSegments({ segments: sampleCues, time: 40 }).ok).toBe(false);
  });
});

describe('desktop-bridge title matching', () => {
  it('matches browser window titles with Edge/Chrome suffixes', () => {
    expect(titleMatches('How CPUs Work - YouTube - Personal - Microsoft Edge', 'How CPUs Work - YouTube')).toBe(true);
    expect(titleMatches('Lecture 01 - Google Chrome', 'Lecture 01')).toBe(true);
    expect(titleMatches('Other Tab - Microsoft Edge', 'How CPUs Work - YouTube')).toBe(false);
    expect(titleMatches('Lecture 10 - Google Chrome', 'Lecture 1')).toBe(false);
    expect(titleMatches('Commentary about Lecture 1 - Google Chrome', 'Lecture 1')).toBe(false);
  });
});
