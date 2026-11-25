import type { HoverPanelConfig } from './types';
export const DEFAULT_HOVER_PANEL: HoverPanelConfig = { placement: 'top-right', width: 430, height: 520, x: 100, y: 0 };
// sanitizeHoverPanel 校验value位置和尺寸，旧配置默认固定右上，拒绝任意CSS或非有限数字
export function sanitizeHoverPanel(value: unknown): HoverPanelConfig {
  const input = value && typeof value === 'object' ? value as Partial<HoverPanelConfig> : {};
  const number = (value: unknown, min: number, max: number, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  return { placement: ['top-right', 'top-left', 'bottom-right', 'bottom-left', 'center', 'follow', 'custom'].includes(input.placement ?? '') ? input.placement! : 'top-right', width: number(input.width, 300, 900, 430), height: number(input.height, 260, 1000, 520), x: number(input.x, 0, 100, 100), y: number(input.y, 0, 100, 0) };
}
// hoverPanelGeometry 根据rect单词矩形和viewport可见区域放置config气泡，预设不会因单词位置自行换边
// 屏幕缩小时临时限位，不覆盖保存值；自定义x/y为可移动范围的百分比
export function hoverPanelGeometry(rect: { left: number; top: number; bottom: number }, viewport: { width: number; height: number }, config?: HoverPanelConfig) {
  const value = sanitizeHoverPanel(config); const margin = Math.min(12, Math.max(0, Math.min(viewport.width, viewport.height) / 4));
  const width = Math.min(value.width, Math.max(0, viewport.width - margin * 2)); let height = Math.min(value.height, Math.max(0, viewport.height - margin * 2));
  const right = Math.max(margin, viewport.width - width - margin); const bottom = Math.max(margin, viewport.height - height - margin);
  let left = right; let top = margin;
  if (value.placement === 'top-left') left = margin;
  if (value.placement === 'bottom-left') { left = margin; top = bottom; }
  if (value.placement === 'bottom-right') top = bottom;
  if (value.placement === 'center') { left = (viewport.width - width) / 2; top = (viewport.height - height) / 2; }
  if (value.placement === 'custom') { left = margin + (right - margin) * value.x / 100; top = margin + (bottom - margin) * value.y / 100; }
  if (value.placement === 'follow') {
    const below = Math.max(0, viewport.height - rect.bottom - margin - 8); const above = Math.max(0, rect.top - margin - 8);
    height = Math.min(height, Math.max(below, above)); left = Math.max(margin, Math.min(rect.left, right)); top = below >= above ? rect.bottom + 8 : Math.max(margin, rect.top - height - 8);
  }
  return { left, top, width, height, maxHeight: height };
}
