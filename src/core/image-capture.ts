export interface ImageRect { left: number; top: number; width: number; height: number }
export interface ImageViewport { width: number; height: number; scrollX: number; scrollY: number; scale: number }
export const IMAGE_LIMITS = { minimumSide: 12, viewportPixels: 20_000_000, cropPixels: 4_000_000, maximumSide: 4096, text: 6000, timeout: 30_000, selectionTimeout: 60_000 } as const;

// imagePageUrl 检查value是否为普通网页地址，不接受浏览器内部页或含账号密码的地址
// 后台仅拿当前标签的真实URL调用，不把消息体中的URL当成新的截图目标
export function imagePageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
}

// imageViewport 校验value视口信息，拒绝非有限数值和正在进行的视觉缩放
// 页面缩放由真实截图像素与CSS宽高比例处理，触屏捏合缩放必须恢复后再框选
export function imageViewport(value: unknown): ImageViewport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('框选视口无效，请重新截图');
  const input = value as Record<string, unknown>;
  if (!['width', 'height', 'scrollX', 'scrollY', 'scale'].every((key) => typeof input[key] === 'number' && Number.isFinite(input[key]))) throw new Error('框选视口无效，请重新截图');
  const result = input as unknown as ImageViewport;
  if (result.width < 1 || result.height < 1 || result.width > 10000 || result.height > 10000 || result.width * result.height > IMAGE_LIMITS.viewportPixels || Math.abs(result.scale - 1) > 0.01) throw new Error('请恢复正常视口缩放后重新框选');
  return { width: result.width, height: result.height, scrollX: result.scrollX, scrollY: result.scrollY, scale: result.scale };
}

// imageRect 校验value裁剪框，viewport是当前真实视口，不接受越界或极小框选
// 不默默扩大到整页，也不把错误坐标裁剪成另一个用户未选择的区域
export function imageRect(value: unknown, viewport: ImageViewport): ImageRect {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('框选范围无效');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !['left', 'top', 'width', 'height'].includes(key)) || !['left', 'top', 'width', 'height'].every((key) => typeof input[key] === 'number' && Number.isFinite(input[key]))) throw new Error('框选范围无效');
  const rect = input as unknown as ImageRect;
  if (rect.left < 0 || rect.top < 0 || rect.width < IMAGE_LIMITS.minimumSide || rect.height < IMAGE_LIMITS.minimumSide || rect.left + rect.width > viewport.width + 0.5 || rect.top + rect.height > viewport.height + 0.5) throw new Error('请在当前可见页面内框选至少12像素的区域');
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

// sameImageViewport 核对before和after是否仍是同一页面位置，供截图前后复核使用
// 视口、滚动或视觉缩放变化都要求重新框选，不把旧坐标套到新页面
export function sameImageViewport(before: ImageViewport, after: ImageViewport): boolean {
  return Math.abs(before.width - after.width) <= 1 && Math.abs(before.height - after.height) <= 1
    && Math.abs(before.scrollX - after.scrollX) <= 1 && Math.abs(before.scrollY - after.scrollY) <= 1 && Math.abs(before.scale - after.scale) < 0.01;
}

// rectanglesOverlap 检查两个CSS矩形是否相交，left为框选，right为顶层iframe或敏感输入边界
// 只比较几何范围，不读取框架内容或输入值，接触边缘但没有面积相交时不拒绝
export function rectanglesOverlap(left: ImageRect, right: ImageRect): boolean {
  return left.left < right.left + right.width && left.left + left.width > right.left && left.top < right.top + right.height && left.top + left.height > right.top;
}

// cropImagePixels 把用户rect换算为截图像素，截图尺寸必须与真实viewport比例一致
// 输出最多四百万像素且单边不超过4096，低分辨率文字适度放大，所有运算均在本地
export function cropImagePixels(rect: ImageRect, viewport: ImageViewport, width: number, height: number) {
  if (![width, height].every((value) => Number.isInteger(value) && value > 0) || width * height > IMAGE_LIMITS.viewportPixels) throw new Error('截图尺寸过大，请缩小浏览器窗口后重试');
  const x = width / viewport.width; const y = height / viewport.height;
  if (Math.abs(x / y - 1) > 0.03) throw new Error('截图视口发生变化，请重新框选');
  const source = { left: Math.floor(rect.left * x), top: Math.floor(rect.top * y), width: Math.ceil(rect.width * x), height: Math.ceil(rect.height * y) };
  if (source.left + source.width > width) source.width = width - source.left;
  if (source.top + source.height > height) source.height = height - source.top;
  const scale = Math.min(2, Math.sqrt(IMAGE_LIMITS.cropPixels / (source.width * source.height)), IMAGE_LIMITS.maximumSide / Math.max(source.width, source.height));
  return { source, width: Math.max(1, Math.floor(source.width * scale)), height: Math.max(1, Math.floor(source.height * scale)) };
}
