import { Slider } from './Slider';
import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { DEFAULT_SELECTION, readSettings, sanitizeSelection, STORAGE, writeSetting } from '../storage/settings';
import type { SelectionSettings as Config } from '../core/types';
import { THEMES } from './themes';
import { HoverPanelSettings } from './HoverPanelSettings';
import { studyTagSettings, TARGET_EXAMS, updateStudyTags } from '../services/study-tags';

// StudyExamSetting 保存本机目标考试，未选择时只推荐内容分类
function StudyExamSetting() {
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { void studyTagSettings().then(settings => setTarget(settings.target)).catch(() => setError('目标考试读取失败')); }, []);
  return <><label>目标考试<select aria-label="目标考试" value={target} onChange={event => {
    if (!event.nativeEvent.isTrusted) return;
    const next = event.target.value;
    void updateStudyTags(next).then(settings => { setTarget(settings.target); setError(''); }).catch(() => setError('目标考试保存失败'));
  }}><option value="">不指定</option>{TARGET_EXAMS.map(exam => <option key={exam}>{exam}</option>)}</select></label>
  {error && <p role="alert">{error}</p>}</>;
}
// SelectionSettings 展示独立划词设置，无参数，仅保存本机开关、字号和主题，不调用模型
export function SelectionSettings() {
  const [value, setValue] = useState<Config>(DEFAULT_SELECTION); const [error, setError] = useState('');
  const mounted = useRef(true); const updates = useRef(Promise.resolve());
  const pendingWrites = useRef(0); const readRevision = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // refresh 在没有待保存操作时回读配置，无参数，旧响应不能回滚刚完成的点击
  async function refresh() { if (pendingWrites.current) return; const revision = ++readRevision.current; try { const settings = await readSettings(); if (mounted.current && !pendingWrites.current && revision === readRevision.current) setValue(settings.selection ?? DEFAULT_SELECTION); } catch { if (mounted.current) setError('配置读取失败'); } }
  useEffect(() => { void refresh(); const changed = (changes: Record<string, unknown>) => { if (STORAGE.selection in changes) void refresh(); }; browser.storage.onChanged.addListener(changed); return () => browser.storage.onChanged.removeListener(changed); }, []);
  // update 从存储读取最新配置后合并patch，避免不同配置入口覆盖视频设置
  async function update(patch: Partial<Config>) {
    pendingWrites.current++; readRevision.current++;
    setValue((previous) => sanitizeSelection({ ...previous, ...patch }));   // 点击立即反馈，持久化仍逐项串行
    const task = updates.current.then(async () => {
      try { const current = (await readSettings()).selection ?? DEFAULT_SELECTION; const next = sanitizeSelection({ ...current, ...patch }); await writeSetting('selection', next); if (mounted.current) setError(''); }
      catch { if (mounted.current) setError('划词配置保存失败'); }
      finally { pendingWrites.current--; if (!pendingWrites.current) await refresh(); }
    });
    updates.current = task.catch(() => {}); await task;
  }
  return <section className="fw-preference-group fw-switches"><h2>文字学习</h2><label className="check"><input aria-label="鼠标悬浮自动查词" type="checkbox" checked={value.hoverEnabled} onChange={(event) => { if (event.nativeEvent.isTrusted) void update({ hoverEnabled: event.target.checked }); }} />鼠标悬浮自动查词</label><p>开启后停留约0.18秒查询离线词典，不调用DeepSeek或其他大模型，未收录词也不会自动联网</p><label className="check"><input aria-label="启用划词翻译" type="checkbox" checked={value.enabled} onChange={(event) => { if (event.nativeEvent.isTrusted) void update({ enabled: event.target.checked }); }} />启用划词翻译</label><label className="check"><input aria-label="选中后自动翻译" type="checkbox" checked={value.autoTranslate} onChange={(event) => { if (event.nativeEvent.isTrusted) void update({ autoTranslate: event.target.checked }); }} />选中后自动翻译</label><label className="check"><input aria-label="固定框选中后自动翻译" type="checkbox" checked={value.fixedAutoTranslate} onChange={(event) => { if (event.nativeEvent.isTrusted) void update({ fixedAutoTranslate: event.target.checked }); }} />固定框选中后自动翻译</label><p>两个自动翻译开关分别控制普通框和固定框，默认均关闭。固定只锁定位置，新选区仍更新原文；开启对应开关后，真实键鼠选中英文才自动请求服务，可能消耗API或CLI额度</p><label>划词字号<Slider aria-label="划词字号" min="16" max="24" value={Math.max(16, value.fontSize)} onChange={(event) => void update({ fontSize: Number(event.target.value) })} /><output>{Math.max(16, value.fontSize)}px</output></label><label>划词主题<select aria-label="划词主题" value={value.theme} onChange={(event) => void update({ theme: event.target.value as Config['theme'] })}>{THEMES.map((theme) => <option key={theme.value} value={theme.value}>{theme.label}</option>)}</select></label><label>悬浮查词修饰键<select aria-label="悬浮查词修饰键" value={value.hoverModifier ?? ''} onChange={(event) => { if (event.nativeEvent.isTrusted) void update({ hoverModifier: event.target.value === 'shift' ? 'shift' : undefined }); }}><option value="">无需按键</option><option value="shift">按住 Shift</option></select></label><StudyExamSetting /><HoverPanelSettings value={value.hoverPanel} onChange={(hoverPanel) => void update({ hoverPanel })} /><p role="status">{error}</p></section>;
}
