import type { CSSProperties, InputHTMLAttributes } from 'react';

// Slider 绘制与 WinUI 一致的滑块，接受原生 range 的全部属性，min 与 max 必须为数字
// 只补充已选轨道的显示比例，键盘、读屏和取值行为仍由浏览器原生控件负责
export function Slider({ style, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value'> & { value: number }) {
  const min = Number(props.min ?? 0); const max = Number(props.max ?? 100);
  const filled = max > min ? Math.max(0, Math.min(1, (props.value - min) / (max - min))) : 0;
  return <input {...props} type="range" className={`fw-slider${props.className ? ` ${props.className}` : ''}`} style={{ ...style, '--filled': filled } as CSSProperties} />;
}
