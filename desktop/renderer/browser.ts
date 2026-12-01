const bridge = (window as any).flowwordDesktop;
const listeners = new Set<Function>();
const changes = new Set<Function>();
const sessionStore = new Map<string, unknown>();
const root = new URL('./', window.location.href).href;
const nativeFetch = globalThis.fetch.bind(globalThis);
const networkStreams = new Map<string, { chunk(text: string): void; end(error?: string): void }>();
// desktopFetch 仅将已授权网络请求转交主进程，本地资源仍走浏览器正常读取
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!/^https?:/.test(url) || (!init?.method || init.method === 'GET') && url.startsWith(root + 'dictionary/')) return nativeFetch(input, init);
  if (init?.signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
  const id = crypto.randomUUID();
  const stopHost = () => { void bridge.invoke('network:cancel', id).catch(() => {}); };
  let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
  const cleanup = () => { networkStreams.delete(id); init?.signal?.removeEventListener('abort', cancel); };
  const cancel = () => { sink?.error(new DOMException('请求已取消', 'AbortError')); cleanup(); stopHost(); };
  let stream: ReadableStream<Uint8Array> | undefined;
  let wantsStream = false;
  if (typeof init?.body === 'string' && init.body.includes('"stream"')) {
    try { wantsStream = JSON.parse(init.body)?.stream === true; } catch { /* 非 JSON 请求保持普通响应 */ }
  }
  if (wantsStream) {
    const encoder = new TextEncoder();
    stream = new ReadableStream<Uint8Array>({ start: controller => {
      sink = controller;
      networkStreams.set(id, {
        chunk: text => controller.enqueue(encoder.encode(text)),
        end: error => { cleanup(); if (error) controller.error(new Error(error)); else controller.close(); },
      });
    }, cancel: () => { cleanup(); stopHost(); } });
  }
  init?.signal?.addEventListener('abort', cancel, { once: true });
  let streaming = false;
  try {
    const result = await bridge.invoke('network:fetch', { id, url, method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)), body: init?.body, stream: !!stream });
    if (init?.signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
    const response = new Response(result.stream ? stream : [204, 205, 304].includes(result.status) ? null : result.body, { status: result.status, headers: result.headers });
    streaming = result.stream === true;
    return response;
  } finally { if (!streaming) cleanup(); }
};
// dispatch 复用本地词本服务，message为已有业务消息，未知请求明确失败
export async function dispatch(message: any, owner?: any): Promise<any> {
  if (typeof message?.type === 'string' && (message.type.startsWith('DESKTOP_') || message.type === 'FLOWWORD_ASSEMBLE' || message.type === 'FLOWWORD_OCR_LAYOUT')) { const { handleNativeMessage } = await import('./native-engine'); const native = await handleNativeMessage(message, () => dispatch({ type: 'FLOWWORD_PROVIDER_CHANGED' })); if (native) return native; }   // 原生界面专用：模型配置、备用 OCR、整体迁移、本地字幕整句组装与版面切块
  if (['FLOWWORD_BOOK_CHANGED', 'FLOWWORD_KNOWLEDGE_CHANGED'].includes(message.type)) return bridge.invoke('publish', { type: message.type });
  if (message.type === 'FLOWWORD_DICTIONARY') {
    const { learningLanguage } = await import('../../src/services/learning-background');
    const pair = typeof message.text === 'string' ? await learningLanguage(message.text.slice(0, 150), true).catch(() => null) : null;
    return { ok: true, language: pair?.source, entry: pair?.source === 'en' ? await bridge.invoke('dictionary', message.text) : undefined };
  }
  if (message.type === 'FLOWWORD_REVIEW_SUMMARY') {
    const { reviewDueCount } = await import('../../src/storage/wordbook');
    const summary = await reviewDueCount(100);
    return { ok: true, count: summary.count, capped: summary.capped };
  }
  if (message.type === 'FLOWWORD_BOOK_OPEN') { await bridge.invoke('open', 'wordbook'); return {ok:true}; }
  if (message.type === 'FLOWWORD_PDF_OPEN') { await bridge.invoke('open', 'pdf'); return {ok:true}; }
  if (message.type === 'FLOWWORD_COMMANDS_PUBLIC') return {ok:true,commands:await browser.commands.getAll()};
  if (message.type === 'FLOWWORD_SHORTCUTS_OPEN') {await bridge.invoke('open','settings');return {ok:true};}
  if (message.type === 'FLOWWORD_PROVIDER_PUBLIC') {
    const { effectiveProvider } = await import('../../src/services/learning-background');
    const config = await effectiveProvider();
    return { ok: true, mode: config.mode, model: config.model, prefetch: config.prefetch, prefetchExpressions: config.prefetchExpressions === true, configured: !['cloud', 'codex-cli'].includes(config.mode) || !!config.apiKey };
  }
  if (message.type === 'FLOWWORD_PROVIDER_CHANGED') {
    const [{ cancelAllLearningRequests, effectiveProvider }, { cancelLookupRequests }, { cancelAnalyses }, { cancelExplains }] = await Promise.all([
      import('../../src/services/learning-background'),
      import('../../src/services/lookup-messages'),
      import('../../src/services/sentence-analysis'),
      import('../../src/services/explain-messages'),
    ]);
    cancelAllLearningRequests(); cancelLookupRequests(); cancelAnalyses(); cancelExplains();
    const config = await effectiveProvider();
    await bridge.invoke('publish', { type: 'FLOWWORD_PROVIDER_CHANGED', mode: config.mode, model: config.model, prefetch: config.prefetch, prefetchExpressions: config.prefetchExpressions === true, configured: !['cloud', 'codex-cli'].includes(config.mode) || !!config.apiKey });
    return { ok: true };
  }
  if (message.type.startsWith('FLOWWORD_METRICS_')) {
    const metrics = await import('../../src/services/request-metrics');
    if (message.type === 'FLOWWORD_METRICS_READ') return { ok: true, rows: await metrics.readRequestMetrics() };
    if (message.type === 'FLOWWORD_METRICS_RECORD') await metrics.recordRequestMetric(message.record);
    if (message.type === 'FLOWWORD_METRICS_CLEAR') await metrics.clearRequestMetrics(); return { ok: true };
  }
  const sender = owner || { id: 'flowword-desktop', url: root };
  const { handleWordbookMessage } = await import('../../src/services/wordbook-messages');
  const book = await handleWordbookMessage(message, sender); if (book) return book;
  const { handleLookupLocalMessage } = await import('../../src/services/lookup-local-messages');
  const local = await handleLookupLocalMessage(message, sender); if (local) return local;
  const { handleLookupMessage } = await import('../../src/services/lookup-messages'); const lookup = await handleLookupMessage(message, sender); if (lookup) return lookup;
  if (message.type === 'FLOWWORD_EXPLAIN' || message.type === 'FLOWWORD_EXPLAIN_CANCEL') {
    const { handleExplainMessage } = await import('../../src/services/explain-messages');
    return handleExplainMessage(message, sender, (requestId, text) => bridge.invoke('explain:delta', { requestId, text }));
  }
  const { handleTranslationMessage } = await import('../../src/services/translation-messages'); const translation = await handleTranslationMessage(message, sender); if (translation) return translation;
  const { handleKnowledgeMessage } = await import('../../src/services/knowledge-messages'); const knowledge = await handleKnowledgeMessage(message, sender); if (knowledge) return knowledge;
  const { handleLearningHistoryMessage } = await import('../../src/services/learning-history-messages'); const history = await handleLearningHistoryMessage(message, sender); if (history) return history;
  const { handleAnalysisMessage } = await import('../../src/services/sentence-analysis'); const analysis = await handleAnalysisMessage(message, sender); if (analysis) return analysis;
  if (message.type === 'FLOWWORD_REPLAY_SOURCE' || message.type === 'FLOWWORD_CONTINUE_SOURCE') { const { normalizeReplaySource, normalizeWebSource } = await import('../../src/core/source-replay'); const source = message.source?.source?.kind === 'web' ? normalizeWebSource(message.source) : normalizeReplaySource(message.source); return bridge.invoke('browse', {...source,continue:message.type === 'FLOWWORD_CONTINUE_SOURCE'}); }
  return { ok: false, error: '该桌面接口尚未迁移：' + message.type };
}
bridge.subscribe((event: any) => {
  if (event.netChunk) networkStreams.get(event.netChunk.id)?.chunk(event.netChunk.text);
  if (event.netEnd) networkStreams.get(event.netEnd.id)?.end(event.netEnd.error);
  if (event.message) listeners.forEach((listener) => listener(event.message));
  if (event.storage) changes.forEach((listener) => listener(Object.fromEntries(Object.entries(event.storage).map(([key, newValue]) => [key, newValue === undefined ? {} : { newValue }])), 'local'));
});
if (new URLSearchParams(location.search).get('mode') === 'service') bridge.subscribe((event: any) => { if (event.rpc) void dispatch(event.rpc.message, event.rpc.sender).then((result) => bridge.invoke('service:result', {id:event.rpc.id,result})).catch((error: Error) => bridge.invoke('service:result', {id:event.rpc.id,result:{ok:false,error:error.message}})); });
// sessionGet 读取进程内临时会话存储，供预译预算等会话状态使用，不落盘
async function sessionGet(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
  if (keys == null) return Object.fromEntries(sessionStore);
  if (typeof keys === 'string') return sessionStore.has(keys) ? { [keys]: sessionStore.get(keys) } : {};
  if (Array.isArray(keys)) return Object.fromEntries(keys.filter((key) => sessionStore.has(key)).map((key) => [key, sessionStore.get(key)]));
  return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, sessionStore.has(key) ? sessionStore.get(key) : fallback]));
}
export const browser: any = {
  runtime: { id: 'flowword-desktop', getURL: (part: string) => new URL(part.replace(/^\//, ''), root).href, sendMessage: dispatch, onMessage: { addListener: (fn: Function) => listeners.add(fn), removeListener: (fn: Function) => listeners.delete(fn) } },
  storage: {
    local: { get: async () => bridge.invoke('storage:get'), set: (value: unknown) => bridge.invoke('storage:set', value), remove: (keys: string | string[]) => bridge.invoke('storage:remove', keys) },
    session: { get: sessionGet, set: async (items: Record<string, unknown>) => { for (const [key, value] of Object.entries(items || {})) sessionStore.set(key, value); }, remove: async (keys: string | string[]) => { for (const key of typeof keys === 'string' ? [keys] : keys) sessionStore.delete(key); } },
    onChanged: { addListener: (fn: Function) => changes.add(fn), removeListener: (fn: Function) => changes.delete(fn) },
  },
  permissions: { contains: async (value: any) => { const config = await bridge.invoke('storage:get'); return value.origins?.every((origin: string) => config.authorizedOrigins?.includes(origin.replace(/\/\*$/, ''))) || false; }, request: async (value: any) => bridge.invoke('network:authorize', value.origins) },
  commands: { getAll: async () => { const config = await bridge.invoke('storage:get'); return Object.entries(config.desktopShortcuts || {capture:config.shortcut}).map(([name,shortcut])=>({name:name==='capture'?'flowword-image':name,description:name,shortcut})); } },
  tabs: { query: async () => [], sendMessage: async () => ({ ok: false }), create: async ({url}: {url:string}) => url === 'chrome://extensions/shortcuts' ? bridge.invoke('open','settings') : bridge.invoke('browse',url) },
};
