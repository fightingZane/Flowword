import { selectionNodeExcluded, type SelectionRect } from './selection';
export interface HoverWord { text: string; rect: SelectionRect }
// hoverWordAt 读取doc坐标x/y处可见英文词，必须是真实文本命中，不读取编辑器或扫描整页
// caret API由浏览器提供，只有明确开启悬浮学习后调用，隐藏祖先与插件宿主均拒绝
export function hoverWordAt(doc: Document, x: number, y: number): HoverWord | null {
  const hit = doc.elementFromPoint(x, y); if (!hit || selectionNodeExcluded(hit)) return null;
  for (let element: Element | null = hit; element; element = element.parentElement) {
    const style = doc.defaultView?.getComputedStyle(element);
    if (element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true' || style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse' || style?.opacity === '0' || style?.contentVisibility === 'hidden') return null;
  }
  const caretDoc = doc as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null; caretRangeFromPoint?: (x: number, y: number) => Range | null };
  const position = caretDoc.caretPositionFromPoint?.(x, y); const caret = position ? null : caretDoc.caretRangeFromPoint?.(x, y);
  const node = position?.offsetNode ?? caret?.startContainer; const offset = position?.offset ?? caret?.startOffset;
  if (!node || node.nodeType !== 3 || offset === undefined || selectionNodeExcluded(node) || !hit.contains(node)) return null;
  const textStyle = node.parentElement ? doc.defaultView?.getComputedStyle(node.parentElement) : undefined;
  if ([textStyle?.color, textStyle?.getPropertyValue?.('-webkit-text-fill-color')].some((color) => color === 'transparent' || !!color && /^rgba\([^)]*,\s*0(?:\.0*)?\s*\)$/.test(color))) return null;
  const text = node.textContent ?? '';
  const windowStart = Math.max(0, offset - 61); const nearby = text.slice(windowStart, offset + 61);
  for (const match of nearby.matchAll(/[A-Za-z]+(?:[-'’][A-Za-z]+)*/g)) {
    const start = windowStart + match.index; const end = start + match[0].length;
    if (offset < start || offset > end || match[0].length < 2 || match[0].length > 60 || /[\p{L}\p{N}_]/u.test(text[start - 1] ?? '') || /[\p{L}\p{N}_]/u.test(text[end] ?? '')) continue;
    const range = doc.createRange(); range.setStart(node, start); range.setEnd(node, end);
    const rect = Array.from(range.getClientRects()).find((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return { text: match[0], rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } };
  }
  return null;
}
