const { app, BrowserWindow, ipcMain, globalShortcut, screen, desktopCapturer, Tray, Menu, nativeImage, nativeTheme, systemPreferences } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const root = __dirname;
const data = process.env.FLOWWORD_DESKTOP_DATA || path.join(process.env.PORTABLE_EXECUTABLE_DIR || path.resolve(root, '../.local'), 'FlowWordData');
app.setPath('userData', data);
let settings = {}; let queue = Promise.resolve(); let ball; let panel; let tray; let overlay; let lastRecognition = ''; let currentScreenshot = '';
let recognitionPending = false;
let captureBusy = false; let quitting = false;
const windows = new Set();
const singletons = new Map();
const pages = new Set(); const pendingRpc = new Map(); const replaySources = new Map(); let service; let rpcSequence = 0;
const windowIcon = path.join(root, 'dist/icons/256.png');
const WINDOW_PRESETS = {
  home: { width: 1080, height: 760, minWidth: 720, minHeight: 560, title: 'FlowWord · 桌面学习' },
  settings: { width: 1080, height: 780, minWidth: 720, minHeight: 580, title: 'FlowWord · 桌面设置' },
  wordbook: { width: 1200, height: 820, minWidth: 780, minHeight: 580, title: 'FlowWord · 单词本与复习' },
  pdf: { width: 1120, height: 820, minWidth: 720, minHeight: 560, title: 'FlowWord · 本地 PDF 阅读' },
  capture: { backgroundColor: '#000000' },
  ball: { width: 68, height: 68 },
};
// micaSupported 判断系统是否支持云母窗口材质，无参数，Windows 11 22H2 起可用，其他系统使用纯色背景
const micaSupported = process.platform === 'win32' && Number(require('node:os').release().split('.')[2]) >= 22621;
const FRAMED = new Set(['home', 'settings', 'wordbook', 'pdf']);
// windowChrome 返回与系统应用一致的窗口外观，mode 为界面入口，主面板与设置使用云母，其余按系统明暗取纯色
function windowChrome(mode) {
  if (!FRAMED.has(mode)) return {};
  const dark = nativeTheme.shouldUseDarkColors; const mica = micaSupported && (mode === 'home' || mode === 'settings');
  return { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#ffffff' : '#1b1b1b', height: 48 }, ...(mica ? { backgroundMaterial: 'mica', backgroundColor: '#00000000' } : { backgroundColor: dark ? '#202020' : '#f3f3f3' }) };
}
// appearance 汇总系统外观，无参数，强调色取自 Windows 个性化设置，不包含任何用户资料
function appearance() { let accent = ''; try { accent = '#' + systemPreferences.getAccentColor().slice(0, 6); } catch {} return { accent: /^#[0-9a-f]{6}$/i.test(accent) ? accent : '#0078d4', dark: nativeTheme.shouldUseDarkColors, mica: micaSupported }; }
const networkRequests = new Map();
let trustedDocument;
let cliBridge;
let activeLearningWindow;
const CONTENT_STORAGE_READ_KEYS = new Set(['flowword.enabled.v1', 'flowword.scope.v1', 'flowword.selection.v1', 'flowword.selectionLayout.v1', 'flowword.position.v1', 'flowword.offset.v1', 'flowword.appearance.v1', 'flowword.onlineTranslation.v1', 'flowword.image.settings.v1']);
const CONTENT_STORAGE_WRITE_KEYS = new Set(['flowword.enabled.v1', 'flowword.position.v1', 'flowword.offset.v1', 'flowword.appearance.v1', 'flowword.selection.v1', 'flowword.selectionLayout.v1', 'flowword.onlineTranslation.v1']);
const dictionaryCache = new Map();
let ocrWorker;
let ocrIdleTimer;
let ocrBusy = false;
// pickContentStorage 按白名单过滤外部学习网页可读的配置字段，隔离授权域名与桌面热键
function pickContentStorage(source) {
  const output = {};
  for (const [key, value] of Object.entries(source || {})) if (CONTENT_STORAGE_READ_KEYS.has(key)) output[key] = value;
  return output;
}
// disposeOcrWorker 终止并释放温热OCR工作线程，无参数，取消、出错或退出时调用
function disposeOcrWorker() {
  clearTimeout(ocrIdleTimer); ocrIdleTimer = undefined;
  const worker = ocrWorker; ocrWorker = undefined;
  return worker ? worker.terminate().catch(() => {}) : Promise.resolve();
}
// scheduleOcrIdle 空闲90秒后自动释放OCR工作线程，平衡连续识别延迟与内存占用
function scheduleOcrIdle() {
  clearTimeout(ocrIdleTimer);
  ocrIdleTimer = setTimeout(() => { if (!ocrBusy) void disposeOcrWorker(); }, 90000);
  ocrIdleTimer.unref?.();
}
// normalizeBrowseUrl 补全普通域名缺失的协议头，仅放行HTTP/HTTPS且拒绝携带账号密码
function normalizeBrowseUrl(rawValue) {
  const raw = String(rawValue ?? '').trim();
  if (!raw || /\s/.test(raw)) throw new Error('请输入有效网页地址');
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)
    ? raw
    : (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(raw) ? 'http://' : 'https://') + raw;
  const url = new URL(candidate);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入有效网页地址');
  return url;
}
// browse 在独立浏览器窗口加载真实网页，url只允许HTTP与HTTPS，远程页没有桌面配置接口
function browse(value) {
  const source = typeof value === 'object' ? value : undefined;
  const url = normalizeBrowseUrl(source ? source.url : value);
  const win = new BrowserWindow({ width: 1280, height: 850, minWidth: 720, minHeight: 540, autoHideMenuBar: true, icon: windowIcon, backgroundColor: nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3', webPreferences: { preload: path.join(root, 'content-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
  pages.add(win);
  const emitSites = () => notify({ sitesChanged: true });
  win.on('closed', () => { pages.delete(win); replaySources.delete(win); emitSites(); });
  win.on('page-title-updated', emitSites);
  win.webContents.on('did-navigate', emitSites);
  activeLearningWindow = win; win.on('focus',()=>{activeLearningWindow=win;});
  win.webContents.setWindowOpenHandler(({ url }) => { try { browse(url); } catch {} return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, target) => { if (!/^https?:/.test(target)) event.preventDefault(); });
  if (source && source.source?.kind !== 'web') replaySources.set(win, source);
  void win.loadURL(url.href); emitSites(); return { ok: true, id: win.id, url: url.href };
}
// content RPC只接收隔离预载消息，付费与资料请求由原业务服务验证，批量导出等特权接口不开放
ipcMain.handle('flowword:content', async (event, message) => {
  const win = BrowserWindow.fromWebContents(event.sender); if (!pages.has(win) || event.senderFrame !== event.sender.mainFrame) throw new Error('未知网页来源');
  const type = message?.type;
  if(type==='DESKTOP_NOTICE'){showPanel();notify({error:String(message.error).slice(0,250)});return;}
  if (type === 'DESKTOP_ASSET') { if (message.path !== 'content-scripts/flowword.css') throw new Error('资源不可用'); return fs.readFile(path.join(root, 'dist/content-scripts/flowword.css'), 'utf8'); }
  if (type === 'DESKTOP_STORAGE_GET') return pickContentStorage(settings);
  if (type === 'DESKTOP_STORAGE_SET') { if (!message.value || typeof message.value !== 'object' || Array.isArray(message.value) || Object.keys(message.value).some((key) => !CONTENT_STORAGE_WRITE_KEYS.has(key)) || JSON.stringify(message.value).length > 10000) throw new Error('网页设置字段无效'); settings = { ...settings, ...message.value }; await persist(); notify({ storage: message.value }); return; }
  if (type === 'FLOWWORD_BOOK_OPEN') { openSingleton('wordbook'); return { ok: true }; }
  if(type==='FLOWWORD_PDF_OPEN'){openSingleton('pdf');return {ok:true};}
  if(type==='FLOWWORD_SHORTCUTS_OPEN'){openSingleton('settings');return {ok:true};}
  if(type==='FLOWWORD_COMMANDS_PUBLIC')return {ok:true,commands:Object.entries(settings.desktopShortcuts||{}).map(([name,shortcut])=>({name:name==='capture'?'flowword-image':name,shortcut}))};
  if (type === 'FLOWWORD_SETTINGS_EMBED_CREATE') { openSingleton('settings'); return { ok: false, error: '已打开独立桌面配置窗口' }; }
  if (type === 'FLOWWORD_SOURCE_READY') { const source = replaySources.get(win); if (source) { replaySources.delete(win); win.webContents.send('flowword:event', {message:{type:source.continue ? 'FLOWWORD_SOURCE_CONTINUE' : 'FLOWWORD_SOURCE_REPLAY',source}}); } return {ok:true}; }
  if (type === 'FLOWWORD_SETTINGS_EMBED_REVOKE') return { ok: true };
  const allowed = new Set(['FLOWWORD_DICTIONARY', 'FLOWWORD_LOOKUP_LOCAL', 'FLOWWORD_LOOKUP', 'FLOWWORD_LOOKUP_CANCEL', 'FLOWWORD_TRANSLATE', 'FLOWWORD_CONTEXT', 'FLOWWORD_PREFETCH', 'FLOWWORD_CANCEL', 'FLOWWORD_PROVIDER_PUBLIC', 'FLOWWORD_BOOK_SAVE', 'FLOWWORD_BOOK_LIST', 'FLOWWORD_BOOK_QUERY', 'FLOWWORD_BOOK_STATUS', 'FLOWWORD_REVIEW_DUE', 'FLOWWORD_REVIEW_GRADE', 'FLOWWORD_KNOWLEDGE_GET', 'FLOWWORD_KNOWLEDGE_SET', 'FLOWWORD_HISTORY_APPEND', 'FLOWWORD_HISTORY_LIST', 'FLOWWORD_HISTORY_CLEAR', 'FLOWWORD_ANALYZE', 'FLOWWORD_ANALYZE_CANCEL', 'FLOWWORD_REPLAY_SOURCE', 'FLOWWORD_CONTINUE_SOURCE']);
  if (!allowed.has(type)) return { ok: false, error: '此网页操作未授权' };
  if (!service || service.isDestroyed()) throw new Error('桌面业务服务未就绪');
  const id = ++rpcSequence;
  return new Promise((resolve, reject) => { const timer = setTimeout(() => { pendingRpc.delete(id); reject(new Error('操作超时，请重试')); }, 90000); pendingRpc.set(id, { resolve, timer }); service.webContents.send('flowword:event', { rpc: { id, message, sender: { id: 'flowword-desktop', url: event.senderFrame.url, tab: { id: event.sender.id } } } }); });
});
// persist 串行替换配置文件，无参数，避免并发保存覆盖与写到一半的数据损坏
function persist() { const snapshot = JSON.stringify(settings); const job = queue.then(async () => { await fs.mkdir(data, { recursive: true }); await fs.writeFile(path.join(data, 'settings.tmp'), snapshot); await fs.rename(path.join(data, 'settings.tmp'), path.join(data, 'settings.json')); }); queue = job.catch(() => {}); return job; }
// createWindow 创建可信本地界面，mode区分入口，options只由主进程提供
function createWindow(mode, options = {}, extraQuery = {}) {
  const preset = WINDOW_PRESETS[mode] || {};
  const win = new BrowserWindow({ width: 960, height: 720, autoHideMenuBar: true, icon: windowIcon, backgroundColor: nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3', ...preset, ...windowChrome(mode), webPreferences: { preload: path.join(root, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }, ...options });
  windows.add(win); win.on('closed', () => { windows.delete(win); if (singletons.get(mode) === win) singletons.delete(mode); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) { try { browse(url); } catch {} } return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(root, 'dist/index.html'), { query: { mode, ...extraQuery } });
  if (mode === 'home') win.webContents.once('did-finish-load', () => { if (lastRecognition) win.webContents.send('flowword:event', { recognizedText: lastRecognition }); });
  return win;
}
// openSingleton 复用已打开的同类桌面窗口，避免重复点击弹出多个相同窗口
function openSingleton(mode, extraQuery = {}) {
  const existing = singletons.get(mode);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    if (mode === 'wordbook' && extraQuery.review === '1') void existing.loadFile(path.join(root, 'dist/index.html'), { query: { mode, ...extraQuery } });
    existing.show(); existing.focus(); return existing.id;
  }
  const win = createWindow(mode, {}, extraQuery);
  singletons.set(mode, win);
  return win.id;
}
// showPanel 打开或显示常用面板，无参数，关闭窗口后可从常驻球重新进入
function showPanel() { if (!panel || panel.isDestroyed()) panel = createWindow('home'); if (panel.isMinimized()) panel.restore(); panel.show(); panel.focus(); }
// registerShortcut 注册用户快捷键，value为Electron快捷键格式，失败保留原有配置
async function registerShortcut(value) {
  const action = typeof value === 'string' ? 'capture' : value?.action;
  const shortcut = typeof value === 'string' ? value : value?.shortcut;
  if (!['capture','toggle-playback','repeat-sentence'].includes(action) || typeof shortcut !== 'string' || shortcut.length > 100) throw new Error('快捷键格式无效');
  if(!/(?:Control|Alt|Super|CommandOrControl)\+/.test(shortcut))throw new Error('请使用含Ctrl或Alt的组合键，避免影响正常输入');
  const previous = settings.desktopShortcuts?.[action] || (action === 'capture' ? settings.shortcut : undefined);
  if (shortcut === previous && globalShortcut.isRegistered(shortcut)) return { shortcut };
  if (!globalShortcut.register(shortcut, () => {
    if(action==='capture') void capture().catch((error) => {showPanel();notify({error:error.message});});
    else if(activeLearningWindow && !activeLearningWindow.isDestroyed()) activeLearningWindow.webContents.send('flowword:event',{message:{type:'FLOWWORD_COMMAND',command:action}});
    else {showPanel();notify({error:'请先在软件内打开学习视频'});}
  })) throw new Error('快捷键已被占用，请换一个组合');
  if (previous) globalShortcut.unregister(previous);
  settings.desktopShortcuts = {...settings.desktopShortcuts,[action]:shortcut}; if(action==='capture')settings.shortcut=shortcut;
  await persist(); return { shortcut };
}
// notify 向自有界面广播event，外部学习网页只接收白名单配置变更与公开消息，不泄露桌面内部状态
function notify(event) {
  for (const win of windows) if (!win.isDestroyed()) win.webContents.send('flowword:event', event);
  const pageEvent = {};
  if (event.message) pageEvent.message = event.message;
  if (event.storage) { const filtered = pickContentStorage(event.storage); if (Object.keys(filtered).length) pageEvent.storage = filtered; }
  if (Object.keys(pageEvent).length) for (const win of pages) if (!win.isDestroyed()) win.webContents.send('flowword:event', pageEvent);
}
// capture 冻结鼠标所在屏幕并打开框选层，无参数，图片只在本机处理
async function capture() {
  if (settings['flowword.image.settings.v1']?.enabled === false) throw new Error('请先启用图片框选翻译');
  if (captureBusy || overlay && !overlay.isDestroyed()) return;
  captureBusy = true;
  const hidden = [...windows].filter((win)=>!win.isDestroyed()&&win.isVisible()); hidden.forEach((win)=>win.hide());
  // restore 恢复本次临时隐藏的自有窗口，无参数，软件退出时不重新创建界面
  const restore = () => {if(!quitting)hidden.forEach((win)=>{if(!win.isDestroyed())win.showInactive();});};
  try {
  await new Promise((resolve)=>setTimeout(resolve,80));
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) } });
  const displays = screen.getAllDisplays();
  const displayIndex = displays.findIndex((item) => item.id === display.id);
  const source = sources.find((item) => item.display_id === String(display.id))
    || (displayIndex >= 0 && sources[displayIndex] && !sources[displayIndex].thumbnail.isEmpty() ? sources[displayIndex] : undefined)
    || (sources.length === 1 ? sources[0] : undefined);
  if (!source || source.thumbnail.isEmpty()) throw new Error('没有取得当前屏幕，请检查系统截图权限');
  currentScreenshot = source.thumbnail.toDataURL();
  overlay = createWindow('capture', { ...display.bounds, frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false });
  overlay.webContents.once('did-finish-load', () => overlay?.webContents.send('flowword:event', { screenshot: currentScreenshot }));
  overlay.on('closed', () => { overlay = undefined; currentScreenshot = ''; restore(); });
  } catch(error) {restore();throw error;} finally {captureBusy=false;}
}
ipcMain.handle('flowword', async (event, command, value) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!windows.has(win) || event.senderFrame !== event.sender.mainFrame) throw new Error('只允许桌面自有界面访问');
  try {
    trustedDocument??=fs.realpath(path.join(root,'dist/index.html')).then((file)=>file.toLowerCase());
    const actual=await fs.realpath(require('node:url').fileURLToPath(event.senderFrame.url));
    if(actual.toLowerCase()!==await trustedDocument)throw new Error('来源不匹配');
  } catch {throw new Error('只允许桌面自有界面访问');}
  if (command === 'open') {
    const targetMode = typeof value === 'string' ? value : value?.mode;
    const review = typeof value === 'object' && value?.review === true;
    if (!['home', 'wordbook', 'settings', 'pdf'].includes(targetMode)) throw new Error('未知界面');
    return targetMode === 'home' ? showPanel() : openSingleton(targetMode, review ? { review: '1' } : {});
  }
  if (command === 'close') { win.close(); return; }
  if (command === 'appearance') return appearance();
  if (command === 'titlebar') { if (!/^#[0-9a-f]{6}$/i.test(String(value))) throw new Error('标题栏颜色无效'); try { win.setTitleBarOverlay({ color: '#00000000', symbolColor: value, height: 48 }); } catch {} return; }
  if (command === 'browse') return browse(value);
  if (command === 'cli:start') {
    if (!cliBridge) {
      const { createBridge, BRIDGE_PORT } = await import(require('node:url').pathToFileURL(path.join(root, '../scripts/codex-bridge.mjs')).href);
      const candidate = await createBridge({ projectRoot: data }); await candidate.verify();
      await new Promise((resolve, reject) => { candidate.server.once('error', reject); candidate.server.listen(BRIDGE_PORT,'127.0.0.1',resolve); }); cliBridge = candidate;
    }
    settings.authorizedOrigins = [...new Set([...(settings.authorizedOrigins || []),'http://127.0.0.1:17863'])]; await persist();
    return { endpoint: cliBridge.local.endpoint, token: cliBridge.local.token };
  }
  if (command === 'sites') return [...pages].filter((page) => !page.isDestroyed()).map((page) => {
    const rawUrl = page.webContents.getURL();
    let origin = '';
    try { origin = new URL(rawUrl).origin; } catch {}
    return { id: page.id, origin, url: rawUrl, title: page.getTitle() };
  }).filter((item) => item.origin);
  if (command === 'sites:focus') {
    const target = [...pages].find((page) => !page.isDestroyed() && page.id === value);
    if (!target) return { ok: false };
    if (target.isMinimized()) target.restore();
    target.show(); target.focus(); return { ok: true };
  }
  if (command === 'service:result') { if (win !== service) throw new Error('不是业务服务窗口'); const pending = pendingRpc.get(value.id); if (pending) { clearTimeout(pending.timer); pendingRpc.delete(value.id); pending.resolve(value.result); } return; }
  if (command === 'publish') {
    if (!['FLOWWORD_BOOK_CHANGED', 'FLOWWORD_KNOWLEDGE_CHANGED', 'FLOWWORD_PROVIDER_CHANGED'].includes(value?.type)) throw new Error('无效的数据事件');
    const message = value.type === 'FLOWWORD_PROVIDER_CHANGED'
      ? { type: value.type, ...(typeof value.mode === 'string' ? { mode: value.mode } : {}), ...(typeof value.model === 'string' ? { model: value.model } : {}), prefetch: value.prefetch === true, prefetchExpressions: value.prefetchExpressions === true, configured: value.configured === true }
      : { type: value.type };
    notify({ message }); return { ok: true };
  }
  if (command === 'storage:get') return settings;
  if (command === 'storage:set') { if (!value || typeof value !== 'object' || JSON.stringify(value).length > 100000) throw new Error('配置无效'); settings = { ...settings, ...value }; await persist(); notify({ storage: value }); return; }
  if (command === 'storage:remove') {
    const keys = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null;
    if (!keys || keys.length > 20 || keys.some((key) => typeof key !== 'string' || !/^flowword\.[a-zA-Z0-9._-]+$/.test(key))) throw new Error('删除的配置键无效');
    const removed = {};
    for (const key of keys) { if (key in settings) { delete settings[key]; removed[key] = undefined; } }
    if (Object.keys(removed).length) { await persist(); notify({ storage: removed }); }
    return;
  }
  if (command === 'shortcut') return registerShortcut(value);
  if (command === 'capture') return capture();
  if (command === 'capture:last') return lastRecognition;
  if (command === 'capture:consume') { if (win !== panel) throw new Error('仅主面板可领取识别结果'); const result = {text:lastRecognition,fresh:recognitionPending}; recognitionPending=false; return result; }
  if (command === 'capture:image') { if (win !== overlay) throw new Error('只允许框选窗口读取当前截图'); return currentScreenshot; }
  if (command === 'network:authorize') {
    if (!Array.isArray(value) || value.length > 5) throw new Error('授权地址无效');
    const origins = value.map((origin) => { const url = new URL(origin.replace(/\/\*$/, '')); if (url.protocol !== 'https:' && url.origin !== 'http://127.0.0.1:17863') throw new Error('仅支持HTTPS或本机CLI桥接'); return url.origin; });
    settings.authorizedOrigins = [...new Set([...(settings.authorizedOrigins || []), ...origins])]; await persist(); return true;
  }
  if (command === 'network:fetch') {
    const url = new URL(value.url);
    if (!settings.authorizedOrigins?.includes(url.origin) || url.username || url.password || !['GET', 'POST'].includes(value.method || 'GET') || String(value.body || '').length > 100000) throw new Error('此接口尚未授权');
    const controller = new AbortController(); const key = event.sender.id + ':' + value.id; networkRequests.set(key, controller);
    try {
      const headers = new Headers(value.headers); if (url.origin === 'http://127.0.0.1:17863') headers.set('Origin', 'flowword://desktop');
      const response = await require('electron').net.fetch(url.href, { method: value.method || 'GET', headers, body: value.body, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(100000)]) });
      const reader = response.body?.getReader(); const parts = []; let size = 0;
      if (reader) while (true) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength; if (size > 2000000) { await reader.cancel(); throw new Error('接口返回内容超过上限'); } parts.push(Buffer.from(part.value)); }
      return { status: response.status, body: Buffer.concat(parts).toString('utf8'), headers: Object.fromEntries(response.headers) };
    } finally { networkRequests.delete(key); }
  }
  if (command === 'network:cancel') { networkRequests.get(event.sender.id + ':' + value)?.abort(); return; }
  if (command === 'dictionary') {
    const word = String(value).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase(); if (!/^[a-z][a-z '\-]{0,79}$/.test(word)) return;
    const prefix = word.slice(0, 2).replace(/[^a-z]/g, '_');
    try {
      let shard = dictionaryCache.get(prefix);
      if (shard) { dictionaryCache.delete(prefix); dictionaryCache.set(prefix, shard); }
      else {
        shard = JSON.parse(await fs.readFile(path.join(root, 'dist/dictionary', prefix + '.json'), 'utf8'));
        if (dictionaryCache.size >= 8) dictionaryCache.delete(dictionaryCache.keys().next().value);
        dictionaryCache.set(prefix, shard);
      }
      return shard[word];
    } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  }
  if (command === 'ocr') {
    if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,') || value.length > 30000000) throw new Error('截图数据无效');
    if (ocrBusy) throw new Error('本地OCR正在处理上一张图片');
    const { createWorker } = require('tesseract.js');
    ocrBusy = true; clearTimeout(ocrIdleTimer);
    let cancelled = false;
    // closed 标记所属窗口已离开，无参数，避免取消后仍弹出识别结果并立即终止计算
    const closed = () => { cancelled = true; void disposeOcrWorker(); }; win.once('closed', closed);
    try {
      if (!ocrWorker) ocrWorker = await createWorker('eng', 1, { langPath: path.join(root, 'dist/ocr'), cachePath: data, gzip: true });
      if (cancelled || !ocrWorker) throw new Error('识别已取消');
      const result = await ocrWorker.recognize(Buffer.from(value.split(',')[1], 'base64'));
      if (cancelled) throw new Error('识别已取消');
      lastRecognition = result.data.text; recognitionPending = true; showPanel(); notify({ recognizedText: lastRecognition }); return lastRecognition;
    } catch (error) {
      await disposeOcrWorker();
      throw error;
    } finally {
      win.removeListener('closed', closed);
      ocrBusy = false;
      if (ocrWorker && !quitting) scheduleOcrIdle();
    }
  }
  throw new Error('不支持的桌面命令');
});
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showPanel);
  app.whenReady().then(async () => {
    await fs.mkdir(data, { recursive: true });
    try { const input=JSON.parse(await fs.readFile(path.join(data,'settings.json'),'utf8'));if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('配置格式无效');settings=input; } catch (error) { if (error.code !== 'ENOENT') await fs.copyFile(path.join(data, 'settings.json'), path.join(data, 'settings.damaged.json')); }
    // 系统明暗或强调色变化时同步窗口按钮与界面，不改动用户主题设置
    const syncAppearance = () => { const value = appearance(); for (const [mode, win] of [['home', panel], ...singletons]) if ((mode === 'home' || mode === 'settings') && win && !win.isDestroyed()) try { win.setTitleBarOverlay({ color: '#00000000', symbolColor: value.dark ? '#ffffff' : '#1b1b1b', height: 48 }); } catch {} notify({ appearance: value }); };
    nativeTheme.on('updated', syncAppearance); systemPreferences.on?.('accent-color-changed', syncAppearance);
    const work = screen.getPrimaryDisplay().workArea;
    const position = settings.desktopBallPosition;
    const saved = position && Number.isFinite(position.x) && Number.isFinite(position.y) ? {x:Math.round(position.x),y:Math.round(position.y)} : undefined;
    const savedDisplay = saved ? screen.getDisplayNearestPoint(saved).workArea : work;
    ball = createWindow('ball', { width: 68, height: 68, x: saved ? Math.max(savedDisplay.x,Math.min(savedDisplay.x+savedDisplay.width-68,saved.x)) : work.x + work.width - 92, y: saved ? Math.max(savedDisplay.y,Math.min(savedDisplay.y+savedDisplay.height-68,saved.y)) : work.y + Math.round(work.height * 0.6), frame: false, transparent: true, backgroundColor: '#00000000', alwaysOnTop: true, skipTaskbar: true, resizable: false });
    let moveTimer; ball.on('moved', () => {clearTimeout(moveTimer);moveTimer=setTimeout(() => {const [x,y]=ball.getPosition();settings.desktopBallPosition={x,y};void persist().catch(()=>{});},250);});
    const icon = nativeImage.createFromPath(path.join(root, 'dist/icons/128.png'));
    tray = new Tray(icon); tray.setToolTip('FlowWord'); tray.setContextMenu(Menu.buildFromTemplate([{ label: '打开 FlowWord', click: showPanel }, { label: '截图翻译', click: () => void capture().catch((error)=>{showPanel();notify({error:error.message});}) }, { label: '退出', click: () => app.quit() }])); tray.on('click', showPanel);
    for(const [action,fallback] of [['capture','Control+Alt+F9'],['toggle-playback','Control+Alt+F8'],['repeat-sentence','Control+Alt+F7']]) {
      try { await registerShortcut({action,shortcut:settings.desktopShortcuts?.[action] || (action==='capture' ? settings.shortcut : undefined) || fallback}); } catch (error) { settings.shortcutError=error.message; }
    }
    settings['flowword.enabled.v1'] ??= true;
    service = createWindow('service', { show: false }); await service.webContents.executeJavaScript('new Promise(resolve => { if (document.readyState === "complete") resolve(); else addEventListener("load", resolve, {once:true}); })');
    showPanel();
  });
  app.on('window-all-closed', () => {});
  app.on('before-quit',()=>{quitting=true;});
  app.on('will-quit', () => { globalShortcut.unregisterAll(); void disposeOcrWorker(); cliBridge?.abort(); cliBridge?.server.close(); });
}
