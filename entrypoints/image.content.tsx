import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { ImageLearningApp, type ImageCaptureRequest } from '../src/ui/ImageLearningApp';
import { readImageSettings } from '../src/storage/image-settings';
import { readSettings } from '../src/storage/settings';
import { readScope, scopeAllows } from '../src/storage/site-scope';
import floatingStyles from '../src/ui/floating.css?inline';
import selectionStyles from '../src/ui/selection.css?inline';
import imageStyles from '../src/ui/image-learning.css?inline';

export default defineContentScript({
  registration: 'runtime', runAt: 'document_idle', cssInjectionMode: 'manual',
  // main 安装只在用户快捷键临时注入的图片框选UI，ctx用于扩展失效时清理，不在iframe中安装
  // 监听先于异步设置读取注册，避免注入后立即激活消息丢失，截图令牌不写入DOM
  main(ctx) {
    if (window.top !== window) return;
    const owner = window as typeof window & { __flowwordImageInstalled?: boolean };
    if (owner.__flowwordImageInstalled) return; owner.__flowwordImageInstalled = true;
    const host = document.createElement('flowword-image-ui'); const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style'); style.textContent = floatingStyles + selectionStyles + imageStyles; shadow.append(style);
    const mount = document.createElement('div'); shadow.append(mount); const root = createRoot(mount); let current: ImageCaptureRequest | undefined; let revision = 0;
    // close 移除本次图片气泡，无参数，不保留OCR原图，不触及视频或原网页选区
    const close = () => { revision++; current = undefined; root.render(null); host.remove(); };
    // activate 处理后台有期限的request，校验当前页面后读取普通偏好，不读取翻译密钥
    const activate = async (request: ImageCaptureRequest) => {
      const localRevision = ++revision;
      if (!/^[a-f0-9-]{36}$/i.test(request.requestId) || request.url !== location.href || request.expires < Date.now()) return { ok: false, error: '图片框选已过期，请重新按快捷键' };
      if (document.fullscreenElement?.tagName === 'VIDEO') return { ok: false, error: '请退出原生视频全屏后框选图片文字' };
      const [settings, image, scope] = await Promise.all([readSettings(), readImageSettings(), readScope()]);
      if (ctx.isInvalid || localRevision !== revision || !settings.enabled || !image.enabled || !scopeAllows(scope, location.href)) return { ok: false, error: '当前网站或图片翻译已关闭' };
      current = request; (document.fullscreenElement ?? document.documentElement).append(host);
      root.render(<ImageLearningApp key={request.requestId} request={request} autoTranslate={image.autoTranslate} online={settings.onlineTranslation} theme={settings.selection?.theme ?? settings.appearance.panelTheme} fontSize={settings.selection?.fontSize ?? settings.appearance.fontSize} onClose={close} />);
      return { ok: true };
    };
    // message 只处理后台激活和关闭通知，未知消息同步返回undefined，不抢占其他翻译路由
    const message = (value: { type?: string } & Partial<ImageCaptureRequest>, sender: { id?: string; tab?: unknown }) => {
      if (sender.id !== browser.runtime.id || sender.tab) return;
      if (value.type === 'FLOWWORD_IMAGE_BEGIN') return activate(value as ImageCaptureRequest);
      if (value.type === 'FLOWWORD_IMAGE_CLOSE' && current?.requestId === value.requestId) close();
    };
    browser.runtime.onMessage.addListener(message);
    // settingsChanged 尊重图片和网站开关，变更时关闭当前框选并取消后台任务，不重放旧截图
    const settingsChanged = () => { if (!current) return; const requestId = current.requestId; void Promise.all([readSettings(), readImageSettings(), readScope()]).then(([settings, image, scope]) => { if (current?.requestId === requestId && (!settings.enabled || !image.enabled || !scopeAllows(scope, location.href))) { void browser.runtime.sendMessage({ type: 'FLOWWORD_IMAGE_CANCEL', requestId }).catch(() => {}); close(); } }).catch(() => {}); };
    browser.storage.onChanged.addListener(settingsChanged);
    ctx.onInvalidated(() => { close(); root.unmount(); browser.runtime.onMessage.removeListener(message); browser.storage.onChanged.removeListener(settingsChanged); delete owner.__flowwordImageInstalled; });
  },
});
