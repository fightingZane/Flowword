import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const REPO = process.env.GITHUB_REPOSITORY || 'fightingZane/Flowword';
const OUT_DIR = resolve(process.argv[2] || 'docs/assets');

// 去掉会被 GitHub raw.githubusercontent.com CSP（default-src 'none'）拦截的 <image> 元素与孤立 clipPath，
// 保留纯矢量曲线、坐标轴与内嵌手绘字体，避免在 GitHub 页面上出现裂图方块。
export function sanitizeSvgForGitHub(svg) {
  let out = svg.replace(/<image\b[^>]*\/?>/gi, '');
  // 同时移除左下/右下依赖小图标的 star-history.com 水印文字，使标题与画布完全对称
  out = out.replace(/<text\b[^>]*>\s*star-history\.com\s*<\/text>/gi, '');
  // 去掉不再被引用的 clipPath 及其空容器
  const clipIds = [...out.matchAll(/<clipPath\s+id="([^"]+)"[^>]*>[\s\S]*?<\/clipPath>/gi)].map((m) => m[1]);
  for (const id of clipIds) {
    if (!out.includes(`url(#${id})`)) {
      out = out.replace(new RegExp(`<clipPath\\s+id="${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>[\\s\\S]*?<\\/clipPath>`, 'gi'), '');
    }
  }
  out = out.replace(/<svg>\s*<defs>\s*<\/defs>\s*<\/svg>/gi, '');
  out = out.replace(/<defs>\s*<\/defs>/gi, '');
  // 修正顶部标题因移除左侧 22px 头像后的轻微右偏（如存在固定 x 偏移则居中）
  out = out.replace(/(<text\b[^>]*>)\s*Star History\s*(<\/text>)/i, (full, open, close) => {
    const centered = open.includes('x="')
      ? open.replace(/\bx="[^"]*"/, 'x="50%"')
      : open.replace('<text', '<text x="50%"');
    const withAnchor = centered.includes('text-anchor=')
      ? centered.replace(/text-anchor="[^"]*"/, 'text-anchor="middle"')
      : centered.replace('<text', '<text text-anchor="middle"');
    return `${withAnchor}Star History${close}`;
  });
  return out;
}

async function fetchSvg(theme) {
  const suffix = theme === 'dark' ? '&theme=dark' : '';
  const url = `https://api.star-history.com/svg?repos=${encodeURIComponent(REPO)}&type=Date${suffix}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'FloWord-Star-History-Bot' }, signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const text = await res.text();
  if (!text.trim().startsWith('<svg') || text.length < 5000) {
    throw new Error(`Invalid SVG payload (${text.length} bytes) from ${url}`);
  }
  return sanitizeSvgForGitHub(text);
}

await mkdir(OUT_DIR, { recursive: true });
let changed = false;
for (const theme of ['dark', 'light']) {
  const svg = await fetchSvg(theme);
  const target = resolve(OUT_DIR, `star-history-${theme}.svg`);
  const prev = await readFile(target, 'utf8').catch(() => '');
  if (prev !== svg) {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, svg, 'utf8');
    changed = true;
    console.log(`Updated ${target} (${Math.round(svg.length / 1024)} KB)`);
  } else {
    console.log(`Unchanged ${target}`);
  }
}
if (!changed) console.log('Star History SVGs are already up to date.');
