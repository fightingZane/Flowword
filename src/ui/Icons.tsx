// FlowMark 绘制品牌字标（A4 词本丝带 v2）：小写 f 与 w 一笔连写，右上贴缘垂下暖金书签带
// variant="ball" 为悬浮球定制光学居中、丰满粗线的满球版本；默认用于各页面圆角方标并铺满容器
export function FlowMark({ size = 25, variant = 'mark' }: { size?: number; variant?: 'mark' | 'ball' }) {
  if (variant === 'ball') {
    return <svg className="fw-ball-mark" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <g className="fw-ball-glyph">
        <path d="M20.1 0.53A16 16 0 0 1 25 2.77V9.8c0 .55-.65.85-1.05.45L22.55 8.75l-1.4 1.5c-.4.4-1.05.1-1.05-.45Z" fill="var(--fw-mark-ribbon, #ffd24c)" />
        <path d="M17.5 6.8c-2.7-1.9-7-1.2-7.8 3.1L7.4 21.5c-.6 3.3 3.1 4.2 5 1.3l3.2-6q.8-1.6 1.6 0l2.1 6c1 2.8 4.3 2.8 5.4-.3l2.3-8.7" stroke="currentColor" strokeWidth="3.9" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M4.4 13.5h7.1" stroke="currentColor" strokeWidth="3.9" strokeLinecap="round" />
      </g>
    </svg>;
  }
  return <svg className="fw-badge-mark" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M20.4 0h4.6v9.8c0 .55-.64.84-1.04.46L22.7 8.95l-1.26 1.31c-.4.38-1.04.09-1.04-.46Z" fill="var(--fw-mark-ribbon, #ffd24c)" />
    <path d="M17.6 7.6c-2.4-1.6-6.2-1-6.9 2.9L8.6 21.4c-.6 3 2.7 3.7 4.3 1l2.8-5.5q.7-1.4 1.4 0l1.9 5.5c.9 2.6 3.8 2.6 4.8-.3l1.9-7.9" stroke="currentColor" strokeWidth="3.05" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M5.6 14.2h7" stroke="currentColor" strokeWidth="3.05" strokeLinecap="round" />
  </svg>;
}

// 每个图标包含 Segoe Fluent Icons 字形与线性备用图形，非 Windows 11 系统自动使用后者
const ICONS = {
  home: ['', <path d="M4 11.5 12 4.5l8 7M6 10v9.5h4.5V14h3v5.5H18V10" />],
  bookmark: ['', <path d="m12 4 2.5 5.1 5.5.8-4 3.9 1 5.6-5-2.6-5 2.6 1-5.6-4-3.9 5.5-.8Z" />],
  book: ['', <><path d="M5 5.5A2.5 2.5 0 0 1 7.5 3H19v15H7.5A2.5 2.5 0 0 0 5 20.5Z" /><path d="M5 20.5A2.5 2.5 0 0 1 7.5 18M19 18v3H7.5" /></>],
  settings: ['', <><path d="M4 7.5h16M4 16.5h16" /><circle cx="9" cy="7.5" r="2.6" /><circle cx="15" cy="16.5" r="2.6" /></>],
  close: ['', <path d="m6 6 12 12M18 6 6 18" />],
  play: ['', <path d="m8 5 11 7-11 7Z" />],
  pause: ['', <path d="M8.5 5v14M15.5 5v14" />],
  copy: ['', <><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></>],
  back: ['', <path d="m14 5.5-6.5 6.5 6.5 6.5" />],
  forward: ['', <path d="m10 5.5 6.5 6.5-6.5 6.5" />],
  down: ['', <path d="m5.5 9 6.5 6.5L18.5 9" />],
  check: ['', <path d="m5 12.5 4.5 4.5L19 7.5" />],
  arrow: ['', <path d="M5 12h14m-5.5-5.5L19 12l-5.5 5.5" />],
  external: ['', <path d="M9 6H6v12h12v-3M13 5h6v6M19 5l-8 8" />],
  replay: ['', <><path d="M5 12a7 7 0 1 1 2.2 5.1" /><path d="M4.5 18.5 7 17l-1.3-2.7" /></>],
  loop: ['', <><path d="M4.5 11V9.5A3.5 3.5 0 0 1 8 6h10M15.5 3.5 18 6l-2.5 2.5" /><path d="M19.5 13v1.5A3.5 3.5 0 0 1 16 18H6M8.5 20.5 6 18l2.5-2.5" /></>],
  follow: ['', <><rect x="3.5" y="5" width="17" height="14" rx="2" /><path d="M7 12h3.5M13.5 12H17M7 15.5h6M16 15.5h1" /></>],
  previous: ['', <path d="M6 5.5v13M18.5 5.5 9.5 12l9 6.5Z" />],
  history: ['', <><circle cx="12" cy="12" r="8" /><path d="M12 7.5V12l3 2" /></>],
  more: ['', <><circle cx="5.5" cy="12" r=".9" fill="currentColor" /><circle cx="12" cy="12" r=".9" fill="currentColor" /><circle cx="18.5" cy="12" r=".9" fill="currentColor" /></>],
  search: ['', <><circle cx="11" cy="11" r="6" /><path d="m19.5 19.5-4-4" /></>],
  pin: ['', <path d="M9 4h6l-1 6 3.5 3.5h-11L10 10ZM12 13.5V20" />],
  pinned: ['', <path d="M9 4h6l-1 6 3.5 3.5h-11L10 10ZM12 13.5V20" fill="currentColor" />],
  speaker: ['', <><path d="M4.5 9.5h3.2L12 6v12l-4.3-3.5H4.5Z" /><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.4 7.4 0 0 1 0 10.4" /></>],
  plus: ['', <path d="M12 5v14M5 12h14" />],
  trash: ['', <path d="M5 7h14M9.5 7V4.5h5V7M7 7l.8 12.5h8.4L17 7M10.5 10.5v5.5M13.5 10.5v5.5" />],
  edit: ['', <path d="m4.5 19.5.8-4L15.5 5.3l3.2 3.2L8.5 18.7ZM13 7.8l3.2 3.2" />],
  crop: ['', <path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M9 12h6M12 9v6" />],
  pdf: ['', <><path d="M6 3.5h8l4 4v13H6Z" /><path d="M14 3.5v4h4M9 12h6M9 15.5h6" /></>],
  globe: ['', <><circle cx="12" cy="12" r="8.2" /><path d="M3.8 12h16.4M12 3.8c2.4 2.4 3.4 5.2 3.4 8.2s-1 5.8-3.4 8.2c-2.4-2.4-3.4-5.2-3.4-8.2s1-5.8 3.4-8.2Z" /></>],
  translate: ['', <path d="M4 6h9M8.5 4v2M11 6c-.8 3.5-3 6-6.5 7.5M6 9c1.2 2.3 3 4 5.5 5M12.5 20l4-9 4 9M14 17h5" />],
  keyboard: ['', <><rect x="3" y="6.5" width="18" height="11" rx="2" /><path d="M7 10.2h.1M11 10.2h.1M15 10.2h.1M8.5 14h7" /></>],
  list: ['', <path d="M8.5 6.5H20M8.5 12H20M8.5 17.5H20M4 6.5h.1M4 12h.1M4 17.5h.1" />],
  menu: ['', <path d="M4 7h16M4 12h16M4 17h16" />],
  refresh: ['', <><path d="M19 12a7 7 0 1 1-2.1-5" /><path d="M19.5 4v3.5H16" /></>],
  review: ['', <path d="m12 4 9 4.5-9 4.5-9-4.5ZM6.5 10.5V15c1.6 1.6 3.4 2.4 5.5 2.4s3.9-.8 5.5-2.4v-4.5" />],
  layers: ['', <path d="m12 4 8 4-8 4-8-4ZM4 12l8 4 8-4M4 16l8 4 8-4" />],
  text: ['', <path d="M5 6h14M12 6v13M9 19h6" />],
  video: ['', <><rect x="3.5" y="6.5" width="11.5" height="11" rx="2" /><path d="m15 10.5 5.5-3v9l-5.5-3" /></>],
  image: ['', <><rect x="4" y="5" width="16" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m5 17 5-4.5 3.5 3 2.5-2 3 2.5" /></>],
  key: ['', <><circle cx="8" cy="15.5" r="3.5" /><path d="m10.5 13 8-8M15.5 8l2.5 2.5" /></>],
  info: ['', <><circle cx="12" cy="12" r="8.2" /><path d="M12 11v5M12 8h.1" /></>],
  warning: ['', <path d="M12 4.5 21 19.5H3ZM12 10v4.5M12 17h.1" />],
  terminal: ['', <><rect x="3.5" y="5" width="17" height="14" rx="2" /><path d="m7 10 3 2.5L7 15M12.5 15H17" /></>],
} as const;
export type IconName = keyof typeof ICONS;

let fluent: boolean | undefined;
// fluentAvailable 判断系统是否带有 Segoe Fluent Icons，无参数，结果只测一次，无画布环境使用备用图形
function fluentAvailable(): boolean {
  if (fluent !== undefined) return fluent;
  try {
    const context = document.createElement('canvas').getContext('2d')!;
    // width 测量指定字体下三个图标的总宽，Fluent 图标恰好各占一个全角方块
    const width = (font: string) => { context.font = `40px ${font}`; return context.measureText('').width; };
    fluent = /Windows/.test(navigator.userAgent) && Math.abs(width('"Segoe Fluent Icons", "Segoe MDL2 Assets"') - 120) < .5;
  } catch { fluent = false; }
  return fluent;
}

// Icon 显示系统原生图标，name 选择图形，size 为边长，仅作装饰并继承文字色
// 字形由伪元素绘制，不进入按钮文字、复制内容与读屏名称
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const [glyph, path] = ICONS[name];
  if (fluentAvailable()) return <span className="fw-icon" aria-hidden="true" data-icon={name} data-glyph={glyph} style={{ width: size, height: size, fontSize: size }} />;
  return <svg className="fw-icon" data-icon={name} width={size + 2} height={size + 2} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{path}</svg>;
}
