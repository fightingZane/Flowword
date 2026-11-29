import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { handleLookupLocalMessage } from '../src/services/lookup-local-messages';
import { handleKnowledgeMessage } from '../src/services/knowledge-messages';
import { handleAnalysisMessage, cancelAnalyses } from '../src/services/sentence-analysis';
import { handleLearningHistoryMessage } from '../src/services/learning-history-messages';
import { clearRequestMetrics, readRequestMetrics, recordRequestMetric } from '../src/services/request-metrics';
import { handleLookupMessage, cancelLookupRequests } from '../src/services/lookup-messages';
import { handleSiteScope } from '../src/services/site-scope';
import { STORAGE } from '../src/storage/settings';
import { effectiveProvider, cancelAllLearningRequests } from '../src/services/learning-background';
import { handleWordbookMessage } from '../src/services/wordbook-messages';
import { handleTranslationMessage, cancelTranslationOwner } from '../src/services/translation-messages';
import { handleSettingsAccess, clearSettingsGrants, isSettingsFrameGranted } from '../src/services/settings-access';
import { handleSourceReplay, deliverPendingSourceReplay } from '../src/services/source-replay';
import { reviewDueCount } from '../src/storage/wordbook';
import { abortImageCapture, beginImageCapture, handleImageMessage } from '../src/services/image-messages';
import { offlineMeaning } from '../src/services/offline-dictionary';
import { layoutOcrLines, layoutOcrText } from '../src/core/ocr-layout';
import { confirmDesktopSite, getDesktopBridgeStatus, initDesktopBridge, notifyDesktopPanelState, setDesktopBridgeEnabled } from '../src/services/desktop-bridge';

export default defineBackground(() => {
  initDesktopBridge();
  browser.runtime.onMessage.addListener((message, sender) => {
    const internal = sender.id === browser.runtime.id && ((/^https?:\/\//.test(sender.url ?? '')) || sender.url?.startsWith(browser.runtime.getURL('/')));
    if (!internal || !message || typeof message !== 'object') return;
    if (message.type === 'FLOWWORD_OCR_RUN') return;   // 隐藏OCR页面独立响应，后台不能抢先回未知操作
    return (async () => {
      try {
        const extensionPage = sender.url?.startsWith(browser.runtime.getURL('/')) === true;
        const access = await handleSettingsAccess(message, sender);
        if (access !== undefined) return access;
        if (extensionPage && !await isSettingsFrameGranted(sender)) return { ok: false, error: '请从FloWord面板打开配置框' };
        if (message.type === 'FLOWWORD_SHORTCUTS_OPEN') { await browser.tabs.create({ url: 'chrome://extensions/shortcuts' }); return { ok: true }; }
        if (message.type === 'FLOWWORD_COMMANDS_PUBLIC') return { ok: true, commands: await browser.commands.getAll() };
        if (message.type === 'FLOWWORD_DICTIONARY') return { ok: true, entry: await offlineMeaning(message.text) };
        if (message.type === 'FLOWWORD_OCR_LAYOUT') {
          const layout = Array.isArray(message.lines) ? layoutOcrLines(message.lines) : layoutOcrText(String(message.text ?? ''));
          return { ok: true, ...layout };
        }
        if (extensionPage && message.type === 'FLOWWORD_IMAGE_START') return beginImageCapture();
        const image = await handleImageMessage(message, sender); if (image !== undefined) return image;
        if (extensionPage && message.type === 'FLOWWORD_REVIEW_SUMMARY') { const summary = await reviewDueCount(100); void updateBadge(); return { ok: true, count: summary.count, capped: summary.capped }; }
        if (extensionPage && message.type === 'FLOWWORD_PDF_OPEN') { await browser.tabs.create({ url: browser.runtime.getURL('/') + 'pdf.html' }); return { ok: true }; }
        if (extensionPage && message.type === 'FLOWWORD_METRICS_READ') return { ok: true, rows: await readRequestMetrics() };
        if (extensionPage && message.type === 'FLOWWORD_METRICS_CLEAR') { await clearRequestMetrics(); return { ok: true }; }
        if (extensionPage && message.type === 'FLOWWORD_METRICS_RECORD') { await recordRequestMetric(message.record); return { ok: true }; }
        if (extensionPage && message.type === 'FLOWWORD_DESKTOP_BRIDGE_STATUS') return { ok: true, ...(await getDesktopBridgeStatus()) };
        if (extensionPage && message.type === 'FLOWWORD_DESKTOP_BRIDGE_SET') return { ok: true, ...(await setDesktopBridgeEnabled(message.enabled === true)) };
        if (extensionPage && message.type === 'FLOWWORD_DESKTOP_SITE_CONFIRM') return await confirmDesktopSite(message.token);
        if (message.type === 'FLOWWORD_DESKTOP_PHASE') {
          notifyDesktopPanelState(String(message.phase || 'IDLE'), message.paused === true, sender.tab?.id, typeof message.title === 'string' ? message.title : sender.tab?.title, typeof message.url === 'string' ? message.url : sender.tab?.url);
          return { ok: true };
        }
        if (extensionPage) { const scope = await handleSiteScope(message); if (scope !== undefined) return scope; }
        const source = await handleSourceReplay(message, sender);
        if (source !== undefined) return source;
        const lookup = await handleLookupMessage(message, sender); if (lookup !== undefined) return lookup;
        const localLookup = await handleLookupLocalMessage(message, sender); if (localLookup !== undefined) return localLookup;
        const knowledge = await handleKnowledgeMessage(message, sender); if (knowledge !== undefined) return knowledge;
        const history = await handleLearningHistoryMessage(message, sender); if (history !== undefined) return history;
        const analysis = await handleAnalysisMessage(message, sender); if (analysis !== undefined) return analysis;
        const translated = await handleTranslationMessage(message, sender);
        if (translated !== undefined) return translated;
        const book = await handleWordbookMessage(message, sender);
        if (book !== undefined) { if (['FLOWWORD_BOOK_SAVE', 'FLOWWORD_BOOK_DELETE', 'FLOWWORD_BOOK_DELETE_MANY', 'FLOWWORD_BOOK_BATCH', 'FLOWWORD_BOOK_IMPORT', 'FLOWWORD_BOOK_UNDO', 'FLOWWORD_REVIEW_GRADE'].includes(message.type)) void updateBadge().catch(() => {}); return book; }

        if (message.type === 'FLOWWORD_PROVIDER_CHANGED' && extensionPage) {
          cancelAllLearningRequests(); cancelLookupRequests(); cancelAnalyses();
          const config = await effectiveProvider();
          const publicConfig = { mode: config.mode, model: config.model, prefetch: config.prefetch, prefetchExpressions: config.prefetchExpressions === true, configured: !['cloud', 'codex-cli'].includes(config.mode) || !!config.apiKey };
          for (const tab of await browser.tabs.query({})) if (tab.id !== undefined) void browser.tabs.sendMessage(tab.id, { type: 'FLOWWORD_PROVIDER_CHANGED', ...publicConfig }).catch(() => {});
          return { ok: true };
        }
        if (message.type === 'FLOWWORD_PROVIDER_PUBLIC') {
          const config = await effectiveProvider();
          return { ok: true, mode: config.mode, model: config.model, prefetch: config.prefetch, prefetchExpressions: config.prefetchExpressions === true, configured: !['cloud', 'codex-cli'].includes(config.mode) || !!config.apiKey };
        }
        if (message.type === 'FLOWWORD_SETTINGS_OPEN') { await browser.tabs.create({ url: browser.runtime.getURL('/settings.html') }); return { ok: true }; }
        if (message.type === 'FLOWWORD_ENABLE_SITE' && extensionPage) {
          const origin = new URL(message.origin).origin;
          if (!/^https?:/.test(origin) || !await browser.permissions.contains({ origins: [origin + '/*'] })) throw new Error('请先通过浏览器授权该网站');
          const id = `flowword-site-${encodeURIComponent(origin).replace(/%/g, '-')}`;
          if (origin === 'https://www.youtube.com') return { ok: true };
          const registered = await browser.scripting.getRegisteredContentScripts({ ids: [id] });
          if (!registered.length) await browser.scripting.registerContentScripts([{ id, matches: [origin + '/*'], js: ['content-scripts/flowword.js'], runAt: 'document_idle', persistAcrossSessions: true }]);
          return await handleSiteScope({ type: 'FLOWWORD_SCOPE_SITE', origin, enabled: true });
        }
        if (message.type === 'FLOWWORD_BOOK_OPEN') { await browser.tabs.create({ url: browser.runtime.getURL('/wordbook.html') }); return { ok: true }; }
        return { ok: false, error: '未知操作' };
      } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '操作失败，请重试' }; }
    })();
  });   // 只接收本扩展页面和自己的 YouTube 内容脚本，不允许任意网页调用服务
  browser.permissions.onRemoved.addListener((removed) => {
    void (async () => {
      if (!removed.origins?.length) return;
      cancelAllLearningRequests(); cancelLookupRequests(); cancelAnalyses(); void abortImageCapture();
      const registered = await browser.scripting.getRegisteredContentScripts();
      const checks = await Promise.all(registered.filter((script) => script.id.startsWith('flowword-site-')).map(async (script) => ({ script, allowed: await browser.permissions.contains({ origins: script.matches ?? [] }) })));
      const revoke = checks.filter((item) => !item.allowed).map((item) => item.script);
      if (!revoke.length) return;
      await browser.scripting.unregisterContentScripts({ ids: revoke.map((script) => script.id) });
      const revokedMatches = revoke.flatMap((script) => script.matches ?? []);
      for (const tab of await browser.tabs.query({})) if (tab.id !== undefined) void browser.tabs.sendMessage(tab.id, { type: 'FLOWWORD_SITE_REVOKED', origins: revokedMatches }).catch(() => {});
    })().catch(() => {});
  });   // 只撤销已注册网站脚本，接口授权不会被误当成视频站授权
  browser.tabs.onRemoved.addListener((tabId) => { cancelTranslationOwner(tabId); cancelLookupRequests(tabId); cancelAnalyses(tabId); void clearSettingsGrants(tabId); });
  browser.tabs.onUpdated.addListener((tabId, changed) => { if (changed.status === 'complete') void deliverPendingSourceReplay(tabId); });
  browser.commands.onCommand.addListener((command) => {
    void (async () => {
      if (command === 'flowword-image') { await beginImageCapture(); return; }
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (tab?.id === undefined) return;
      const action = command === 'flowword-toggle' ? 'toggle-playback' : command === 'flowword-repeat' ? 'repeat-sentence' : undefined;
      if (action) await browser.tabs.sendMessage(tab.id, { type: 'FLOWWORD_COMMAND', command: action });
    })().catch(() => {});
  });   // 扩展快捷键只作用于当前活动标签页，不拦截输入框普通按键
  async function updateBadge() {
    const summary = await reviewDueCount(100).catch(() => ({ count: 0, capped: false }));
    await browser.action.setBadgeText({ text: summary.capped ? '99+' : summary.count ? String(summary.count) : '' });
    await browser.action.setBadgeBackgroundColor({ color: '#355f47' });
    await browser.action.setTitle({ title: summary.count ? 'FloWord · 今日待复习 ' + (summary.capped ? '100+' : summary.count) : 'FloWord' });
  }
  const refresh = () => { void updateBadge().catch((error) => console.warn('FloWord 标识更新失败', error)); };
  // 学习助手总开关已移除：旧版留下的「关闭」在安装、更新或浏览器启动时清掉，按网站关闭只看「网站使用范围」
  const clearLegacySwitch = () => { void browser.storage.local.get(STORAGE.enabled).then((stored) => stored[STORAGE.enabled] === false ? browser.storage.local.remove(STORAGE.enabled) : undefined).catch(() => {}); };
  browser.runtime.onInstalled.addListener(() => { clearLegacySwitch(); refresh(); });
  browser.runtime.onStartup.addListener(() => { clearLegacySwitch(); refresh(); });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && STORAGE.enabled in changes) refresh();
    if (area === 'local' && changes[STORAGE.enabled]?.newValue === false) void abortImageCapture();
    if (area === 'local' && changes[STORAGE.onlineTranslation]?.newValue === false) cancelAnalyses();
  });   // 后台只更新图标，核心交互和设置不依赖内存中的全局变量
});
