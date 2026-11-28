import type { ImageRect } from './image-capture';

export interface Box { x: number; y: number; width: number; height: number }
export interface CaptureCardLayout { card: Box; imageBox: Box; margin: number; maxHeight: number }

export const CAPTURE_CARD = { minWidth: 380, maxWidth: 560, padding: 8, margin: 16, gap: 16, edge: 12, imageMaxHeight: 220, imageMaxScale: 1.5, bodyEstimate: 240 } as const;

// captureCardLayout 计算框选结果卡的位置与顶部图片区域，area 为选区，viewport 为所在屏幕可用尺寸
// 卡片宽度跟选区宽度走（380–560），高度先按估计值摆放、随后贴合内容，最高到屏幕可用高度（maxHeight）；
// 优先放在选区右侧，右侧放不下放左侧，再不行贴近选区放在屏幕内；图片等比缩放到卡片内宽，不超过 220 高、不放大超过 1.5 倍
export function captureCardLayout(area: ImageRect, viewport: { width: number; height: number }): CaptureCardLayout {
  const { padding, gap, edge } = CAPTURE_CARD;
  const width = Math.min(Math.max(Math.round(area.width + padding * 2), CAPTURE_CARD.minWidth), Math.max(CAPTURE_CARD.minWidth, Math.min(CAPTURE_CARD.maxWidth, viewport.width - edge * 2)));
  const maxHeight = Math.max(240, viewport.height - edge * 2);
  const inner = width - padding * 2;
  const scale = Math.min(inner / Math.max(1, area.width), CAPTURE_CARD.imageMaxHeight / Math.max(1, area.height), CAPTURE_CARD.imageMaxScale);
  const imageWidth = Math.max(1, Math.round(area.width * scale)); const imageHeight = Math.max(1, Math.round(area.height * scale));
  const height = Math.min(maxHeight, imageHeight + padding * 2 + CAPTURE_CARD.bodyEstimate);
  let x = area.left + area.width + gap;
  if (x + width > viewport.width - edge) x = area.left - gap - width;
  if (x < edge) x = Math.max(edge, Math.min(area.left, viewport.width - width - edge));
  const y = Math.max(edge, Math.min(area.top - padding, viewport.height - height - edge));
  return { card: { x: Math.round(x), y: Math.round(y), width, height }, imageBox: { x: padding + Math.round((inner - imageWidth) / 2), y: padding, width: imageWidth, height: imageHeight }, margin: CAPTURE_CARD.margin, maxHeight };
}
