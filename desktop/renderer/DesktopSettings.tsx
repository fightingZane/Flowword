import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { SelectionSettings } from '../../src/ui/SelectionSettings';
import { SettingsPanel } from '../../src/ui/SettingsPanel';
import { FlowMark, Icon, type IconName } from '../../src/ui/Icons';
import { readImageSettings, saveImageSettings, DEFAULT_IMAGE_SETTINGS, type ImageSettingsValue } from '../../src/storage/image-settings';
import { readSettings, writeAppearance, writeSetting, DEFAULT_SETTINGS } from '../../src/storage/settings';
import { readScope, SCOPE_KEY, scopeAllows } from '../../src/storage/site-scope';
import { saveProvider } from '../../src/storage/provider';
import { useEntrance, useSelectionIndicator, useSlide } from '../../src/ui/motion';
import { browser } from './browser';
import '../../src/ui/floating.css';

const bridge = (window as any).flowwordDesktop;
const ModelSettings = lazy(() => import('../../entrypoints/settings/main').then((module) => ({ default: module.Settings })));

const HOTKEY_ACTIONS = [
  { id: 'capture', label: '桌面截图翻译', desc: '系统任意位置框选屏幕英文并本地 OCR', fallback: 'Control+Alt+F9' },
  { id: 'toggle-playback', label: '暂停与继续视频', desc: '控制软件内最近聚焦的学习视频窗口', fallback: 'Control+Alt+F8' },
  { id: 'repeat-sentence', label: '重听当前句', desc: '按真实字幕句末边界重听当前原句', fallback: 'Control+Alt+F7' },
] as const;
const SECTIONS: [string, string, IconName][] = [['sec-shortcuts', '全局快捷键', 'keyboard'], ['sec-model', '翻译服务', 'translate'], ['sec-prefs', '学习偏好', 'settings'], ['sec-cli', '本机 Codex CLI', 'terminal']];

// formatAccelerator 将键盘事件映射为合法的 Electron 全局快捷键格式，修复 Space/方向键/Alt 组合异常
function formatAccelerator(event: React.KeyboardEvent<HTMLInputElement>): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return null;
  const modifiers = [event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Super'].filter(Boolean) as string[];
  let key = event.key;
  if (event.code?.startsWith('Key') && event.code.length === 4) key = event.code.slice(3).toUpperCase();
  else if (event.code?.startsWith('Digit') && event.code.length === 6) key = event.code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(event.key)) key = event.key.toUpperCase();
  else if (event.key === ' ' || event.code === 'Space') key = 'Space';
  else if (event.key === 'ArrowUp') key = 'Up';
  else if (event.key === 'ArrowDown') key = 'Down';
  else if (event.key === 'ArrowLeft') key = 'Left';
  else if (event.key === 'ArrowRight') key = 'Right';
  else if (event.key.length === 1) key = event.key.toUpperCase();
  return [...modifiers, key].join('+');
}
const keyParts = (shortcut: string) => shortcut.split('+').map((part) => (part === 'Control' ? 'Ctrl' : part));

// DesktopSettings 桌面学习偏好与网站范围面板，配置变化时实时回读，不与主面板显示不同状态
export function DesktopSettings() {
  const [tab, setTab] = useState<'video' | 'text' | 'image' | 'scope'>('video');
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [sites, setSites] = useState<{ id?: number; origin: string; title: string }[]>([]);
  const [scope, setScope] = useState<any>();
  const [error, setError] = useState('');
  const [image, setImage] = useState(DEFAULT_IMAGE_SETTINGS);
  const tabs = useRef<HTMLDivElement>(null); const body = useRef<HTMLDivElement>(null);
  useSelectionIndicator(tabs, tab, 'x', '::after');
  useSlide(body, ['video', 'text', 'image', 'scope'].indexOf(tab));

  useEffect(() => {
    // refresh 读取全部本机偏好，无参数，失败保留当前显示
    const refresh = () => { void readSettings().then(setSettings).catch(() => {}); void readScope().then(setScope).catch(() => {}); void readImageSettings().then(setImage).catch(() => {}); };
    const refreshSites = () => void bridge.invoke('sites').then(setSites).catch(() => {});
    refresh(); refreshSites();
    return bridge.subscribe((event: any) => { if (event.storage) refresh(); if (event.sitesChanged) refreshSites(); });
  }, []);

  async function changeSite(origin: string | undefined, value: boolean) {
    const current = (await readScope()) || { allSites: true, allowed: [], blocked: [] };
    const next = origin
      ? { ...current, allowed: value ? [...new Set([...current.allowed, origin])] : current.allowed.filter((item: string) => item !== origin), blocked: value ? current.blocked.filter((item: string) => item !== origin) : [...new Set([...current.blocked, origin])] }
      : { ...current, allSites: value };
    await browser.storage.local.set({ [SCOPE_KEY]: next });
    setScope(next);
  }
  // updateImage 保存图片偏好，patch 为本次改动，失败时回到保存前的状态
  function updateImage(patch: Partial<ImageSettingsValue>) {
    const previous = image; const next = { ...image, ...patch };
    setImage(next); setError('');
    void saveImageSettings(next).catch(() => { setImage(previous); setError('图片配置保存失败'); });
  }
  const row = (title: string, description: string, checked: boolean, change: (value: boolean) => void, key?: string) => (
    <label className="dk-setting desktop-site" key={key}><span><strong>{title}</strong><em>{description}</em></span><input type="checkbox" className="fw-switch" checked={checked} onChange={(event) => change(event.target.checked)} /></label>
  );

  return (
    <div className="desktop-preferences">
      <div ref={tabs} data-indicator className="fw-settings-tabs" role="group" aria-label="学习偏好分类">
        {([['video', '视频学习'], ['text', '文字学习'], ['image', '图片翻译'], ['scope', '网站范围']] as const).map(([id, title]) => (
          <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{title}</button>
        ))}
      </div>
      <div ref={body} className="dk-pref-body">
        {tab === 'scope' ? <div className="dk-settings-list">
          {row('在全部内置学习网页启用', '对所有在内置学习浏览器中打开的英文网站启用划词与字幕助手', scope?.allSites !== false, (value) => void changeSite(undefined, value))}
          {sites.length > 0 ? sites.map((site) => row(site.title || site.origin, site.origin, scopeAllows(scope, site.origin), (value) => void changeSite(site.origin, value), site.origin)) : <p className="dk-note">在主面板打开英文网页后，可在此逐站控制启用状态。</p>}
        </div> : tab === 'text' ? <SelectionSettings /> : tab === 'image' ? <div className="dk-settings-list">
          {row('启用全局框选', '允许通过全局热键或主面板截取当前屏幕文字', image.enabled, (value) => updateImage({ enabled: value }))}
          {row('识别后自动翻译', '本地 OCR 完成后立即使用当前已启用的翻译服务翻译识别文字', image.autoTranslate, (value) => updateImage({ autoTranslate: value }))}
          <p className="dk-note">截图始终留在本机，开启联网后仅将识别出的文字交给已授权服务。</p>
          <button type="button" className="fw-standard" onClick={() => void bridge.invoke('capture').catch((failure: Error) => setError(failure.message))}><Icon name="crop" />开始框选</button>
        </div> : <SettingsPanel videoOnly settings={settings} onError={setError}
          onAppearance={async (patch) => { await writeAppearance(patch); setSettings(await readSettings()); setError(''); }}
          onOnline={async (online) => { await writeSetting('onlineTranslation', online); setSettings(await readSettings()); setError(''); }}
          onProvider={() => document.getElementById('sec-model')?.scrollIntoView({ behavior: 'smooth' })} />}
      </div>
      {error && <p className="fw-infobar" data-severity="error" role="alert"><Icon name="warning" />{error}</p>}
    </div>
  );
}

// CaptureConfirmSetting 选择框选后的确认方式，无参数：默认松手即识别，也可先八向调整再按 Enter
function CaptureConfirmSetting() {
  const [confirm, setConfirm] = useState<'release' | 'enter'>('release');
  useEffect(() => { void bridge.invoke('storage:get').then((config: any) => setConfirm(config?.desktopCapture?.confirm === 'enter' ? 'enter' : 'release')).catch(() => {}); }, []);
  return <div className="dk-settings-list" style={{ marginTop: 8 }}><label className="dk-setting"><span><strong>框选后</strong><em>松手即识别更快；需要精确对齐小字时可改为先调整再按 Enter</em></span><select aria-label="框选确认方式" value={confirm} onChange={(event) => { const value = event.target.value === 'enter' ? 'enter' : 'release'; setConfirm(value); void bridge.invoke('storage:set', { desktopCapture: { confirm: value } }); }}><option value="release">松手即识别</option><option value="enter">调整后按 Enter</option></select></label></div>;
}

// DesktopSettingsPage 桌面完整设置中心，左侧导航跟随滚动，右侧为设置卡片流
export function DesktopSettingsPage() {
  const [hotkeyAction, setHotkeyAction] = useState<string>('capture');
  const [shortcut, setShortcut] = useState('Control+Alt+F9');
  const [shortcutsMap, setShortcutsMap] = useState<Record<string, string>>({ capture: 'Control+Alt+F9', 'toggle-playback': 'Control+Alt+F8', 'repeat-sentence': 'Control+Alt+F7' });
  const [shortcutNotice, setShortcutNotice] = useState('');
  const [shortcutIsError, setShortcutIsError] = useState(false);
  const [cliStatus, setCliStatus] = useState('');
  const [cliBusy, setCliBusy] = useState(false);
  const [activeNav, setActiveNav] = useState('sec-shortcuts');
  const [providerLabel, setProviderLabel] = useState('读取中…');
  const [providerLive, setProviderLive] = useState(false);
  const editing = useRef({ action: 'capture', dirty: false });
  const nav = useRef<HTMLElement>(null); const page = useRef<HTMLElement>(null); const hotkeys = useRef<HTMLDivElement>(null);
  useSelectionIndicator(nav, activeNav, 'y');
  useSelectionIndicator(hotkeys, hotkeyAction, 'y', '::before', 24);
  useEntrance(page, 'settings', { y: 28 }, { stagger: 50 });

  async function refreshHeader() {
    const [config, pub] = await Promise.all([
      bridge.invoke('storage:get').catch(() => ({})),
      browser.runtime.sendMessage({ type: 'FLOWWORD_PROVIDER_PUBLIC' }).catch(() => null),
    ]);
    if (config) {
      const nextMap: Record<string, string> = {
        capture: config.desktopShortcuts?.capture || config.shortcut || 'Control+Alt+F9',
        'toggle-playback': config.desktopShortcuts?.['toggle-playback'] || 'Control+Alt+F8',
        'repeat-sentence': config.desktopShortcuts?.['repeat-sentence'] || 'Control+Alt+F7',
      };
      setShortcutsMap(nextMap);
      if (!editing.current.dirty) setShortcut(nextMap[editing.current.action] || '');   // 正在录制的组合键不被其他配置变更覆盖
    }
    if (pub?.ok) {
      setProviderLive(pub.mode === 'cloud' || pub.mode === 'codex-cli' || pub.mode === 'mymemory');
      setProviderLabel(pub.mode === 'cloud' ? `云端模型 · ${pub.model || '已配置'}` : pub.mode === 'codex-cli' ? `Codex CLI · ${pub.model || '默认模型'}` : pub.mode === 'mymemory' ? 'MyMemory 参考机译' : '联网已关闭');
    }
  }

  useEffect(() => {
    void refreshHeader();
    return bridge.subscribe((event: any) => { if (event.message?.type === 'FLOWWORD_PROVIDER_CHANGED' || event.storage) void refreshHeader(); });
  }, []);
  useEffect(() => {
    // 导航选中项跟随滚动位置
    const observer = new IntersectionObserver((records) => { const visible = records.filter((record) => record.isIntersecting).sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top)[0]; if (visible) setActiveNav(visible.target.id); }, { rootMargin: '-72px 0px -65% 0px' });
    SECTIONS.forEach(([id]) => { const element = document.getElementById(id); if (element) observer.observe(element); });
    return () => observer.disconnect();
  }, []);

  function selectAction(action: string) {
    editing.current = { action, dirty: false };
    setHotkeyAction(action); setShortcut(shortcutsMap[action] || ''); setShortcutNotice(''); setShortcutIsError(false);
  }

  async function saveShortcut() {
    setShortcutNotice(''); setShortcutIsError(false);
    try {
      const res = await bridge.invoke('shortcut', { action: hotkeyAction, shortcut });
      const saved = res?.shortcut || shortcut;
      editing.current.dirty = false;
      setShortcutsMap((prev) => ({ ...prev, [hotkeyAction]: saved })); setShortcut(saved); setShortcutNotice('已注册全局快捷键');
    } catch (error) { setShortcutIsError(true); setShortcutNotice(error instanceof Error ? error.message : '快捷键注册失败'); }
  }

  async function connectCli() {
    setCliBusy(true); setCliStatus('正在检查本机 Codex CLI 登录状态…');
    try {
      const connection: { endpoint: string; token: string } = await bridge.invoke('cli:start');
      await saveProvider({ mode: 'codex-cli', endpoint: connection.endpoint, apiKey: connection.token, model: '', prefetch: false });
      await writeSetting('onlineTranslation', true);
      await browser.runtime.sendMessage({ type: 'FLOWWORD_PROVIDER_CHANGED' });
      setCliStatus('已连接本机 Codex CLI 并设为当前翻译服务');
      void refreshHeader();
    } catch (failure) { setCliStatus(failure instanceof Error ? failure.message : '本机 Codex CLI 启动失败'); }
    finally { setCliBusy(false); }
  }

  return (
    <div className="dk-app fw-app" data-theme="auto">
      <header className="dk-titlebar"><span className="fw-mini-mark"><FlowMark size={17} /></span><span>FloWord 设置</span></header>
      <nav ref={nav} data-indicator className="dk-nav" aria-label="设置分区导航">
        <button type="button" onClick={() => void bridge.invoke('open', 'home')}><Icon name="home" /><span>返回主面板</span></button>
        <hr />
        {SECTIONS.map(([id, label, icon]) => <button key={id} type="button" aria-current={activeNav === id ? 'page' : undefined} onClick={() => { setActiveNav(id); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}><Icon name={icon} /><span>{label}</span></button>)}
        <button type="button" className="dk-nav-foot" onClick={() => void bridge.invoke('open', 'wordbook')}><Icon name="book" /><span>单词本与复习</span></button>
      </nav>

      <main ref={page} className="dk-page dk-settings-page">
        <div className="dk-page-head"><h1>设置</h1><span className="dk-state" data-live={providerLive}><span className="dk-dot" aria-hidden="true" />{providerLabel}</span></div>

        <section id="sec-shortcuts" aria-label="全局快捷键设置">
          <h2>全局快捷键</h2>
          <p className="dk-note">关闭浏览器后仍可在系统任意位置触发；视频热键控制软件内最近打开的学习窗口</p>
          <div ref={hotkeys} data-indicator className="dk-settings-list">
            {HOTKEY_ACTIONS.map((item) => <button key={item.id} type="button" className="dk-setting dk-hotkey-card" aria-pressed={hotkeyAction === item.id} onClick={() => selectAction(item.id)}><span><strong>{item.label}</strong><em>{item.desc}</em></span><span className="dk-kbds">{keyParts(shortcutsMap[item.id] || item.fallback).map((part, index) => <kbd key={index}>{part}</kbd>)}</span></button>)}
            <div className="dk-setting dk-hotkey-editor">
              <select aria-label="快捷键功能" value={hotkeyAction} onChange={(event) => selectAction(event.target.value)}>{HOTKEY_ACTIONS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
              <input aria-label="快捷键" value={shortcut} readOnly placeholder="请按下含 Ctrl / Alt 的组合键" onKeyDown={(event) => {
                if (['Tab', 'Escape', 'Enter'].includes(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey) return;   // 普通导航键保留给键盘用户
                event.preventDefault();
                const combo = formatAccelerator(event);
                if (combo) { editing.current.dirty = true; setShortcut(combo); }
              }} />
              <button type="button" className="fw-primary" onClick={() => void saveShortcut()}>保存快捷键</button>
            </div>
          </div>
          {shortcutNotice && <p className="fw-infobar" data-severity={shortcutIsError ? 'error' : 'success'} role="status"><Icon name={shortcutIsError ? 'warning' : 'check'} />{shortcutNotice}</p>}
          <CaptureConfirmSetting />
        </section>

        <section id="sec-model" aria-label="翻译模型与服务设置">
          <div id="desktop-model" className="dk-model-host"><Suspense fallback={<p className="dk-note">正在读取翻译服务配置…</p>}><ModelSettings /></Suspense></div>
        </section>

        <section id="sec-prefs" aria-label="视频文字图片偏好">
          <h2>学习偏好与网站范围</h2>
          <p className="dk-note">自定义内置学习浏览器中的视频字幕外观、划词与悬浮行为、图片翻译选项</p>
          <DesktopSettings />
        </section>

        <section id="sec-cli" aria-label="本机 Codex CLI 桥接">
          <h2>本机 Codex CLI</h2>
          <div className="dk-settings-list"><div className="dk-setting"><span><strong>一键桥接</strong><em>复用本机已登录的 ChatGPT Codex CLI，无需填写 API Key；冷启动较慢，关闭自动预译</em></span><button type="button" className="fw-standard" disabled={cliBusy} onClick={() => void connectCli()}>{cliBusy ? '正在连接…' : '连接本机Codex CLI'}</button></div></div>
          {cliStatus && <p className="fw-infobar" role="status"><Icon name="info" />{cliStatus}</p>}
        </section>
      </main>
    </div>
  );
}
