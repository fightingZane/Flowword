import { describe, expect, it } from 'vitest';
import { captureCardLayout, CAPTURE_CARD } from '../src/core/capture-layout';

const screen = { width: 1920, height: 1080 };
describe('captureCardLayout', () => {
  it('优先放在选区右侧，顶部与选区对齐，宽选区得到更宽的卡片', () => {
    const layout = captureCardLayout({ left: 200, top: 300, width: 600, height: 90 }, screen);
    expect(layout.card.x).toBe(816); expect(layout.card.y).toBe(292); expect(layout.card.width).toBe(CAPTURE_CARD.maxWidth);
    expect(layout.imageBox.width).toBe(544); expect(layout.imageBox.height).toBe(Math.round(90 * 544 / 600));
  });
  it('卡片宽度跟选区宽度走，窄选区不小于 380，高度上限是屏幕可用高度', () => {
    expect(captureCardLayout({ left: 100, top: 100, width: 420, height: 60 }, screen).card.width).toBe(436);
    const narrow = captureCardLayout({ left: 100, top: 100, width: 120, height: 40 }, screen);
    expect(narrow.card.width).toBe(CAPTURE_CARD.minWidth); expect(narrow.maxHeight).toBe(1056);
    expect(captureCardLayout({ left: 0, top: 0, width: 900, height: 60 }, { width: 500, height: 700 }).card.width).toBe(476);
  });
  it('右侧放不下时放在左侧', () => {
    const layout = captureCardLayout({ left: 1500, top: 100, width: 380, height: 120 }, screen);
    expect(layout.card.x).toBe(1500 - 16 - layout.card.width);
  });
  it('两侧都放不下时留在屏幕内', () => {
    const layout = captureCardLayout({ left: 20, top: 900, width: 1880, height: 60 }, screen);
    expect(layout.card.x).toBeGreaterThanOrEqual(12); expect(layout.card.x + layout.card.width).toBeLessThanOrEqual(1908);
    expect(layout.card.y + layout.card.height).toBeLessThanOrEqual(1068);
  });
  it('小选区最多放大 1.5 倍并居中，高选区限制在 200 高', () => {
    const small = captureCardLayout({ left: 100, top: 100, width: 100, height: 20 }, screen);
    expect(small.imageBox).toEqual({ x: 8 + Math.round((364 - 150) / 2), y: 8, width: 150, height: 30 });
    const tall = captureCardLayout({ left: 100, top: 100, width: 300, height: 900 }, screen);
    expect(tall.imageBox.height).toBe(220);
  });
});
