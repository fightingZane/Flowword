import { splitSentences } from './sentence';

export interface OcrLineInput {
  text: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

export type OcrBlockKind = 'heading' | 'paragraph' | 'list' | 'code';
export type CaptureDisplayMode = 'bilingual' | 'original' | 'translation';
export type CaptureDefaultView = 'lookup' | 'stacked' | 'bilingual';

export interface OcrBlock {
  id: string;
  kind: OcrBlockKind;
  text: string;
  marker?: string;
  level: number;
  translatable: boolean;
}

export interface TranslationUnit {
  id: string;
  blockId: string;
  kind: OcrBlockKind;
  text: string;
  marker?: string;
  level: number;
  translatable: boolean;
}

export interface OcrLayoutResult {
  blocks: OcrBlock[];
  units: TranslationUnit[];
  text: string;
  defaultMode: CaptureDefaultView;
}

interface NormalizedLine {
  raw: string;
  text: string;
  indentSpaces: number;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  blankBefore: boolean;
}

const CODE_COMMAND_RE = /^(?:\$\s+|>\s+|PS[> ]\s*|[A-Za-z]:\\|\.{1,2}[\\/]|(?:npm|npx|node|git|dotnet|python|pip|cargo|powershell|pwsh|curl|wxt|cd|ls|dir|cat|echo|export|import|const|let|var|function|class|interface|type|public|private|internal|protected|static|async|return|#include)\s+)/;
const FILE_REF_TOKEN_RE = /^(?:[A-Za-z0-9_.-]+[\\/])*[A-Za-z0-9_-]+\.(?:cpp|cc|cxx|c|h|hpp|cs|ts|tsx|js|jsx|mjs|cjs|json|ps1|sh|py|rs|go|java|kt|md|yaml|yml|toml|xml|html|css|sql|exe|dll|csproj|sln)(?::\d+(?::\d+)?)?$/i;
const PROSE_STOP_WORDS = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'to', 'of', 'in', 'for', 'on', 'with', 'that', 'this', 'can', 'will', 'should', 'must', 'have', 'has', 'had', 'not', 'but', 'and', 'or', 'if', 'when', 'from', 'into', 'about', 'after', 'before', 'without']);

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

// isCodeLine 判断单行是否为代码、命令行或纯文件位置（如 MainWindow.cpp:588、build.ps1），不误判夹带文件名的普通英文句子
export function isCodeLine(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  // 纯文件名或路径列表（可逗号/空格分隔），例如 "MainWindow.cpp:588" 或 "commands.json:38"
  const tokens = trimmed.split(/\s+/);
  if (tokens.length <= 3 && tokens.every((token) => FILE_REF_TOKEN_RE.test(token.replace(/^[,`"'(\[]+|[,`"'.)\]]+$/g, '')))) {
    return true;
  }
  if (CODE_COMMAND_RE.test(trimmed)) return true;
  if (/^\s*```/.test(trimmed)) return true;
  // 明显代码行：以 ; { } 结尾或含 :: / => / === / !== / -> / && / || 且自然语言虚词极少
  const words = trimmed.toLowerCase().match(/[a-z]+/g) ?? [];
  const proseCount = words.filter((word) => PROSE_STOP_WORDS.has(word)).length;
  const hasCodeOps = /(?:=>|===|!==|::|->|&&|\|\||;\s*$|[{}]\s*$|\b[a-z_][a-z0-9_]*\([^)]*\)\s*[;{]?$)/i.test(trimmed);
  if (hasCodeOps && proseCount <= 1) return true;
  const symbols = (trimmed.match(/[{}()[\];=<>\\/`|~$@#^*]/g) ?? []).length;
  if (symbols >= 4 && symbols / trimmed.length >= 0.14 && proseCount <= 1) return true;
  return false;
}

interface MarkerMatch {
  marker: string;
  body: string;
  ordered: boolean;
  ambiguous: boolean;
}

function matchMarker(text: string): MarkerMatch | null {
  const trimmed = text.trim();
  // 标准列表圆点与短横线
  const stdBullet = trimmed.match(/^([-•*·▪●◦‣⁃])\s+(.+)$/);
  if (stdBullet) return { marker: '•', body: stdBullet[2]!.trim(), ordered: false, ambiguous: false };
  // OCR 把实心/空心圆点认成 « » © ® ° ¤ ■ □ ○ ◯ ◇ ◆，有时吞掉后面的空格（如 «The firmware）
  const ocrGlyph = trimmed.match(/^([•▪●◦‣⁃«»©®°¤■□○◯◇◆])\s*([A-Za-z0-9`"'([].*)$/);
  if (ocrGlyph) return { marker: '•', body: ocrGlyph[2]!.trim(), ordered: false, ambiguous: false };
  // 编号列表：1. / 1) / (1) / a. / a)
  const ordered = trimmed.match(/^(\d{1,3}[.)]|\(\d{1,3}\)|[a-z][.)])\s+(.+)$/);
  if (ordered) return { marker: ordered[1]!, body: ordered[2]!.trim(), ordered: true, ambiguous: false };
  // OCR 把圆点认成 + / o / O / e / 0（需要结合上下文或缩进确认，避免误伤普通句首）
  const plus = trimmed.match(/^\+\s+(.+)$/);
  if (plus && !/^\+\+/.test(trimmed)) return { marker: '•', body: plus[1]!.trim(), ordered: false, ambiguous: true };
  const letterDot = trimmed.match(/^([oOe0])\s+(.+)$/);
  if (letterDot) return { marker: '•', body: letterDot[2]!.trim(), ordered: false, ambiguous: true };
  return null;
}

function joinSoftLine(previous: string, next: string): string {
  if (!previous) return next;
  if (/[A-Za-z]-$/.test(previous) && /^[a-z]/.test(next)) return previous.slice(0, -1) + next;
  return `${previous} ${next}`;
}

function endsWithSentencePunctuation(text: string): boolean {
  return /[.!?:]["'”’)\]]*$/.test(text.trim());
}

function isShortHeadingCandidate(text: string, widerLineLength: number): boolean {
  const trimmed = text.trim();
  const words = trimmed.split(/\s+/);
  if (!trimmed || words.length > 10 || trimmed.length > 88) return false;
  if (/^[A-Z][^.!?,;:]*$/.test(trimmed) && words.length <= 6 && (widerLineLength === 0 || trimmed.length < widerLineLength * 0.65)) return true;
  if (/:$/.test(trimmed) && words.length <= 6 && trimmed.length <= 48) return true;
  return false;
}

// layoutOcrLines 按每行文字和可选几何位置把 OCR 结果切分成标题、段落、列表项（含层级）和代码行
// 扩展图片框选与桌面框选共用同一份切块规则，保证两端结果一致
export function layoutOcrLines(input: OcrLineInput[]): OcrLayoutResult {
  const normalized: NormalizedLine[] = [];
  let sawBlank = false;
  for (const item of input) {
    const raw = String(item.text ?? '').replace(/\r/g, '');
    const indentSpaces = raw.replace(/\t/g, '  ').match(/^ */)?.[0].length ?? 0;
    const text = raw.replace(/[ \t]+/g, ' ').trim();
    if (!text) { sawBlank = true; continue; }
    normalized.push({
      raw,
      text,
      indentSpaces,
      left: Number.isFinite(item.left) ? item.left : undefined,
      top: Number.isFinite(item.top) ? item.top : undefined,
      width: Number.isFinite(item.width) ? item.width : undefined,
      height: Number.isFinite(item.height) ? item.height : undefined,
      blankBefore: sawBlank,
    });
    sawBlank = false;
  }
  if (!normalized.length) return { blocks: [], units: [], text: '', defaultMode: 'stacked' };

  const hasGeo = normalized.filter((l) => l.left !== undefined && l.top !== undefined && l.height !== undefined && l.height > 0).length >= Math.max(1, Math.ceil(normalized.length * 0.6));
  const heights = normalized.map((l) => l.height ?? 0).filter((h) => h > 0);
  const typicalHeight = heights.length ? median(heights) : 20;
  const widths = normalized.map((l) => l.width ?? 0).filter((w) => w > 0);
  const typicalWidth = widths.length ? Math.max(...widths) : 0;
  const lefts = normalized.map((l) => l.left).filter((x): x is number => x !== undefined);
  const baseLeft = lefts.length ? Math.min(...lefts) : 0;
  const baseIndentSpaces = Math.min(...normalized.map((l) => l.indentSpaces));

  // 计算相邻行正常行距中位数，用于放宽紧凑排版下的换段门槛
  const positiveGaps: number[] = [];
  for (let i = 1; i < normalized.length; i++) {
    const prev = normalized[i - 1]!;
    const curr = normalized[i]!;
    if (prev.top !== undefined && prev.height !== undefined && curr.top !== undefined) {
      const gap = curr.top - (prev.top + prev.height);
      if (gap >= -typicalHeight * 0.2 && gap <= typicalHeight * 1.2) positiveGaps.push(Math.max(0, gap));
    }
  }
  const typicalGap = positiveGaps.length ? median(positiveGaps) : typicalHeight * 0.25;
  const paragraphGapThreshold = Math.max(typicalHeight * 0.55, typicalGap * 1.65);

  const hasHangingIndent = (index: number): boolean => {
    const curr = normalized[index]!;
    const next = normalized[index + 1];
    if (!next || next.blankBefore) return false;
    if (hasGeo && curr.left !== undefined && next.left !== undefined) {
      return next.left >= curr.left + typicalHeight * 0.35;
    }
    return next.indentSpaces >= curr.indentSpaces + 2;
  };

  // 第一遍：确定每行是否带列表符号（含 OCR 误认圆点还原）
  const markers: (MarkerMatch | null)[] = normalized.map((line, i) => {
    const m = matchMarker(line.text);
    if (!m) return null;
    if (!m.ambiguous) return m;
    const isPlus = line.text.startsWith('+');
    const prev = normalized[i - 1];
    const next = normalized[i + 1];
    const indented = hasGeo && line.left !== undefined ? line.left >= baseLeft + typicalHeight * 0.45 : line.indentSpaces >= 2;
    const hanging = hasHangingIndent(i);
    const prevLooksListOrHeading = !!prev && (Boolean(matchMarker(prev.text)) || /[:)]$/.test(prev.text));
    const nextLooksBullet = !!next && Boolean(matchMarker(next.text));
    if (isPlus) {
      if (hanging || indented || prevLooksListOrHeading || nextLooksBullet || /[A-Za-z]{2}/.test(m.body)) return m;
      return null;
    }
    // 字母 o/O/e/0 误认圆点需要明确版面证据（悬挂缩进，或缩进且前后有列表/标题）
    if (hanging || (indented && (prevLooksListOrHeading || nextLooksBullet))) return m;
    return null;
  });

  // 收集列表左边距聚类，推算嵌套层级
  const listLeftStops: number[] = [];
  if (hasGeo) {
    const rawStops = normalized
      .filter((_, i) => markers[i] !== null)
      .map((l) => l.left)
      .filter((x): x is number => x !== undefined)
      .sort((a, b) => a - b);
    for (const x of rawStops) {
      if (!listLeftStops.length || x - listLeftStops[listLeftStops.length - 1]! > typicalHeight * 0.65) {
        listLeftStops.push(x);
      }
    }
  }

  const levelOf = (line: NormalizedLine, isList: boolean, underHeading: boolean): number => {
    if (hasGeo && line.left !== undefined) {
      if (isList && listLeftStops.length > 0) {
        let stopIndex = 0;
        let bestDist = Infinity;
        listLeftStops.forEach((stop, idx) => {
          const dist = Math.abs(line.left! - stop);
          if (dist < bestDist) { bestDist = dist; stopIndex = idx; }
        });
        const indentedFromBase = line.left >= baseLeft + typicalHeight * 0.45;
        return Math.min(3, stopIndex + (underHeading && indentedFromBase && stopIndex === 0 ? 1 : 0));
      }
      const delta = line.left - baseLeft;
      return delta >= typicalHeight * 0.45 ? Math.min(3, Math.max(1, Math.round(delta / Math.max(12, typicalHeight * 0.9)))) : 0;
    }
    const spaceLevel = Math.min(3, Math.floor(Math.max(0, line.indentSpaces - baseIndentSpaces) / 2));
    if (isList && underHeading && spaceLevel === 0) return 1;
    return spaceLevel;
  };

  interface DraftBlock {
    kind: OcrBlockKind;
    text: string;
    marker?: string;
    level: number;
    translatable: boolean;
    startLeft?: number;
    lastLeft?: number;
    lastBottom?: number;
    lastWidth?: number;
    lastHeight?: number;
    hadBlankBefore: boolean;
  }

  const drafts: DraftBlock[] = [];
  let inNumberedSection = false;
  const maxBodyLength = Math.max(0, ...normalized.slice(1).map((l) => l.text.length));

  for (let i = 0; i < normalized.length; i++) {
    const line = normalized[i]!;
    const marker = markers[i];
    const next = normalized[i + 1];
    const nextMarker = markers[i + 1];
    const prevDraft = drafts[drafts.length - 1];
    const gap = hasGeo && prevDraft?.lastBottom !== undefined && line.top !== undefined ? line.top - prevDraft.lastBottom : 0;
    const largeGap = line.blankBefore || (hasGeo && prevDraft?.lastBottom !== undefined && gap > paragraphGapThreshold);
    const taller = hasGeo && line.height !== undefined && line.height > typicalHeight * 1.18;

    // 1. 代码 / 文件路径行：原样保留，不合并、不翻译
    if (!marker && isCodeLine(line.text)) {
      drafts.push({
        kind: 'code',
        text: line.text,
        level: levelOf(line, false, inNumberedSection),
        translatable: false,
        startLeft: line.left,
        lastLeft: line.left,
        lastBottom: line.top !== undefined && line.height !== undefined ? line.top + line.height : undefined,
        lastWidth: line.width,
        lastHeight: line.height,
        hadBlankBefore: largeGap,
      });
      continue;
    }

    // 2. 编号标题（如 "1. Fix first (P0)" 或 "2. Stop commands can be blocked." 后跟圆点子项或字号更大）
    if (marker?.ordered && line.text.split(/\s+/).length <= 14 && line.text.length <= 96) {
      const nextIndented = !!next && (
        (hasGeo && line.left !== undefined && next.left !== undefined && next.left >= line.left + typicalHeight * 0.4) ||
        next.indentSpaces >= line.indentSpaces + 2
      );
      const nextIsBullet = !!nextMarker && !nextMarker.ordered;
      if (taller || nextIsBullet || (nextIndented && !next?.blankBefore)) {
        inNumberedSection = true;
        drafts.push({
          kind: 'heading',
          text: line.text,
          level: 0,
          translatable: true,
          startLeft: line.left,
          lastLeft: line.left,
          lastBottom: line.top !== undefined && line.height !== undefined ? line.top + line.height : undefined,
          lastWidth: line.width,
          lastHeight: line.height,
          hadBlankBefore: largeGap,
        });
        continue;
      }
    }

    // 3. 列表项
    if (marker) {
      const bodyIsCode = isCodeLine(marker.body);
      const level = levelOf(line, true, inNumberedSection && !marker.ordered);
      drafts.push({
        kind: bodyIsCode ? 'code' : 'list',
        text: bodyIsCode ? `${marker.marker} ${marker.body}` : marker.body,
        marker: bodyIsCode ? undefined : marker.marker,
        level,
        translatable: !bodyIsCode,
        startLeft: line.left,
        lastLeft: line.left,
        lastBottom: line.top !== undefined && line.height !== undefined ? line.top + line.height : undefined,
        lastWidth: line.width,
        lastHeight: line.height,
        hadBlankBefore: largeGap,
      });
      continue;
    }

    // 4. 独立短标题（字号更大，或段首短标题后接正文/列表）
    const atBlockStart = !prevDraft || largeGap || prevDraft.kind === 'list' || prevDraft.kind === 'code';
    const nextWider = next ? next.text.length : maxBodyLength;
    if (atBlockStart && next && (taller && line.text.split(/\s+/).length <= 14 || isShortHeadingCandidate(line.text, i === 0 ? maxBodyLength : nextWider))) {
      inNumberedSection = false;
      drafts.push({
        kind: 'heading',
        text: line.text,
        level: levelOf(line, false, false),
        translatable: true,
        startLeft: line.left,
        lastLeft: line.left,
        lastBottom: line.top !== undefined && line.height !== undefined ? line.top + line.height : undefined,
        lastWidth: line.width,
        lastHeight: line.height,
        hadBlankBefore: largeGap,
      });
      continue;
    }

    // 5. 续行判断：合并到上一个列表项（悬挂缩进）或上一个段落（同左边距软换行）
    if (prevDraft && !largeGap && (prevDraft.kind === 'list' || prevDraft.kind === 'paragraph')) {
      const sameColumn = !hasGeo || prevDraft.lastLeft === undefined || line.left === undefined
        || Math.abs(line.left - prevDraft.lastLeft) <= typicalHeight * 0.65;
      const hangingContinuation = prevDraft.kind === 'list' && (
        (hasGeo && prevDraft.startLeft !== undefined && line.left !== undefined && line.left >= prevDraft.startLeft + typicalHeight * 0.25)
        || (!hasGeo && line.indentSpaces >= 2)
        || (sameColumn && !endsWithSentencePunctuation(prevDraft.text))
      );
      const prevShortEnded = hasGeo && typicalWidth > 0 && prevDraft.lastWidth !== undefined
        && prevDraft.lastWidth < typicalWidth * 0.68
        && endsWithSentencePunctuation(prevDraft.text)
        && /^[A-Z"'(]/.test(line.text);
      const firstLineIndentBreak = hasGeo && prevDraft.kind === 'paragraph' && prevDraft.lastLeft !== undefined && line.left !== undefined
        && line.left > prevDraft.lastLeft + typicalHeight * 0.75
        && endsWithSentencePunctuation(prevDraft.text);
      const outdentBreak = hasGeo && prevDraft.kind === 'list' && prevDraft.startLeft !== undefined && line.left !== undefined
        && line.left < prevDraft.startLeft - typicalHeight * 0.45;
      // 段落首行缩进后的第二行回到左边界（正常续行，不断段）
      const afterFirstLineIndent = prevDraft.kind === 'paragraph' && hasGeo && prevDraft.startLeft !== undefined && line.left !== undefined
        && line.left < prevDraft.startLeft - typicalHeight * 0.5 && !endsWithSentencePunctuation(prevDraft.text);

      if (prevDraft.kind === 'list' && hangingContinuation && !outdentBreak) {
        prevDraft.text = joinSoftLine(prevDraft.text, line.text);
        prevDraft.lastLeft = line.left;
        prevDraft.lastBottom = line.top !== undefined && line.height !== undefined ? line.top + line.height : prevDraft.lastBottom;
        prevDraft.lastWidth = line.width;
        continue;
      }
      if (prevDraft.kind === 'paragraph' && (sameColumn || afterFirstLineIndent) && !firstLineIndentBreak && !prevShortEnded) {
        prevDraft.text = joinSoftLine(prevDraft.text, line.text);
        prevDraft.lastLeft = line.left;
        prevDraft.lastBottom = line.top !== undefined && line.height !== undefined ? line.top + line.height : prevDraft.lastBottom;
        prevDraft.lastWidth = line.width;
        continue;
      }
    }

    // 6. 新段落
    if (hasGeo && line.left !== undefined && line.left <= baseLeft + typicalHeight * 0.45) inNumberedSection = false;
    drafts.push({
      kind: 'paragraph',
      text: line.text,
      level: levelOf(line, false, inNumberedSection),
      translatable: true,
      startLeft: line.left,
      lastLeft: line.left,
      lastBottom: line.top !== undefined && line.height !== undefined ? line.top + line.height : undefined,
      lastWidth: line.width,
      lastHeight: line.height,
      hadBlankBefore: largeGap,
    });
  }

  const blocks: OcrBlock[] = drafts.map((draft, index) => ({
    id: `b${index + 1}`,
    kind: draft.kind,
    text: draft.text,
    ...(draft.marker ? { marker: draft.marker } : {}),
    level: draft.level,
    translatable: draft.translatable,
  }));
  const units = buildTranslationUnits(blocks);
  return {
    blocks,
    units,
    text: formatOcrBlocks(blocks),
    defaultMode: defaultCaptureDisplayMode(blocks, units),
  };
}

// layoutOcrText 从纯换行文本按同一规则切块（无几何位置时退化为缩进、空行和符号判断）
export function layoutOcrText(raw: string): OcrLayoutResult {
  const lines = String(raw ?? '').replace(/\r\n?/g, '\n').split('\n').map((text) => ({ text }));
  return layoutOcrLines(lines);
}

// buildTranslationUnits 把切好的块拆成翻译单位：标题与列表项各自独立，长段落按 2–3 句（不超过约 60 词）分组，代码原样跳过
export function buildTranslationUnits(blocks: OcrBlock[]): TranslationUnit[] {
  const units: TranslationUnit[] = [];
  let seq = 1;
  for (const block of blocks) {
    if (!block.translatable || block.kind !== 'paragraph') {
      units.push({
        id: `u${seq++}`,
        blockId: block.id,
        kind: block.kind,
        text: block.text,
        ...(block.marker ? { marker: block.marker } : {}),
        level: block.level,
        translatable: block.translatable,
      });
      continue;
    }
    const sentences = splitSentences(block.text);
    const totalWords = block.text.split(/\s+/).filter(Boolean).length;
    if (sentences.length <= 3 && totalWords <= 60) {
      units.push({
        id: `u${seq++}`,
        blockId: block.id,
        kind: block.kind,
        text: block.text,
        level: block.level,
        translatable: true,
      });
      continue;
    }
    let group: string[] = [];
    let groupWords = 0;
    const flush = () => {
      if (!group.length) return;
      units.push({
        id: `u${seq++}`,
        blockId: block.id,
        kind: block.kind,
        text: group.join(' '),
        level: block.level,
        translatable: true,
      });
      group = [];
      groupWords = 0;
    };
    for (const sentence of sentences) {
      const words = sentence.split(/\s+/).filter(Boolean).length;
      if (group.length > 0 && (group.length >= 3 || (groupWords + words > 60 && group.length >= 1))) {
        flush();
      }
      group.push(sentence);
      groupWords += words;
    }
    flush();
  }
  return units;
}

// defaultCaptureDisplayMode 已定规则：<=4 词短语走查词，1 组保持上原文下译文，2 组及以上默认对照
export function defaultCaptureDisplayMode(blocks: OcrBlock[], units: TranslationUnit[]): CaptureDefaultView {
  const translatable = units.filter((u) => u.translatable);
  const plain = blocks.map((b) => b.text).join(' ').trim();
  const words = plain ? plain.split(/\s+/).length : 0;
  if (blocks.length <= 1 && translatable.length <= 1 && words > 0 && words <= 4 && !/[.!?]$/.test(plain)) return 'lookup';
  if (translatable.length >= 2 || blocks.length >= 2) return 'bilingual';
  return 'stacked';
}

function blockPrefix(block: { kind: OcrBlockKind; marker?: string; level: number }): string {
  const indent = block.level > 0 ? '  '.repeat(block.level) : '';
  return block.kind === 'list' ? `${indent}${block.marker ?? '•'} ` : indent;
}

function separatorBetween(prev: { kind: OcrBlockKind; blockId?: string }, next: { kind: OcrBlockKind; blockId?: string }): string {
  if (prev.blockId && next.blockId && prev.blockId === next.blockId) return '\n';
  if (prev.kind === 'heading') return '\n';
  if (prev.kind === 'list' && (next.kind === 'list' || next.kind === 'code')) return '\n';
  if (prev.kind === 'code' && next.kind === 'code') return '\n';
  if (prev.kind === 'paragraph' && next.kind === 'list') return '\n';
  return '\n\n';
}

// formatOcrBlocks 把切块结果拼回保留换行、缩进和列表符号的纯文本，供复制原文与静默识别使用
export function formatOcrBlocks(blocks: OcrBlock[]): string {
  let out = '';
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (i > 0) out += separatorBetween(blocks[i - 1]!, block);
    out += blockPrefix(block) + block.text;
  }
  return out;
}

// formatTranslationText 按块层级输出纯译文（代码行原样保留）
export function formatTranslationText(units: TranslationUnit[], translations: Record<string, string>): string {
  let out = '';
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]!;
    const line = unit.translatable ? (translations[unit.id]?.trim() || '') : unit.text;
    if (!line) continue;
    if (out) out += separatorBetween(units[i - 1]!, unit);
    out += blockPrefix(unit) + line;
  }
  return out;
}

// formatBilingualText 按组交替输出原文和中文译文，缩进与列表层级与原截图一致
export function formatBilingualText(units: TranslationUnit[], translations: Record<string, string>): string {
  let out = '';
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]!;
    if (i > 0) out += '\n\n';
    const indent = unit.level > 0 ? '  '.repeat(unit.level) : '';
    out += blockPrefix(unit) + unit.text;
    const translated = unit.translatable ? translations[unit.id]?.trim() : '';
    if (translated) out += `\n${indent}${translated}`;
  }
  return out;
}
