import content from '../../entrypoints/flowword.content';
// start 启动原有视频和划词组件，无参数，导航离开时统一清理监听与请求
function start() {
  const callbacks: Function[] = []; const abort = new AbortController();
  const ctx: any = { isInvalid: false, onInvalidated: (fn: Function) => callbacks.push(fn), addEventListener: (target: EventTarget, name: string, fn: EventListener, options: any = {}) => target.addEventListener(name, fn, typeof options === 'boolean' ? { capture: options, signal: abort.signal } : { ...options, signal: abort.signal }), abort() { if (ctx.isInvalid) return; ctx.isInvalid = true; abort.abort(); callbacks.forEach((fn) => fn()); } };
  window.addEventListener('beforeunload', () => ctx.abort(), { once: true });
  void content.main(ctx).catch((error: Error) => console.error('FlowWord 页面学习初始化失败', error.message));
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
