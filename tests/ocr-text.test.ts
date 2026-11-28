import { describe, expect, it } from 'vitest';
import { mergeOcrLines } from '../src/core/ocr-text';

describe('mergeOcrLines', () => {
  it('把同一段的多行合成一句', () => {
    expect(mergeOcrLines('Engineers take it for granted that\nthermal design must balance weight,\ncost and comfort.')).toBe('Engineers take it for granted that thermal design must balance weight, cost and comfort.');
  });
  it('空行保留分段', () => {
    expect(mergeOcrLines('First paragraph ends here.\n\nSecond one\nkeeps going.')).toBe('First paragraph ends here.\n\nSecond one keeps going.');
  });
  it('行尾连字符与小写续行拼回原词', () => {
    expect(mergeOcrLines('a resil-\nient design')).toBe('a resilient design');
    expect(mergeOcrLines('state-\nOf the art')).toBe('state- Of the art');
  });
  it('列表项和短标题保留换行', () => {
    expect(mergeOcrLines('Keeping phones cool\nMost of the heat flows out through the frame and away\nfrom the processor.')).toBe('Keeping phones cool\nMost of the heat flows out through the frame and away from the processor.');
    expect(mergeOcrLines('Steps:\n1. Open the lid\n2. Remove the battery')).toBe('Steps:\n1. Open the lid\n2. Remove the battery');
  });
  it('压缩多余空白并忽略空行', () => {
    expect(mergeOcrLines('  Hello   world \r\n\r\n\r\n')).toBe('Hello world');
  });
});
