import { describe, expect, it, vi } from 'vitest';
import { cropImagePixels, imagePageUrl, imageRect, imageViewport, rectanglesOverlap, sameImageViewport } from '../src/core/image-capture';
import { sanitizeImageSettings } from '../src/storage/image-settings';
vi.mock('wxt/browser', () => ({ browser: {} }));

const viewport = { width: 1000, height: 600, scrollX: 0, scrollY: 0, scale: 1 };
describe('本地图片框选边界', () => {
  it('只允许普通网页，拒绝浏览器内部页、文件与含凭据地址', () => {
    expect(imagePageUrl('https://example.test/page?a=1')).toBe('https://example.test/page?a=1');
    for (const value of ['chrome://settings', 'file:///secret.png', 'data:image/png,abc', 'https://name:password@example.test/', null]) expect(imagePageUrl(value)).toBeNull();
  });
  it('严格拒绝超界、极小、非有限和注入字段的框选，不静默扩大范围', () => {
    const valid = { left: 12, top: 18, width: 200, height: 70 }; expect(imageRect(valid, viewport)).toEqual(valid);
    for (const patch of [{ left: -1 }, { top: NaN }, { width: Infinity }, { width: 11 }, { height: 0 }, { left: 990 }, { screenshot: 'data:secret' }]) expect(() => imageRect({ ...valid, ...patch }, viewport)).toThrow();
  });
  it('滚动、调整窗口和视觉缩放都会要求重新框选', () => {
    expect(sameImageViewport(viewport, { ...viewport })).toBe(true);
    for (const patch of [{ width: 1050 }, { height: 500 }, { scrollX: 100 }, { scrollY: 50 }, { scale: 1.5 }]) expect(sameImageViewport(viewport, { ...viewport, ...patch })).toBe(false);
    for (const patch of [{ width: Infinity }, { width: 0 }, { scale: 2 }, { height: 10001 }]) expect(() => imageViewport({ ...viewport, ...patch })).toThrow();
  });
  it('不读取iframe或输入值，仅根据正面积交叉拒绝敏感区域', () => {
    const area = { left: 10, top: 10, width: 100, height: 100 };
    expect(rectanglesOverlap(area, { left: 40, top: 40, width: 30, height: 30 })).toBe(true);
    expect(rectanglesOverlap(area, { left: 110, top: 10, width: 30, height: 30 })).toBe(false);
  });
  it('按真实截图像素比例裁剪，适度放大小字且限制内存尺寸', () => {
    const crop = cropImagePixels({ left: 20, top: 30, width: 100, height: 50 }, viewport, 2000, 1200);
    expect(crop).toEqual({ source: { left: 40, top: 60, width: 200, height: 100 }, width: 400, height: 200 });
    const large = cropImagePixels({ left: 0, top: 0, width: 1000, height: 600 }, viewport, 4000, 2400);
    expect(large.width * large.height).toBeLessThanOrEqual(4_000_000); expect(Math.max(large.width, large.height)).toBeLessThanOrEqual(4096);
    expect(() => cropImagePixels({ left: 0, top: 0, width: 100, height: 100 }, viewport, 2000, 800)).toThrow('视口');
  });
  it('图片偏好不接受OCR网址、图片或Key字段，默认开启仍需主动框选', () => {
    expect(sanitizeImageSettings({ enabled: false, autoTranslate: false, endpoint: 'https://unsafe.test', apiKey: 'secret' })).toEqual({ enabled: false, autoTranslate: false });
    expect(sanitizeImageSettings(null)).toEqual({ enabled: true, autoTranslate: true });
  });
});
