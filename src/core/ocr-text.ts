import { layoutOcrText } from './ocr-layout';

// mergeOcrLines 把 OCR 按行输出的文字合并成自然段，raw 为识别原文
// 复用 src/core/ocr-layout.ts 的统一版面切块规则：空行分段、行尾断词拼接、标题/列表/代码行保留换行
export function mergeOcrLines(raw: string): string {
  return layoutOcrText(raw).text;
}
