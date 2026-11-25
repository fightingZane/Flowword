import { describe, expect, it, vi } from 'vitest';
import { adjustImageSelection, drawImageSelection, type ImageSelectionHandle } from '../src/ui/ImageLearningApp';

vi.mock('wxt/browser', () => ({ browser: {} }));
vi.mock('../src/services/learning', () => ({ requestLearningMessage: vi.fn() }));
vi.mock('../src/ui/SaveEntryForm', () => ({ SaveEntryForm: () => null }));
vi.mock('../src/ui/EmbeddedSettings', () => ({ EmbeddedSettings: () => null }));

const viewport = { width: 1000, height: 700 };
const rect = { left: 100, top: 120, width: 300, height: 180 };

describe('可调整图片选框', () => {
  it('正向反向拖动得到同一矩形，视口外坐标只裁到边缘', () => {
    expect(drawImageSelection({ x: 100, y: 120 }, { x: 400, y: 300 }, viewport)).toEqual(rect);
    expect(drawImageSelection({ x: 400, y: 300 }, { x: 100, y: 120 }, viewport)).toEqual(rect);
    expect(drawImageSelection({ x: -10, y: -20 }, { x: 1200, y: 900 }, viewport)).toEqual({ left: 0, top: 0, width: 1000, height: 700 });
  });
  it('整体移动保留尺寸，并限制在可见视口内', () => {
    expect(adjustImageSelection(rect, 'move', { x: 25, y: -20 }, viewport)).toEqual({ ...rect, left: 125, top: 100 });
    expect(adjustImageSelection(rect, 'move', { x: -1000, y: 1000 }, viewport)).toEqual({ ...rect, left: 0, top: 520 });
  });
  it.each([
    ['n', { left: 100, top: 130, width: 300, height: 170 }],
    ['ne', { left: 100, top: 130, width: 320, height: 170 }],
    ['e', { left: 100, top: 120, width: 320, height: 180 }],
    ['se', { left: 100, top: 120, width: 320, height: 190 }],
    ['s', { left: 100, top: 120, width: 300, height: 190 }],
    ['sw', { left: 120, top: 120, width: 280, height: 190 }],
    ['w', { left: 120, top: 120, width: 280, height: 180 }],
    ['nw', { left: 120, top: 130, width: 280, height: 170 }],
  ] as const)('%s 手柄只改变对应边，对侧固定', (handle, expected) => {
    expect(adjustImageSelection(rect, handle, { x: 20, y: 10 }, viewport)).toEqual(expected);
  });
  it('缩到另一侧时不翻转，保留最小12像素', () => {
    expect(adjustImageSelection(rect, 'nw', { x: 1000, y: 1000 }, viewport)).toEqual({ left: 388, top: 288, width: 12, height: 12 });
    expect(adjustImageSelection(rect, 'se', { x: -1000, y: -1000 }, viewport)).toEqual({ left: 100, top: 120, width: 12, height: 12 });
  });
  it('八个方向扩展都受视口限制，并以手势初始矩形计算而非逐帧累加', () => {
    for (const handle of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as ImageSelectionHandle[]) {
      const change = { x: handle.includes('w') ? -2000 : 2000, y: handle.includes('n') ? -2000 : 2000 };
      const value = adjustImageSelection(rect, handle, change, viewport);
      expect(value.left).toBeGreaterThanOrEqual(0); expect(value.top).toBeGreaterThanOrEqual(0);
      expect(value.left + value.width).toBeLessThanOrEqual(viewport.width); expect(value.top + value.height).toBeLessThanOrEqual(viewport.height);
      expect(adjustImageSelection(rect, handle, { x: 5, y: 5 }, viewport)).toEqual(adjustImageSelection(rect, handle, { x: 5, y: 5 }, viewport));
    }
  });
});
