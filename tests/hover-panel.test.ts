import { describe, expect, it } from 'vitest';
import { DEFAULT_HOVER_PANEL, hoverPanelGeometry, sanitizeHoverPanel } from '../src/core/hover-panel';
const rect = { left: 100, top: 180, bottom: 210 };
describe('悬浮查词可配置几何', () => {
  it('默认固定右上，旧安装不再自行换边', () => { expect(sanitizeHoverPanel(undefined)).toEqual(DEFAULT_HOVER_PANEL); expect(hoverPanelGeometry(rect, { width: 1280, height: 800 }).left).toBe(838); });
  it('过滤未知位置、非有限数字并限制坐标尺寸', () => { expect(sanitizeHoverPanel({ placement: 'bad', width: Infinity, height: 99999, x: -30, y: NaN })).toEqual({ ...DEFAULT_HOVER_PANEL, height: 1000, x: 0 }); });
  it('不同单词的固定位置保持一致', () => { expect(hoverPanelGeometry(rect, { width: 1280, height: 800 })).toEqual(hoverPanelGeometry({ left: 1100, top: 650, bottom: 680 }, { width: 1280, height: 800 })); });
  it('左右上下预设符合要求', () => { expect(hoverPanelGeometry(rect, { width: 1280, height: 800 }, { ...DEFAULT_HOVER_PANEL, placement: 'bottom-left' })).toMatchObject({ left: 12, top: 268, width: 430, height: 520 }); });
  it('自定义百分比在可移动范围内定位', () => { expect(hoverPanelGeometry(rect, { width: 1280, height: 800 }, { ...DEFAULT_HOVER_PANEL, placement: 'custom', x: 0, y: 100 })).toMatchObject({ left: 12, top: 268 }); });
  it('各种窄屏与预设均不溢出，保存值不回写', () => { for (const placement of ['top-right','top-left','bottom-right','bottom-left','center','custom','follow'] as const) { const config = { ...DEFAULT_HOVER_PANEL, placement, width: 900, height: 1000 }; const box = hoverPanelGeometry(rect, { width: 375, height: 720 }, config); expect(box.left).toBeGreaterThanOrEqual(0); expect(box.top).toBeGreaterThanOrEqual(0); expect(box.left + box.width).toBeLessThanOrEqual(375); expect(box.top + box.height).toBeLessThanOrEqual(720); expect(config.width).toBe(900); } });
});
