export const PALETTE_KEYS = ['paper', 'ink', 'muted', 'line', 'green', 'wash', 'on-green'] as const;
// parseThemePalette 校验value颜色快照，只接受七种固定颜色字段，不允许CSS表达式或其他配置
export function parseThemePalette(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(PALETTE_KEYS.flatMap((key) => { const color = (value as Record<string, unknown>)[key]; return typeof color === 'string' && color.length <= 80 && /^(?:#[0-9a-f]{3,8}|rgba?\([\d.,%\s/]+\))$/i.test(color) ? [[key, color]] : []; }));
}

// surfacePalette 依据实际不透明背景和文字重新配出卡片层级，palette为白名单颜色快照
// 外层被深色样式覆盖时不沿用原浅色wash，无法解析的颜色保持原值
export function surfacePalette(palette: Record<string, string>): Record<string, string> {
  const rgb = (value: string | undefined): number[] | undefined => {
    if (!value) return;
    const hex = value.match(/^#([0-9a-f]{6})$/i);
    if (hex) return [0, 2, 4].map((index) => parseInt(hex[1]!.slice(index, index + 2), 16));
    const match = value.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i);
    if (match && (!match[4] || Number(match[4]) === 1)) return match.slice(1, 4).map(Number);
  };
  const paper = rgb(palette.paper); const ink = rgb(palette.ink);
  if (!paper || !ink) return palette;
  const mix = (ratio: number) => `rgb(${paper.map((value, index) => Math.round(value * (1 - ratio) + ink[index]! * ratio)).join(', ')})`;
  return { ...palette, wash: mix(.055), line: mix(.22), muted: mix(.75) };
}
