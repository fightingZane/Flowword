import { browser, type Browser } from 'wxt/browser';
import { handleSourceReplay } from './source-replay';
import { handleSiteScope } from './site-scope';

export const DESKTOP_HOST_NAME = 'com.flowword.desktop';
export const DESKTOP_BRIDGE_KEY = 'flowword.desktopBridge.v1';

export interface DesktopBridgeStatus {
  enabled: boolean;
  hasPermission: boolean;
  connected: boolean;
  hostReady: boolean;
  extensionId: string;
  lastError: string;
}

interface BridgeRequest {
  id?: number;
  type?: string;
  windowTitle?: string;
  command?: 'toggle-playback' | 'repeat-sentence' | 'play-pause';
  tabId?: number;
  source?: unknown;
  version?: string;
  url?: string;
}

interface ContentPing {
  type?: string;
  isVideoPage?: boolean;
  enabled?: boolean;
  phase?: string;
  paused?: boolean;
  title?: string;
  url?: string;
}

let port: Browser.runtime.Port | null = null;
let connected = false;   // 浏览器到本机中转程序的连接
let desktopReady = false;   // 中转程序已连上正在运行的桌面版
let enabled = true;   // 默认开启：装好扩展和桌面版即自动连接，可在设置里关闭
let lastError = '';
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectDelay = 1500;
let initialized = false;
const siteGrantPrefix = 'flowword-desktop-site:';
interface SiteGrant { origin: string; tabId: number; expires: number }

function webOrigin(value: string): string {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.origin : '';
  } catch { return ''; }
}

// confirmDesktopSite 使用可信扩展页触发的授权确认，重新核对原标签的站点后再通知桌面
export async function confirmDesktopSite(token: unknown): Promise<object> {
  if (typeof token !== 'string' || !/^[\da-f-]{36}$/.test(token)) throw new Error('授权请求无效');
  const key = siteGrantPrefix + token;
  const pending = (await browser.storage.session.get(key))[key] as SiteGrant | undefined;
  if (!pending || pending.expires < Date.now()) throw new Error('授权请求已过期，请重新发起');
  const tab = await browser.tabs.get(pending.tabId);
  if (webOrigin(tab.url || '') !== pending.origin) throw new Error('原标签已切换网站，请重新发起');
  if (!await browser.permissions.contains({ origins: [pending.origin + '/*'] })) throw new Error('浏览器未授予网站权限');
  await browser.storage.session.remove(key);
  await handleSiteScope({ type: 'FLOWWORD_SCOPE_SITE', origin: pending.origin, enabled: true });
  await browser.tabs.update(pending.tabId, { active: true });
  if (tab.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true });
  sendRaw({ type: 'site-authorized', tabId: pending.tabId, origin: pending.origin });
  return { ok: true };
}

function normalizeTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

// titleMatches 判断浏览器窗口标题（例如 "Video - YouTube - Microsoft Edge"）与页面标题是否匹配
export function titleMatches(windowTitle: string, pageTitle: string): boolean {
  const win = normalizeTitle(windowTitle);
  const page = normalizeTitle(pageTitle);
  if (!win || !page) return false;
  if (win === page) return true;
  if (!win.startsWith(page)) return false;
  // 页面标题必须完整匹配，末尾只接受浏览器或其资料名，避免「Lecture 1」命中「Lecture 10」
  return /^\s+[-–—]\s+(?:[^–—]*?\s+[-–—]\s+)?(?:microsoft\s+edge|google\s+chrome|brave|chromium|vivaldi|opera|arc|firefox)(?:\s|$)/i.test(win.slice(page.length));
}

function detectBrowserKind(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Edg\//i.test(ua)) return 'msedge';
  if (/OPR\//i.test(ua)) return 'opera';
  if (/Vivaldi\//i.test(ua)) return 'vivaldi';
  if (/Firefox\//i.test(ua)) return 'firefox';
  if (typeof navigator !== 'undefined' && 'brave' in navigator) return 'brave';
  return /Chrome\//i.test(ua) ? 'chrome' : 'browser';
}

async function hasNativePermission(): Promise<boolean> {
  try {
    return await browser.permissions.contains({ permissions: ['nativeMessaging'] });
  } catch {
    return false;
  }
}

async function pingTab(tabId: number): Promise<ContentPing | null> {
  try {
    const response = await browser.tabs.sendMessage(tabId, { type: 'FLOWWORD_PING' }) as ContentPing | undefined;
    return response?.type === 'FLOWWORD_STATUS' ? response : null;
  } catch {
    return null;
  }
}

interface TabProbeResult {
  handled: boolean;
  reason: 'ready' | 'disabled' | 'no-video' | 'not-authorized' | 'no-tab';
  tabId?: number;
  title?: string;
  url?: string;
  phase?: string;
  paused?: boolean;
}

// resolveTargetTab 找到与桌面目标浏览器窗口对应的活动标签页，并检查扩展视频能力
async function resolveTargetTab(windowTitle = '', preferredTabId?: number): Promise<TabProbeResult> {
  if (typeof preferredTabId === 'number') {
    const ping = await pingTab(preferredTabId);
    if (ping && (!windowTitle || titleMatches(windowTitle, ping.title || ''))) {
      if (!ping.enabled) return { handled: false, reason: 'disabled', tabId: preferredTabId, title: ping.title, url: ping.url, phase: ping.phase };
      if (!ping.isVideoPage) return { handled: false, reason: 'no-video', tabId: preferredTabId, title: ping.title, url: ping.url, phase: ping.phase };
      return { handled: true, reason: 'ready', tabId: preferredTabId, title: ping.title, url: ping.url, phase: ping.phase, paused: typeof ping.paused === 'boolean' ? ping.paused : undefined };
    }
    return { handled: false, reason: 'no-tab' };
  }

  const activeTabs = await browser.tabs.query({ active: true }).catch(() => [] as Browser.tabs.Tab[]);
  if (!activeTabs.length) return { handled: false, reason: 'no-tab' };

  const focusedTabs = await browser.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => [] as Browser.tabs.Tab[]);
  const focusedId = focusedTabs[0]?.id;

  const candidates = await Promise.all(activeTabs.filter((tab) => tab.id !== undefined).map(async (tab) => {
    const ping = await pingTab(tab.id!);
    const pageTitle = ping?.title || tab.title || '';
    const matched = windowTitle ? titleMatches(windowTitle, pageTitle) : false;
    return { tab, ping, pageTitle, matched, focused: tab.id === focusedId };
  }));

  // 优先：标题精确命中且有内容脚本
  const matched = candidates.filter((item) => item.matched);
  if (matched.length > 1) return { handled: false, reason: 'no-tab' };
  const exact = matched[0];
  if (exact && exact.ping) {
    if (!exact.ping.enabled) return { handled: false, reason: 'disabled', tabId: exact.tab.id, title: exact.pageTitle, url: exact.ping.url || exact.tab.url, phase: exact.ping.phase };
    if (!exact.ping.isVideoPage) return { handled: false, reason: 'no-video', tabId: exact.tab.id, title: exact.pageTitle, url: exact.ping.url || exact.tab.url, phase: exact.ping.phase };
    return { handled: true, reason: 'ready', tabId: exact.tab.id, title: exact.pageTitle, url: exact.ping.url || exact.tab.url, phase: exact.ping.phase, paused: typeof exact.ping.paused === 'boolean' ? exact.ping.paused : undefined };
  }

  // 标题命中了某个未注入脚本的标签（例如网站未授权）
  const exactUnauthorized = candidates.find((item) => item.matched && !item.ping);
  if (exactUnauthorized) {
    return { handled: false, reason: 'not-authorized', tabId: exactUnauthorized.tab.id, title: exactUnauthorized.pageTitle, url: exactUnauthorized.tab.url };
  }

  if (windowTitle && candidates.length > 1) return { handled: false, reason: 'no-tab' };

  // 未传标题或无法从 tab.title 读取时，若只有一个窗口或当前聚焦窗口有内容脚本视频页则采用
  const focused = candidates.find((item) => item.focused) ?? candidates[0];
  if (focused?.ping) {
    if (windowTitle) return { handled: false, reason: 'no-tab', title: windowTitle };
    if (!focused.ping.enabled) return { handled: false, reason: 'disabled', tabId: focused.tab.id, title: focused.pageTitle, url: focused.ping.url, phase: focused.ping.phase };
    if (!focused.ping.isVideoPage) return { handled: false, reason: 'no-video', tabId: focused.tab.id, title: focused.pageTitle, url: focused.ping.url, phase: focused.ping.phase };
    return { handled: true, reason: 'ready', tabId: focused.tab.id, title: focused.pageTitle, url: focused.ping.url, phase: focused.ping.phase, paused: typeof focused.ping.paused === 'boolean' ? focused.ping.paused : undefined };
  }

  return { handled: false, reason: 'not-authorized', tabId: focused?.tab.id, title: focused?.pageTitle || windowTitle };
}

function sendRaw(payload: Record<string, unknown>): boolean {
  if (!port || !connected) return false;
  try {
    port.postMessage(payload);
    return true;
  } catch {
    return false;
  }
}

async function handleRequest(message: BridgeRequest): Promise<void> {
  const id = typeof message?.id === 'number' ? message.id : undefined;
  const reply = (payload: Record<string, unknown>) => {
    if (id !== undefined) sendRaw({ type: 'reply', id, ...payload });
  };
  if (message.type === 'desktop-state') {
    desktopReady = (message as { connected?: boolean }).connected === true;
    lastError = desktopReady ? '' : '桌面版没有运行，启动后会自动连接';
    return;
  }
  desktopReady = true;   // 收到桌面版请求说明对方在线（兼容不发送状态的旧中转程序）
  try {
    if (message.type === 'ping') {
      reply({ ok: true, extensionId: browser.runtime.id, version: browser.runtime.getManifest().version, browser: detectBrowserKind() });
      return;
    }
    if (message.type === 'probe') {
      const result = await resolveTargetTab(message.windowTitle || '', message.tabId);
      reply({ ok: true, ...result });
      return;
    }
    if (message.type === 'continue-source') {
      const result = await handleSourceReplay({ type: 'FLOWWORD_CONTINUE_SOURCE', source: message.source }, { url: browser.runtime.getURL('/') }, true);
      reply({ ...result });
      return;
    }
    if (message.type === 'reload-extension') {
      if (!/^\d+(?:\.\d+){1,3}$/.test(message.version || '') || message.version === browser.runtime.getManifest().version) {
        reply({ ok: false, reason: 'invalid-version' });
        return;
      }
      const tabs = await browser.tabs.query({});
      const states = await Promise.all(tabs.flatMap(tab => tab.id === undefined ? [] : [pingTab(tab.id)]));
      if (states.some(state => state?.phase && !['IDLE', 'RESUME'].includes(state.phase))) {
        reply({ ok: false, reason: 'busy' });
        return;
      }
      reply({ ok: true });
      setTimeout(() => browser.runtime.reload(), 200);
      return;
    }
    if (message.type === 'authorize-site' && typeof message.tabId === 'number') {
      const tab = await browser.tabs.get(message.tabId);
      const origin = webOrigin(tab.url || '');
      if (!origin || origin !== webOrigin(message.url || '')) {
        reply({ ok: false, reason: 'no-tab' });
        return;
      }
      const token = crypto.randomUUID();
      await browser.storage.session.set({ [siteGrantPrefix + token]: { origin, tabId: message.tabId, expires: Date.now() + 300000 } satisfies SiteGrant });
      await browser.windows.create({ url: browser.runtime.getURL('/settings.html') + '?authorize=' + token, type: 'popup', width: 460, height: 300 });
      reply({ ok: true });
      return;
    }
    if (message.type === 'command' && (message.command === 'toggle-playback' || message.command === 'repeat-sentence' || message.command === 'play-pause')) {
      const probe = await resolveTargetTab(message.windowTitle || '', message.tabId);
      if (!probe.handled || probe.tabId === undefined) {
        reply({ ok: false, handled: false, reason: probe.reason, title: probe.title, url: probe.url });
        return;
      }
      const result = await browser.tabs.sendMessage(probe.tabId, {
        type: 'FLOWWORD_COMMAND',
        command: message.command,
        desktop: true,
      }) as Record<string, unknown> | undefined;
      if (!result || result.ok !== true) {
        reply({
          ok: false,
          handled: false,
          reason: typeof result?.reason === 'string' ? result.reason : 'command-failed',
          alreadyPaused: result?.alreadyPaused === true,
          error: typeof result?.error === 'string' ? result.error : '扩展未能处理当前视频',
          tabId: probe.tabId,
          title: probe.title,
        });
        return;
      }
      reply({
        ok: true,
        handled: true,
        tabId: probe.tabId,
        phase: result.phase,
        paused: result.paused === true,
        resumed: result.resumed === true,
        text: typeof result.text === 'string' ? result.text : '',
        start: typeof result.start === 'number' ? result.start : undefined,
        end: typeof result.end === 'number' ? result.end : undefined,
        title: typeof result.title === 'string' ? result.title : probe.title,
        url: typeof result.url === 'string' ? result.url : probe.url,
        videoKey: typeof result.videoKey === 'string' ? result.videoKey : undefined,
      });
      return;
    }
    reply({ ok: false, error: '未知桌面请求' });
  } catch (error) {
    reply({ ok: false, error: error instanceof Error ? error.message : '桌面连接处理失败' });
  }
}

function clearReconnect() {
  if (reconnectTimer !== undefined) {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
  }
}

function disconnect() {
  clearReconnect();
  connected = false;
  desktopReady = false;
  if (port) {
    try { port.disconnect(); } catch { /* 忽略已关闭连接 */ }
    port = null;
  }
}

function scheduleReconnect() {
  clearReconnect();
  if (!enabled) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    void connect();
  }, reconnectDelay);
  reconnectDelay = Math.min(30000, Math.round(reconnectDelay * 1.6));
}

async function connect(): Promise<void> {
  if (!enabled) { disconnect(); return; }
  if (port && connected) return;
  if (!await hasNativePermission()) {
    disconnect();
    lastError = '扩展缺少原生消息权限，请重新加载扩展';
    return;
  }
  const runtime = browser.runtime as typeof browser.runtime & { connectNative?: (name: string) => Browser.runtime.Port };
  if (typeof runtime.connectNative !== 'function') {
    lastError = '当前浏览器不支持原生消息连接';
    return;
  }
  disconnect();
  try {
    const next = runtime.connectNative(DESKTOP_HOST_NAME);
    port = next;
    connected = true;
    lastError = '';
    reconnectDelay = 1500;
    next.onMessage.addListener((raw) => {
      if (raw && typeof raw === 'object') void handleRequest(raw as BridgeRequest);
    });
    next.onDisconnect.addListener(() => {
      const message = browser.runtime.lastError?.message || '';
      if (port === next) {
        port = null;
        connected = false;
        desktopReady = false;
        lastError = /not found/i.test(message) ? '没找到 FloWord 桌面版：安装并打开一次桌面版后会自动连接' : message || '桌面版连接已断开，正在重试';
        scheduleReconnect();
      }
    });
    next.postMessage({
      type: 'hello',
      extensionId: browser.runtime.id,
      version: browser.runtime.getManifest().version,
      browser: detectBrowserKind(),
    });
  } catch (error) {
    port = null;
    connected = false;
    lastError = error instanceof Error ? error.message : '连接桌面版失败';
    scheduleReconnect();
  }
}

export function notifyDesktopPanelState(phase: string, paused: boolean, tabId?: number, title?: string, url?: string): void {
  if (!connected) { void connect(); return; }   // 后台被浏览器回收过时，借页面事件把连接接回来
  sendRaw({ type: 'panel-state', phase, paused, tabId, title, url });
}

export async function getDesktopBridgeStatus(): Promise<DesktopBridgeStatus> {
  const stored = await browser.storage.local.get(DESKTOP_BRIDGE_KEY).catch(() => ({} as Record<string, unknown>));
  enabled = stored[DESKTOP_BRIDGE_KEY] !== false;
  const hasPermission = await hasNativePermission();
  return {
    enabled,
    hasPermission,
    connected: enabled && hasPermission && connected && desktopReady,
    hostReady: enabled && hasPermission && connected,
    extensionId: browser.runtime.id,
    lastError: enabled && !(connected && desktopReady) ? (lastError || (connected ? '正在等待桌面版' : '正在连接桌面版')) : '',
  };
}

export async function setDesktopBridgeEnabled(next: boolean): Promise<DesktopBridgeStatus> {
  enabled = next;
  await browser.storage.local.set({ [DESKTOP_BRIDGE_KEY]: next });
  if (next) {
    reconnectDelay = 1500;
    await connect();
  } else {
    lastError = '';
    disconnect();
  }
  return getDesktopBridgeStatus();
}

export function initDesktopBridge(): void {
  if (initialized) return;
  initialized = true;
  void getDesktopBridgeStatus().then((status) => {
    if (status.enabled && status.hasPermission) void connect();
  }).catch(() => {});
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(DESKTOP_BRIDGE_KEY in changes)) return;
    enabled = changes[DESKTOP_BRIDGE_KEY]?.newValue !== false;
    if (enabled) { reconnectDelay = 1500; void connect(); }
    else { lastError = ''; disconnect(); }
  });
  browser.permissions.onRemoved.addListener((removed) => {
    if (removed.permissions?.includes('nativeMessaging')) {
      lastError = '原生连接权限已撤销';
      disconnect();
    }
  });
}
