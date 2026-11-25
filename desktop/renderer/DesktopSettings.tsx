import { lazy, Suspense, useEffect, useState } from 'react';
import { SelectionSettings } from '../../src/ui/SelectionSettings';
import { SettingsPanel } from '../../src/ui/SettingsPanel';
import { FlowMark, Icon } from '../../src/ui/Icons';
import { readImageSettings, saveImageSettings, DEFAULT_IMAGE_SETTINGS } from '../../src/storage/image-settings';
import { readSettings, writeAppearance, writeSetting, DEFAULT_SETTINGS } from '../../src/storage/settings';
import { readScope, SCOPE_KEY, scopeAllows } from '../../src/storage/site-scope';
import { saveProvider } from '../../src/storage/provider';
import { browser } from './browser';
import '../../src/ui/floating.css';

const bridge = (window as any).flowwordDesktop;
const ModelSettings = lazy(() => import('../../entrypoints/settings/main').then((module) => ({ default: module.Settings })));

const HOTKEY_ACTIONS = [
  { id: 'capture', label: '桌面截图翻译', desc: '系统任意位置框选屏幕英文并本地 OCR', fallback: 'Control+Alt+F9' },
  { id: 'toggle-playback', label: '暂停与继续视频', desc: '控制软件内最近聚焦的学习视频窗口', fallback: 'Control+Alt+F8' },
  { id: 'repeat-sentence', label: '重听当前句', desc: '按真实字幕句末边界重听当前原句', fallback: 'Control+Alt+F7' },
] as const;

// formatAccelerator 将键盘事件映射为合法的 Electron 全局快捷键格式，修复 Space/方向键/Alt 组合异常
function formatAccelerator(event: React.KeyboardEvent<HTMLInputElement>): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return null;
  const modifiers = [
    event.ctrlKey && 'Control',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    event.metaKey && 'Super',
  ].filter(Boolean) as string[];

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

// DesktopSettings 桌面学习偏好与网站范围面板
export function DesktopSettings() {
  const [tab, setTab] = useState<'video' | 'text' | 'image' | 'scope'>('video');
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [sites, setSites] = useState<{ id?: number; origin: string; title: string }[]>([]);
  const [scope, setScope] = useState<any>();
  const [error, setError] = useState('');
  const [image, setImage] = useState(DEFAULT_IMAGE_SETTINGS);

  useEffect(() => {
    void readSettings().then(setSettings);
    void readScope().then(setScope);
    void bridge.invoke('sites').then(setSites).catch(() => {});
    void readImageSettings().then(setImage);
    const unsub = bridge.subscribe((event: any) => {
      if (event.sitesChanged) void bridge.invoke('sites').then(setSites).catch(() => {});
    });
    return unsub;
  }, []);

  async function changeSite(origin: string | undefined, value: boolean) {
    const current = (await readScope()) || { allSites: true, allowed: [], blocked: [] };
    const next = origin
      ? {
          ...current,
          allowed: value ? [...new Set([...current.allowed, origin])] : current.allowed.filter((item: string) => item !== origin),
          blocked: value ? current.blocked.filter((item: string) => item !== origin) : [...new Set([...current.blocked, origin])],
        }
      : { ...current, allSites: value };
    await browser.storage.local.set({ [SCOPE_KEY]: next });
    setScope(next);
  }

  return (
    <div className="fw-app desktop-preferences" data-theme="dark">
      <div className="dk-seg-tabs" role="tablist" aria-label="学习偏好分类">
        {(
          [
            ['video', '视频学习'],
            ['text', '文字学习'],
            ['image', '图片翻译'],
            ['scope', '网站范围'],
          ] as const
        ).map(([id, title]) => (
          <button
            type="button"
            key={id}
            className="dk-seg-btn"
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
          >
            {title}
          </button>
        ))}
      </div>

      <div className="dk-pref-body">
        {tab === 'scope' ? (
          <div className="dk-scope-list">
            <label className="dk-toggle-row">
              <div>
                <strong>在全部内置学习网页启用</strong>
                <span>对所有在内置学习浏览器中打开的英文网站启用划词与字幕助手</span>
              </div>
              <input
                type="checkbox"
                className="dk-switch-input"
                checked={scope?.allSites !== false}
                onChange={(event) => void changeSite(undefined, event.target.checked)}
              />
            </label>
            {sites.length > 0 ? (
              sites.map((site) => (
                <label className="dk-toggle-row desktop-site" key={site.origin}>
                  <div>
                    <strong>{site.title || site.origin}</strong>
                    <span>{site.origin}</span>
                  </div>
                  <input
                    type="checkbox"
                    className="dk-switch-input"
                    checked={scopeAllows(scope, site.origin)}
                    onChange={(event) => void changeSite(site.origin, event.target.checked)}
                  />
                </label>
              ))
            ) : (
              <p className="dk-muted-note">在主面板打开英文网页后，可在此逐站控制启用状态。</p>
            )}
          </div>
        ) : tab === 'text' ? (
          <SelectionSettings />
        ) : tab === 'image' ? (
          <div className="dk-image-pref">
            <label className="dk-toggle-row">
              <div>
                <strong>启用全局框选</strong>
                <span>允许通过全局热键或主面板截取当前屏幕文字</span>
              </div>
              <input
                type="checkbox"
                className="dk-switch-input"
                checked={image.enabled}
                onChange={(event) => {
                  const next = { ...image, enabled: event.target.checked };
                  setImage(next);
                  void saveImageSettings(next).catch(() => setError('图片配置保存失败'));
                }}
              />
            </label>
            <label className="dk-toggle-row">
              <div>
                <strong>识别后自动翻译</strong>
                <span>本地 OCR 完成后立即使用当前已启用的翻译服务翻译识别文字</span>
              </div>
              <input
                type="checkbox"
                className="dk-switch-input"
                checked={image.autoTranslate}
                onChange={(event) => {
                  const next = { ...image, autoTranslate: event.target.checked };
                  setImage(next);
                  void saveImageSettings(next).catch(() => setError('图片配置保存失败'));
                }}
              />
            </label>
            <div className="dk-image-pref-foot">
              <p className="dk-muted-note">截图始终留在本机，开启联网后仅将识别出的文字交给已授权服务。</p>
              <button
                type="button"
                className="dk-btn dk-btn-secondary"
                onClick={() => void bridge.invoke('capture').catch((failure: Error) => setError(failure.message))}
              >
                开始框选
              </button>
            </div>
          </div>
        ) : (
          <SettingsPanel
            settings={settings}
            onAppearance={async (patch) => {
              await writeAppearance(patch);
              setSettings(await readSettings());
            }}
            onOnline={async (online) => {
              await writeSetting('onlineTranslation', online);
              setSettings(await readSettings());
            }}
            onError={setError}
            onProvider={() => document.getElementById('sec-model')?.scrollIntoView({ behavior: 'smooth' })}
          />
        )}
      </div>

      {error && <p className="dk-inline-error" role="alert">{error}</p>}
    </div>
  );
}

// DesktopSettingsPage 桌面完整设置中心，左锚点导航 + 右卡片流，所有核心表单默认可见且无全局CSS污染
export function DesktopSettingsPage() {
  const [hotkeyAction, setHotkeyAction] = useState<string>('capture');
  const [shortcut, setShortcut] = useState('Control+Alt+F9');
  const [shortcutsMap, setShortcutsMap] = useState<Record<string, string>>({
    capture: 'Control+Alt+F9',
    'toggle-playback': 'Control+Alt+F8',
    'repeat-sentence': 'Control+Alt+F7',
  });
  const [shortcutNotice, setShortcutNotice] = useState('');
  const [shortcutIsError, setShortcutIsError] = useState(false);
  const [cliStatus, setCliStatus] = useState('');
  const [cliBusy, setCliBusy] = useState(false);
  const [activeNav, setActiveNav] = useState('sec-shortcuts');
  const [providerLabel, setProviderLabel] = useState('读取中…');
  const [providerLive, setProviderLive] = useState(false);

  async function refreshHeader() {
    const [config, pub] = await Promise.all([
      bridge.invoke('storage:get').catch(() => ({})),
      browser.runtime.sendMessage({ type: 'FLOWWORD_PROVIDER_PUBLIC' }).catch(() => null),
    ]);
    if (config) {
      const nextMap = {
        capture: config.desktopShortcuts?.capture || config.shortcut || 'Control+Alt+F9',
        'toggle-playback': config.desktopShortcuts?.['toggle-playback'] || 'Control+Alt+F8',
        'repeat-sentence': config.desktopShortcuts?.['repeat-sentence'] || 'Control+Alt+F7',
      };
      setShortcutsMap(nextMap);
      setShortcut(nextMap[hotkeyAction as keyof typeof nextMap] || '');
    }
    if (pub?.ok) {
      const live = pub.mode === 'cloud' || pub.mode === 'codex-cli' || pub.mode === 'mymemory';
      setProviderLive(live);
      setProviderLabel(
        pub.mode === 'cloud'
          ? `云端模型 · ${pub.model || '已配置'}`
          : pub.mode === 'codex-cli'
            ? `Codex CLI · ${pub.model || '默认模型'}`
            : pub.mode === 'mymemory'
              ? 'MyMemory 参考机译'
              : '联网已关闭',
      );
    }
  }

  useEffect(() => {
    void refreshHeader();
    const unsub = bridge.subscribe((event: any) => {
      if (event.message?.type === 'FLOWWORD_PROVIDER_CHANGED' || event.storage) void refreshHeader();
    });
    return unsub;
  }, []);

  function selectAction(action: string) {
    setHotkeyAction(action);
    setShortcut(shortcutsMap[action] || '');
    setShortcutNotice('');
    setShortcutIsError(false);
  }

  async function saveShortcut() {
    setShortcutNotice('');
    setShortcutIsError(false);
    try {
      const res = await bridge.invoke('shortcut', { action: hotkeyAction, shortcut });
      const saved = res?.shortcut || shortcut;
      setShortcutsMap((prev) => ({ ...prev, [hotkeyAction]: saved }));
      setShortcut(saved);
      setShortcutNotice('已注册全局快捷键');
    } catch (error) {
      setShortcutIsError(true);
      setShortcutNotice(error instanceof Error ? error.message : '快捷键注册失败');
    }
  }

  async function connectCli() {
    setCliBusy(true);
    setCliStatus('正在检查本机 Codex CLI 登录状态…');
    try {
      const connection: { endpoint: string; token: string } = await bridge.invoke('cli:start');
      await saveProvider({ mode: 'codex-cli', endpoint: connection.endpoint, apiKey: connection.token, model: '', prefetch: false });
      await writeSetting('onlineTranslation', true);
      await browser.runtime.sendMessage({ type: 'FLOWWORD_PROVIDER_CHANGED' });
      setCliStatus('已连接本机 Codex CLI 并设为当前翻译服务');
      void refreshHeader();
    } catch (failure) {
      setCliStatus(failure instanceof Error ? failure.message : '本机 Codex CLI 启动失败');
    } finally {
      setCliBusy(false);
    }
  }

  function jumpTo(id: string) {
    setActiveNav(id);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <div className="dk-shell dk-settings-shell">
      <header className="dk-topbar">
        <div className="dk-brand">
          <span className="dk-logo"><FlowMark size={20} /></span>
          <div className="dk-brand-copy">
            <strong>FlowWord</strong>
            <span>桌面设置中心</span>
          </div>
        </div>

        <div className="dk-status-group">
          <span className={`dk-pill-static ${providerLive ? 'is-live' : ''}`}>
            <span className="dk-dot" aria-hidden="true" />
            <span>{providerLabel}</span>
          </span>
        </div>

        <nav className="dk-top-actions" aria-label="窗口切换">
          <button type="button" className="dk-btn dk-btn-secondary" onClick={() => void bridge.invoke('open', 'home')}>
            返回主面板
          </button>
          <button type="button" className="dk-btn dk-btn-secondary" onClick={() => void bridge.invoke('open', 'wordbook')}>
            <Icon name="bookmark" size={16} />
            <span>单词本与复习</span>
          </button>
        </nav>
      </header>

      <div className="dk-settings-layout">
        <aside className="dk-settings-rail" aria-label="设置分区导航">
          <div className="dk-rail-box">
            <p className="dk-rail-title">配置导航</p>
            <nav className="dk-rail-nav">
              {[
                ['sec-shortcuts', '1. 全局快捷键'],
                ['sec-model', '2. 翻译模型与密钥'],
                ['sec-prefs', '3. 学习偏好与网站'],
                ['sec-cli', '4. 本机 Codex CLI'],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`dk-rail-item ${activeNav === id ? 'is-active' : ''}`}
                  onClick={() => jumpTo(id!)}
                >
                  {label}
                </button>
              ))}
            </nav>
          </div>

          <div className="dk-rail-summary">
            <p className="dk-rail-title">当前全局热键</p>
            {HOTKEY_ACTIONS.map((item) => (
              <div key={item.id} className="dk-rail-hotkey">
                <span>{item.label}</span>
                <kbd className="dk-kbd">{shortcutsMap[item.id] || item.fallback}</kbd>
              </div>
            ))}
          </div>
        </aside>

        <div className="dk-settings-content">
          <section id="sec-shortcuts" className="dk-card" aria-label="全局快捷键设置">
            <div className="dk-card-head">
              <div>
                <h2>全局快捷键</h2>
                <p>关闭浏览器后仍可在系统任意位置触发；视频热键控制软件内最近打开的学习窗口</p>
              </div>
            </div>

            <div className="dk-hotkey-cards">
              {HOTKEY_ACTIONS.map((item) => {
                const selected = hotkeyAction === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`dk-hotkey-card ${selected ? 'is-selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() => selectAction(item.id)}
                  >
                    <span className="dk-hotkey-card-title">{item.label}</span>
                    <kbd className="dk-kbd">{shortcutsMap[item.id] || item.fallback}</kbd>
                  </button>
                );
              })}
            </div>

            <div className="dk-hotkey-editor">
              <select
                className="dk-select"
                aria-label="快捷键功能"
                value={hotkeyAction}
                onChange={(event) => selectAction(event.target.value)}
              >
                {HOTKEY_ACTIONS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>

              <div className="dk-hotkey-input-row">
                <input
                  className="dk-input dk-hotkey-input"
                  aria-label="快捷键"
                  value={shortcut}
                  readOnly
                  placeholder="请按下含 Ctrl / Alt 的组合键"
                  onKeyDown={(event) => {
                    event.preventDefault();
                    const combo = formatAccelerator(event);
                    if (combo) setShortcut(combo);
                  }}
                />
                <button type="button" className="dk-btn dk-btn-primary" onClick={() => void saveShortcut()}>
                  保存快捷键
                </button>
              </div>
            </div>

            {shortcutNotice && (
              <p className={`dk-inline-status ${shortcutIsError ? 'is-error' : ''}`} role="status">
                {shortcutNotice}
              </p>
            )}
          </section>

          <section id="sec-model" className="dk-card" aria-label="翻译模型与服务设置">
            <div id="desktop-model" className="dk-model-host">
              <Suspense fallback={<p className="dk-muted-note">正在读取翻译服务配置…</p>}>
                <ModelSettings />
              </Suspense>
            </div>
          </section>

          <section id="sec-prefs" className="dk-card" aria-label="视频文字图片偏好">
            <div className="dk-card-head">
              <div>
                <h2>学习偏好与网站范围</h2>
                <p>自定义内置学习浏览器中的视频字幕外观、划词/悬浮行为与图片翻译选项</p>
              </div>
            </div>
            <DesktopSettings />
          </section>

          <section id="sec-cli" className="dk-card" aria-label="本机 Codex CLI 桥接">
            <div className="dk-card-head">
              <div>
                <h2>本机 Codex CLI 一键桥接</h2>
                <p>复用本机已登录的 ChatGPT Codex CLI，无需手动填写 API Key（冷启动较慢，关闭自动预译）</p>
              </div>
              <button type="button" className="dk-btn dk-btn-secondary" disabled={cliBusy} onClick={() => void connectCli()}>
                {cliBusy ? '正在连接…' : '连接本机Codex CLI'}
              </button>
            </div>
            {cliStatus && <p className="dk-inline-status" role="status">{cliStatus}</p>}
          </section>
        </div>
      </div>
    </div>
  );
}
