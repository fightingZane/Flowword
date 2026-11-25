import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { DEFAULT_IMAGE_SETTINGS, readImageSettings, saveImageSettings, type ImageSettingsValue } from '../storage/image-settings';

// ImageSettings 为图片翻译分类提供本地开关，无参数，由独立设置页或气泡设置页嵌入
// 不请求截图、不启用联网权限，快捷键只在用户框选后执行本地OCR
export function ImageSettings() {
  const [value, setValue] = useState<ImageSettingsValue>(DEFAULT_IMAGE_SETTINGS); const [ready, setReady] = useState(false); const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false); const [shortcut, setShortcut] = useState('Alt+Shift+I'); const [shortcutKnown, setShortcutKnown] = useState(false); const pending = useRef(false);
  useEffect(() => {
    let active = true;
    void readImageSettings().then((settings) => { if (active) { setValue(settings); setReady(true); } }).catch(() => { if (active) setNotice('图片设置读取失败'); });
    void browser.runtime.sendMessage({ type: 'FLOWWORD_COMMANDS_PUBLIC' }).then((result) => { const command = result?.commands?.find((item: { name?: string }) => item.name === 'flowword-image'); if (active && command) { setShortcut(command.shortcut ?? ''); setShortcutKnown(true); } }).catch(() => {});
    return () => { active = false; };
  }, []);
  // update 修改patch所指定的图片偏好，先保存再更新界面，避免保存失败显示成已成功
  async function update(patch: Partial<ImageSettingsValue>) { if (pending.current) return; pending.current = true; setSaving(true); const next = { ...value, ...patch }; try { await saveImageSettings(next); setValue(next); setNotice('图片设置已保存'); } catch { setNotice('图片设置保存失败'); } finally { pending.current = false; setSaving(false); } }
  // openShortcuts 通过可信后台打开浏览器快捷键设置，无参数，兼容内容气泡和独立扩展页
  async function openShortcuts() { try { const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_SHORTCUTS_OPEN' }); if (!result?.ok) throw new Error('快捷键设置暂时无法打开'); } catch { setNotice('无法打开快捷键设置，请在浏览器扩展管理中手动修改'); } }
  return <section className="fw-image-settings" aria-label="图片翻译设置">
    <h2>图片翻译</h2><p className="fw-image-settings-intro">像截屏一样框选，在原处理解图片中的英文</p>
    <label className="fw-image-setting-card" data-enabled={value.enabled}><span className="fw-image-setting-copy"><strong>启用图片框选翻译</strong><p>拖动选框后可移动、调整边角，确认后才识别图片</p></span><input aria-label="启用图片框选翻译" type="checkbox" checked={value.enabled} disabled={!ready || saving} onChange={(event) => void update({ enabled: event.target.checked })} /><span className="fw-image-switch" aria-hidden="true" /></label>
    <label className="fw-image-setting-card" data-enabled={value.autoTranslate}><span className="fw-image-setting-copy"><strong>识别后自动翻译文字</strong><p>使用当前已启用的翻译服务，也可修改识别结果再重试</p></span><input aria-label="识别后自动翻译文字" type="checkbox" checked={value.autoTranslate} disabled={!ready || saving} onChange={(event) => void update({ autoTranslate: event.target.checked })} /><span className="fw-image-switch" aria-hidden="true" /></label>
    <div className="fw-image-settings-box"><h3>{shortcutKnown ? '当前框选快捷键' : '默认框选快捷键'}</h3><div className="fw-image-key-row">{shortcut ? shortcut.split('+').map((key, index) => <kbd key={index}>{key}</kbd>) : <p>尚未绑定或组合键被占用</p>}</div><p>拖动框选 → 移动或调整大小 → 点击识别翻译</p><p>Enter 确认识别，Esc 随时取消</p><button className="fw-image-settings-button fw-retry" type="button" onClick={() => void openShortcuts()}>自定义快捷键</button></div>
    <div className="fw-image-settings-box"><h3>图片留在本机</h3><ul><li>OCR 引擎和英语训练数据随扩展打包，截图不会上传</li><li>开启联网翻译后，仅向你选择的服务发送识别文字</li><li>适用于普通网页的可见区域，不支持浏览器内部页、内嵌框架和敏感输入区域</li></ul></div>
    {notice && <p className="fw-image-settings-notice" role="status">{notice}</p>}
  </section>;
}
