import { detectLanguage, legacyEnglishSelection, type LanguageCode, type LanguageSettings } from './languages';

export interface SelectionRect { left: number; top: number; right: number; bottom: number; width: number; height: number }
export interface PageSelection { text: string; exact: string; context: string[]; rect: SelectionRect; range: Range; url: string; title: string; language?: LanguageCode }
// englishSelectionText 校验选区text，最多一千五百字符且拉丁字母主导，不把字符规则冒充语言识别模型
export function englishSelectionText(text: string): string | null {
  return legacyEnglishSelection(text);
}
function studySelection(text: string, settings?: LanguageSettings): { text: string; language: LanguageCode } | null {
  if (!settings || settings.enabled.length === 1 && settings.enabled[0] === 'en') {
    const english = englishSelectionText(text);
    return english ? { text: english, language: 'en' } : null;
  }
  if (text.length > 1500) return null;
  const normalized = text.replace(/\s+/g, ' ').trim();
  const language = detectLanguage(normalized, settings);
  return language ? { text: normalized, language } : null;
}
// selectionNodeExcluded 判断node是否属于编辑器或插件，跨ShadowRoot向host追溯，不读取输入框中的值
export function selectionNodeExcluded(node: Node | null): boolean {
  if (!node) return true;
  let element = node.nodeType === 1 ? node as Element : node.parentElement;
  while (element) {
    if (element.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],flowword-ui,flowword-selection-ui')) return true;
    const root = element.getRootNode(); element = 'host' in root ? (root as ShadowRoot).host : null;
  }
  return false;
}
// selectionPlacement 根据rect和屏幕尺寸摆放浮层，panel尺寸为预计值，始终限制在可视窗口内
export function selectionPlacement(rect: SelectionRect, viewport: { width: number; height: number }, panel: { width: number; height: number }): { left: number; top: number; width: number; maxHeight: number } {
  const margin = 12; const width = Math.max(0, Math.min(panel.width, viewport.width - margin * 2)); const maxHeight = Math.max(0, viewport.height - margin * 2); const height = Math.min(panel.height, maxHeight);
  return { left: Math.max(margin, Math.min(rect.left, viewport.width - width - margin)), top: Math.max(margin, Math.min(rect.bottom + 8 + height <= viewport.height - margin ? rect.bottom + 8 : rect.top - height - 8, viewport.height - height - margin)), width, maxHeight };
}
// capturePageSelection 读取selection真实Range，viewport只用于拒绝屏外选区，不读取整页或敏感编辑内容
export function capturePageSelection(selection: Selection | null, viewport: { width: number; height: number }, source: { url: string; title: string }, settings?: LanguageSettings): PageSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  if (selectionNodeExcluded(range.startContainer) || selectionNodeExcluded(range.endContainer) || selectionNodeExcluded(range.commonAncestorContainer)) return null;
  const ancestor = range.commonAncestorContainer as Node & Partial<ParentNode>;
  if (ancestor.querySelectorAll) for (const element of ancestor.querySelectorAll('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],flowword-ui,flowword-selection-ui')) if (range.intersectsNode(element)) return null;
  const exact = selection.toString().trim(); const picked = studySelection(exact, settings); if (!picked) return null;
  const { text, language } = picked;
  const rect = range.getBoundingClientRect();
  if (![rect.left, rect.top, rect.right, rect.bottom, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0 || rect.bottom < 0 || rect.right < 0 || rect.top > viewport.height || rect.left > viewport.width) return null;
  const context: string[] = [];
  if (range.startContainer === range.endContainer && range.startContainer.nodeType === 3) {
    const raw = range.startContainer.textContent ?? ''; const before = raw.slice(Math.max(0, range.startOffset - 250), range.startOffset); const after = raw.slice(range.endOffset, range.endOffset + 250);
    const sentence = (before.split(/[.!?]\s+|[。！？]\s*/).at(-1) ?? '') + exact + (after.split(/(?<=[.!?])\s+|(?<=[。！？])\s*/)[0] ?? '');
    const normalized = studySelection(sentence, settings);
    if (normalized?.language === language && normalized.text !== text && normalized.text.length <= 600) context.push(normalized.text);
  }
  return { text, exact, context, language, rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }, range: range.cloneRange(), url: source.url, title: source.title };
}
