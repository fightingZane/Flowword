import type { HoverPanelConfig } from '../core/types';
import { DEFAULT_HOVER_PANEL, sanitizeHoverPanel } from '../core/hover-panel';

// HoverPanelSettings 配置value悬浮位置和尺寸，onChange只保存本地偏好，不触发查词或模型请求
// 自定义坐标采用百分比，在不同窗口尺寸下仍限位显示
export function HoverPanelSettings({ value, onChange }: { value?: HoverPanelConfig; onChange(value: HoverPanelConfig): void }) {
  const panel = sanitizeHoverPanel(value);
  const update = (patch: Partial<HoverPanelConfig>) => onChange(sanitizeHoverPanel({ ...panel, ...patch }));
  return <section className="fw-preference-group" aria-label="悬浮查词位置与大小"><h2>悬浮查词气泡</h2><label>显示位置<select aria-label="悬浮查词位置" value={panel.placement} onChange={(event) => update({ placement: event.target.value as HoverPanelConfig['placement'] })}><option value="top-right">固定右上角</option><option value="top-left">固定左上角</option><option value="bottom-right">固定右下角</option><option value="bottom-left">固定左下角</option><option value="center">屏幕中央</option><option value="follow">跟随单词</option><option value="custom">自定义位置</option></select></label>
    <label>气泡宽度 <output>{panel.width}px</output><input aria-label="悬浮查词宽度" type="range" min="300" max="900" step="10" value={panel.width} onChange={(event) => update({ width: Number(event.target.value) })} /></label>
    <label>气泡高度 <output>{panel.height}px</output><input aria-label="悬浮查词高度" type="range" min="260" max="1000" step="10" value={panel.height} onChange={(event) => update({ height: Number(event.target.value) })} /></label>
    {panel.placement === 'custom' && <><label>水平位置 <output>{panel.x}%</output><input aria-label="悬浮查词水平位置" type="range" min="0" max="100" value={panel.x} onChange={(event) => update({ x: Number(event.target.value) })} /></label><label>垂直位置 <output>{panel.y}%</output><input aria-label="悬浮查词垂直位置" type="range" min="0" max="100" value={panel.y} onChange={(event) => update({ y: Number(event.target.value) })} /></label></>}
    <p>固定位置不会自动换边，窗口变小时临时缩小气泡，原有设置继续保留</p><button type="button" onClick={() => onChange({ ...DEFAULT_HOVER_PANEL })}>恢复默认气泡</button></section>;
}
