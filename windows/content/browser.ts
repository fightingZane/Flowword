// browser 是原生版内置学习浏览器（WebView2）里的扩展接口替身，供原有视频与划词组件使用
// 每条请求带本次运行随机生成的令牌，令牌只在本闭包里，网页脚本无法伪造请求；主程序再按白名单转给学习引擎
const TOKEN = '__FLOWWORD_CONTENT_TOKEN__';
const webview = (window as any).chrome?.webview;
const post: (value: unknown) => void = webview ? webview.postMessage.bind(webview) : () => {};
const pending = new Map<number, (value: any) => void>();
const messages = new Set<Function>(); const changes = new Set<Function>();
let sequence = 0;

// rpc 把 message 交给主程序并等待结果，主程序不在线时返回失败而不是卡住
const rpc = (message: any): Promise<any> => new Promise((resolve) => {
  if (!webview) { resolve({ ok: false, error: '学习浏览器未连接' }); return; }
  const id = ++sequence; pending.set(id, resolve); post({ channel: 'flowword-content', token: TOKEN, id, message });
});

webview?.addEventListener('message', (event: MessageEvent) => {
  const data = event.data;
  if (!data || data.channel !== 'flowword-content') return;
  if (data.kind === 'result') { pending.get(data.id)?.(data.result); pending.delete(data.id); return; }
  if (data.kind !== 'event') return;
  const value = data.value ?? {};
  if (value.storage) changes.forEach((fn) => fn(Object.fromEntries(Object.entries(value.storage).map(([key, newValue]) => [key, { newValue }])), 'local'));
  if (value.message) messages.forEach((fn) => Promise.resolve(fn(value.message, { id: 'flowword-desktop' }, () => {})).then((result) => { if (result?.ok === false) void rpc({ type: 'DESKTOP_NOTICE', error: result.error }); }).catch(() => {}));
});

const nativeFetch = globalThis.fetch.bind(globalThis);
// 组件读取随包样式时走主程序，不访问网络
globalThis.fetch = (async (url: any, options: any) => String(url).startsWith('flowword-internal:') ? new Response(await rpc({ type: 'DESKTOP_ASSET', path: String(url).replace('flowword-internal://assets/', '') })) : nativeFetch(url, options)) as typeof fetch;

export const browser: any = {
  runtime: { id: 'flowword-desktop', getURL: (part: string) => 'flowword-internal://assets/' + part.replace(/^\//, ''), getManifest: () => ({ version: '0.11.0' }), sendMessage: rpc, onMessage: { addListener: (fn: Function) => messages.add(fn), removeListener: (fn: Function) => messages.delete(fn) } },
  storage: { local: { get: () => rpc({ type: 'DESKTOP_STORAGE_GET' }), set: (value: any) => rpc({ type: 'DESKTOP_STORAGE_SET', value }) }, onChanged: { addListener: (fn: Function) => changes.add(fn), removeListener: (fn: Function) => changes.delete(fn) } },
  permissions: { contains: async () => true },
};
