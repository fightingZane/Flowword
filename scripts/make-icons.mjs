import { access, mkdir, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';

// 通过零依赖矢量采样生成 FloWord（A4 词本丝带 v2）多尺寸 PNG 与多分辨率 Windows ICO 图标
// 所有尺寸（含 16px）均保留暖金书签带；小尺寸（<=32px）采用满框、像素对齐书签与锐化抗锯齿，保证托盘与工具栏锐利清晰
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, content) {
  const label = Buffer.from(type);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(content.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(Buffer.concat([label, content])));
  return Buffer.concat([size, label, content, check]);
}

function sampleCubic(p0, p1, p2, p3, steps = 28) {
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    pts.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return pts;
}

function sampleQuad(p0, p1, p2, steps = 16) {
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    pts.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return pts;
}

function polylineSegments(points) {
  const segs = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy || 1;
    segs.push([a[0], a[1], dx, dy, len2, Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])]);
  }
  return segs;
}

function makeGeometry(size) {
  const small = size <= 24;
  const inset = size <= 32 ? 0 : 0.8;
  const cornerR = size <= 32 ? 7.0 : 7.2;

  // 小尺寸（16/20/24px）铺满画布并略微收紧横笔右端，为书签与 w 中峰留出干净蓝底对比
  const fwPoints = small
    ? [
      [17.4, 7.2],
      ...sampleCubic([17.4, 7.2], [14.8, 5.4], [10.8, 6.1], [10.1, 10.3]),
      [7.8, 22.0],
      ...sampleCubic([7.8, 22.0], [7.2, 25.3], [10.8, 26.0], [12.5, 23.1]),
      [15.6, 17.2],
      ...sampleQuad([15.6, 17.2], [16.4, 15.6], [17.2, 17.2]),
      [19.3, 23.0],
      ...sampleCubic([19.3, 23.0], [20.3, 25.8], [23.5, 25.8], [24.6, 22.7]),
      [26.9, 13.8],
    ]
    : [
      [17.6, 7.6],
      ...sampleCubic([17.6, 7.6], [15.2, 6.0], [11.4, 6.6], [10.7, 10.5]),
      [8.6, 21.4],
      ...sampleCubic([8.6, 21.4], [8.0, 24.4], [11.3, 25.1], [12.9, 22.4]),
      [15.7, 16.9],
      ...sampleQuad([15.7, 16.9], [16.4, 15.5], [17.1, 16.9]),
      [19.0, 22.4],
      ...sampleCubic([19.0, 22.4], [19.9, 25.0], [22.8, 25.0], [23.8, 22.1]),
      [25.7, 14.2],
    ];
  const bar = small ? [[4.5, 13.9], [11.6, 13.9]] : [[5.6, 14.2], [12.6, 14.2]];
  const strokeSegments = [...polylineSegments(fwPoints), ...polylineSegments(bar)];
  const strokeR = size <= 16 ? 1.56 : small ? 1.52 : 1.475;
  const strokeR2 = strokeR * strokeR;

  // 像素对齐的暖金书签带：在 16/20/24/32px 下左右边界严格落于整数物理像素，彻底消除发虚绿边
  const snap = (v) => size <= 32 ? Math.round(v * size / 32) * 32 / size : v;
  const rx0 = snap(small ? 20.0 : 20.5);
  const rx1 = snap(small ? 26.0 : 24.9);
  const rMid = (rx0 + rx1) / 2;
  const ryBottom = small ? 10.6 : 10.0;
  const ryNotch = small ? 8.6 : 9.15;
  const ribbonPoly = [
    [rx0, inset], [rx1, inset], [rx1, ryBottom],
    ...sampleCubic([rx1, ryBottom], [rx1, ryBottom + 0.5], [rx1 - 0.55, ryBottom + 0.8], [rx1 - 0.95, ryBottom + 0.42], 10),
    [rMid, ryNotch], [rx0 + 0.95, ryBottom + 0.42],
    ...sampleCubic([rx0 + 0.95, ryBottom + 0.42], [rx0 + 0.55, ryBottom + 0.8], [rx0, ryBottom + 0.5], [rx0, ryBottom], 10),
  ];

  return {
    inset,
    cornerR,
    hitStroke(px, py) {
      if (px < 2.6 || px > 29.0 || py < 4.0 || py > 27.8) return false;
      for (let i = 0; i < strokeSegments.length; i++) {
        const s = strokeSegments[i];
        if (px < s[5] - strokeR || px > s[6] + strokeR || py < s[7] - strokeR || py > s[8] + strokeR) continue;
        const t = Math.max(0, Math.min(1, ((px - s[0]) * s[2] + (py - s[1]) * s[3]) / s[4]));
        const ex = px - s[0] - s[2] * t;
        const ey = py - s[1] - s[3] * t;
        if (ex * ex + ey * ey <= strokeR2) return true;
      }
      return false;
    },
    hitRibbon(px, py) {
      if (px < rx0 - 0.05 || px > rx1 + 0.05 || py < inset - 0.05 || py > ryBottom + 1.0) return false;
      let inside = false;
      for (let i = 0, j = ribbonPoly.length - 1; i < ribbonPoly.length; j = i++) {
        const xi = ribbonPoly[i][0], yi = ribbonPoly[i][1];
        const xj = ribbonPoly[j][0], yj = ribbonPoly[j][1];
        if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)) inside = !inside;
      }
      return inside;
    },
  };
}

function sharpen(v, strength) {
  if (strength <= 0) return v;
  const lo = 0.5 - 0.5 * (1 - strength);
  const hi = 0.5 + 0.5 * (1 - strength);
  return Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
}

function renderPng(size) {
  const geo = makeGeometry(size);
  const ss = size <= 32 ? 6 : size <= 64 ? 4 : 3;
  const total = ss * ss;
  const minC = geo.inset + geo.cornerR;
  const maxC = 32 - geo.inset - geo.cornerR;
  const r2 = geo.cornerR * geo.cornerR;
  const sharp = size <= 16 ? 0.34 : size <= 24 ? 0.24 : size <= 32 ? 0.14 : 0;

  const pixels = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    for (let x = 0; x < size; x++) {
      let insideBg = 0, strokeHits = 0, ribbonHits = 0;
      let bgR = 0, bgG = 0, bgB = 0;
      let ribR = 0, ribG = 0, ribB = 0;
      for (let sy = 0; sy < ss; sy++) {
        const py = (y + (sy + 0.5) / ss) * 32 / size;
        const cy = py < minC ? minC : py > maxC ? maxC : py;
        for (let sx = 0; sx < ss; sx++) {
          const px = (x + (sx + 0.5) / ss) * 32 / size;
          const cx = px < minC ? minC : px > maxC ? maxC : px;
          const ddx = px - cx, ddy = py - cy;
          if (ddx * ddx + ddy * ddy > r2) continue;
          insideBg++;
          const t = Math.max(0, Math.min(1, (px + py) / 64));
          bgR += 43 + (11 - 43) * t;
          bgG += 136 + (79 - 136) * t;
          bgB += 216 + (163 - 216) * t;
          if (geo.hitStroke(px, py)) {
            strokeHits++;
          } else if (geo.hitRibbon(px, py)) {
            ribbonHits++;
            const rt = Math.max(0, Math.min(1, (py - geo.inset) / 10.5));
            ribR += 255 + (243 - 255) * rt;
            ribG += 225 + (178 - 225) * rt;
            ribB += 105 + (41 - 105) * rt;
          }
        }
      }
      const at = row + 1 + x * 4;
      if (insideBg > 0) {
        let r = bgR / insideBg;
        let g = bgG / insideBg;
        let b = bgB / insideBg;
        if (ribbonHits > 0) {
          const w = sharpen(ribbonHits / insideBg, sharp);
          r = r + (ribR / ribbonHits - r) * w;
          g = g + (ribG / ribbonHits - g) * w;
          b = b + (ribB / ribbonHits - b) * w;
        }
        if (strokeHits > 0) {
          const w = sharpen(strokeHits / insideBg, sharp);
          r = r + (255 - r) * w;
          g = g + (255 - g) * w;
          b = b + (255 - b) * w;
        }
        pixels[at] = Math.round(r);
        pixels[at + 1] = Math.round(g);
        pixels[at + 2] = Math.round(b);
        pixels[at + 3] = Math.round((insideBg / total) * 255);
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const dirs = [];
  let offset = 6 + entries.length * 16;
  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = size >= 256 ? 0 : size;
    dir[1] = size >= 256 ? 0 : size;
    dir[2] = 0;
    dir[3] = 0;
    dir.writeUInt16LE(1, 4);
    dir.writeUInt16LE(32, 6);
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirs.push(dir);
    offset += png.length;
  }
  return Buffer.concat([header, ...dirs, ...entries.map((entry) => entry.png)]);
}

await mkdir('public/icons', { recursive: true });
const pngBySize = new Map();
for (const size of [16, 20, 24, 32, 48, 64, 128, 256]) {
  pngBySize.set(size, renderPng(size));
}
for (const size of [16, 32, 48, 128, 256]) {
  await writeFile(`public/icons/${size}.png`, pngBySize.get(size));
}

try {
  await access('windows/FlowWord/Assets');
  // 包含 16/20/24/32/48/64/256 全套 DPI 档位，确保 Windows 100%/125%/150%/200% 托盘与桌面均点对点锐利
  const ico = buildIco([16, 20, 24, 32, 48, 64, 256].map((size) => ({ size, png: pngBySize.get(size) })));
  await writeFile('windows/FlowWord/Assets/FlowWord.ico', ico);
} catch {
  // 无 Windows 原生工程目录时跳过 ICO 更新
}

console.log('FloWord icons generated');
