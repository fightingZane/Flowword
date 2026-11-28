// trusted-bridge 只在原生版自有页面（https://app.flowword）提供 window.flowwordDesktop，
// 让复用的学习引擎、PDF 阅读器以 Electron 版相同的 invoke / subscribe 接口与原生主程序通信；外部网页拿不到
(function () {
  if (location.origin !== 'https://app.flowword' || !window.chrome || !window.chrome.webview) return;
  const webview = window.chrome.webview; const post = webview.postMessage.bind(webview);
  const pending = new Map(); const listeners = new Set(); let sequence = 0;
  webview.addEventListener('message', (event) => {
    const data = event.data; if (!data || data.channel !== 'flowword-trusted') return;
    if (data.kind === 'result') { const done = pending.get(data.id); pending.delete(data.id); if (done) data.ok ? done.resolve(data.value) : done.reject(new Error(data.error || '操作失败')); return; }
    if (data.kind === 'event') listeners.forEach((listener) => { try { listener(data.value); } catch (error) { console.error(error); } });
  });
  Object.defineProperty(window, 'flowwordDesktop', { configurable: false, enumerable: false, value: Object.freeze({
    invoke: (command, value) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); post({ channel: 'flowword-trusted', id, command, value }); }),
    subscribe: (callback) => { listeners.add(callback); return () => listeners.delete(callback); },
  }) });
})();
