// 生成全部主题的静态颜色，明暗两套基准取自 WinUI 3 的系统资源，其余主题由 paper、ink 与 accent 三个种子派生
// 运行 node scripts/build-themes.mjs 重新生成 src/ui/themes.css，任一文字层级低于 4.5:1 时退出失败
import { writeFile } from 'node:fs/promises';
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lin = (v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
const gam = (v) => v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055;
const toLab = (h) => { const [r, g, b] = hex(h).map(lin); const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b), s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b); return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s]; };
const toHex = ([L, a, b]) => { const l = (L + .3963377774 * a + .2158037573 * b) ** 3, m = (L - .1055613458 * a - .0638541728 * b) ** 3, s = (L - .0894841775 * a - 1.291485548 * b) ** 3; return '#' + [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s].map((v) => Math.round(Math.min(1, Math.max(0, gam(v))) * 255).toString(16).padStart(2, '0')).join(''); };
const mix = (a, b, t) => { const A = toLab(a), B = toLab(b); return toHex(A.map((v, i) => v * (1 - t) + B[i] * t)); };
const lum = (h) => { const [r, g, b] = hex(h).map(lin); return .2126 * r + .7152 * g + .0722 * b; };
const ratio = (a, b) => { a = lum(a); b = lum(b); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); };

// 语义色与 WinUI InfoBar 一致：黄为正在学，红为不认识，绿为完成
const LIGHT = { mark: '#ffc83d', 'on-mark': '#1b1b1b', 'mark-soft': '#fff4ce', 'mark-ink': '#835b00', stroke: '#ffe187', red: '#c42b1c', 'red-soft': '#fde7e9', ok: '#0f7b0f', 'ok-soft': '#dff6dd' };
const DARK = { mark: '#fce100', 'on-mark': '#1b1b1b', 'mark-soft': '#433519', 'mark-ink': '#fce100', stroke: '#fce100', red: '#ff99a4', 'red-soft': '#442726', ok: '#6ccb5f', 'ok-soft': '#393d1b' };
const WIN_LIGHT = { paper: '#fbfbfb', desk: '#f3f3f3', ink: '#1b1b1b', ink2: '#5a5a5a', muted: '#616161', wash: '#f5f5f5', hover: '#efefef', press: '#f3f3f3', line: '#e5e5e5', line2: '#d8d8d8', strong: '#868686', well: '#ffffff', 'well-hover': '#f6f6f6', green: '#005fb8', 'on-green': '#ffffff', 'accent-text': '#003e92', 'edge-top': '#e0e0e0', 'edge-bottom': '#c6c6c6' };
const WIN_DARK = { paper: '#2b2b2b', desk: '#202020', ink: '#ffffff', ink2: '#cfcfcf', muted: '#adadad', wash: '#323232', hover: '#383838', press: '#343434', line: '#3d3d3d', line2: '#464646', strong: '#9a9a9a', well: '#373737', 'well-hover': '#3d3d3d', green: '#60cdff', 'on-green': '#000000', 'accent-text': '#99ebff', 'edge-top': '#525252', 'edge-bottom': '#424242' };
const READING = { light: WIN_LIGHT, dark: WIN_DARK, warm: ['#fdf6ea', '#2e261b', '#855000'], blue: ['#f2f8fd', '#12283a', '#005a9e'], forest: ['#f0f6f0', '#16271c', '#1b6b3a'], purple: ['#f6f3fb', '#271c3a', '#6b3fa0'], sunset: ['#fef4ee', '#34201a', '#a8380d'], rose: ['#fdf3f6', '#351c26', '#ad2459'], ink: ['#242220', '#f5eedd', '#e8c268'] };
const BOOK = { light: ['#fafcf9', '#1a231d', '#1b6b3a'], dark: WIN_DARK, warm: ['#fdf7ee', '#33261d', '#854a1f'], blue: ['#f4f9fe', '#10283b', '#005a9e'], lavender: ['#f8f5fd', '#2a2040', '#6b3fa0'], rose: ['#fef5f8', '#3a1e2a', '#ad2459'], sunset: ['#fff6ef', '#36221a', '#a8380d'], mint: ['#f2fbf9', '#12312d', '#00675c'] };
const failures = [];
// derive 由三个种子派生与 WinUI 同层级的中性色，seed 为纸色、墨色与强调色
function derive([paper, ink, accent]) {
  const dark = lum(paper) < .2; const step = (value) => mix(paper, ink, value);
  return { paper, desk: dark ? mix(paper, '#000000', .28) : step(.045), ink, ink2: mix(ink, paper, dark ? .2 : .24), muted: mix(ink, paper, dark ? .34 : .28), wash: step(.03), hover: step(dark ? .065 : .055), press: step(.04), line: step(dark ? .12 : .1), line2: step(dark ? .17 : .16), strong: step(.5), well: dark ? step(.055) : mix(paper, '#ffffff', .75), 'well-hover': dark ? step(.085) : step(.015), green: accent, 'on-green': dark ? '#000000' : '#ffffff', 'accent-text': accent, 'edge-top': step(dark ? .2 : .13), 'edge-bottom': step(dark ? .15 : .24) };
}
// tokens 输出一套主题变量，name 用于报错定位，seed 为完整资源或三个种子
function tokens(name, seed) {
  const value = { ...(Array.isArray(seed) ? derive(seed) : seed) }; const dark = lum(value.paper) < .2;
  Object.assign(value, dark ? DARK : LIGHT, { guide: dark ? '#ffffff' : '#1b1b1b' });
  for (const [a, b] of [['ink', 'paper'], ['ink', 'desk'], ['ink2', 'paper'], ['ink2', 'desk'], ['ink2', 'hover'], ['muted', 'paper'], ['muted', 'wash'], ['muted', 'desk'], ['muted', 'well'], ['muted', 'hover'], ['on-green', 'green'], ['accent-text', 'paper'], ['accent-text', 'desk'], ['on-mark', 'mark'], ['mark-ink', 'mark-soft'], ['red', 'paper'], ['red', 'red-soft'], ['ok', 'paper'], ['ok', 'ok-soft']]) if (ratio(value[a], value[b]) < 4.5) failures.push(`${name} ${a}/${b} ${ratio(value[a], value[b]).toFixed(2)}`);
  return Object.entries(value).map(([key, color]) => `--fw-${key}:${color}`).join(';')
    + `;--fw-stroke-size:${dark ? '2px' : '.4em'};--fw-shadow:${dark ? '0 8px 16px #00000042,0 0 1px #00000080' : '0 8px 16px #00000024,0 0 1px #00000026'};--fw-shadow-panel:${dark ? '0 32px 64px #0000005e,0 2px 21px #0000005e' : '0 32px 64px #00000030,0 2px 21px #00000026'};--fw-smoke:#0000004d;--fw-knob:${dark ? value['ink2'] : '#5d5d5d'};color-scheme:${dark ? 'dark' : 'light'}`;
}
const rules = ['/* 由 scripts/build-themes.mjs 生成，请修改脚本中的资源后重新生成 */'];
const day = tokens('r-light', READING.light); const night = tokens('r-dark', READING.dark);
const system = ':root[data-mode="home"],:root[data-mode="settings"]';
rules.push(`.fw-app,${system}{${day}}`, `@media(prefers-color-scheme:dark){.fw-app:not([data-theme]),.fw-app[data-theme="auto"],${system}{${night}}}`);
for (const [id, seed] of Object.entries(READING)) rules.push(`.fw-app[data-theme="${id}"]{${tokens('r-' + id, seed)}}`);
for (const [id, seed] of Object.entries(BOOK)) rules.push(`:root[data-book-theme="${id}"],.book.fw-app[data-theme="${id}"]{${tokens('b-' + id, seed)}}`);
rules.push(`:root[data-mode="capture"],:root[data-mode="ball"]{${night}}`);
if (failures.length) { console.error('对比度不足：\n' + failures.join('\n')); process.exit(1); }
await writeFile(new URL('../src/ui/themes.css', import.meta.url), rules.join('\n') + '\n');
console.log(`PASS ${Object.keys(READING).length + Object.keys(BOOK).length} 套主题，全部文字层级不低于 4.5:1`);
