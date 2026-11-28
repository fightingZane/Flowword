import { browser, type Browser } from 'wxt/browser';
import { IMAGE_LIMITS, imagePageUrl, imageRect, imageViewport, sameImageViewport, type ImageRect, type ImageViewport } from '../core/image-capture';
import { readImageSettings } from '../storage/image-settings';
import { readSettings } from '../storage/settings';
import { readScope, scopeAllows } from '../storage/site-scope';

interface CaptureSession { id: string; tabId: number; windowId: number; documentId: string; url: string; title: string; expires: number; processing: boolean; cancelled: boolean }
interface FrameState { url: string; viewport: ImageViewport; blocked: boolean }
let session: CaptureSession | undefined; let starting = false; let creating: Promise<void> | undefined;
const OFFSCREEN = 'ocr-offscreen.html';

// activeImageTab 取得当前窗口的激活标签，无参数，不枚举浏览历史或其他标签内容
async function activeImageTab() { return (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0]; }

// closeOcrDocument 关闭本模块的OCR页面，无参数，关闭会终止其worker并释放截图内存
// 创建尚未完成时先等待，避免旧清理在新任务启动后关闭新页面
async function closeOcrDocument(): Promise<void> {
  await creating?.catch(() => {});
  const contexts = await browser.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [new URL(OFFSCREEN, browser.runtime.getURL('/')).href] });
  if (contexts.length) await browser.offscreen.closeDocument().catch(() => {});
}

// openOcrDocument 启动随包OCR页面，无参数，整个扩展仅允许一个隐藏页面和一个识别任务
async function openOcrDocument(): Promise<void> {
  if (creating) return creating;
  creating = (async () => {
    const contexts = await browser.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [new URL(OFFSCREEN, browser.runtime.getURL('/')).href] });
    if (!contexts.length) await browser.offscreen.createDocument({ url: OFFSCREEN, reasons: ['WORKERS', 'BLOBS'], justification: '在本机裁剪用户主动框选的截图并通过随包OCR识别文字，不上传截图' });
  })();
  try { await creating; } finally { creating = undefined; }
}

// abortImageCapture 取消当前用户图片操作，无参数，通知原顶层气泡关闭，不再对旧页面截图
export async function abortImageCapture(): Promise<void> {
  const current = session; if (!current) return;
  current.cancelled = true;
  await browser.tabs.sendMessage(current.tabId, { type: 'FLOWWORD_IMAGE_CLOSE', requestId: current.id }, { frameId: 0 }).catch(() => {});
  if (current.processing) await closeOcrDocument();
  if (session === current) session = undefined;
}

// assertImageSession 核对current仍是本次有期限的用户操作，不接受旧页面或重复请求
function assertImageSession(current: CaptureSession): void {
  if (session !== current || current.cancelled || current.expires < Date.now()) throw new Error('图片框选已取消或过期，请重新按快捷键');
}

// checkImageEnabled 核对url仍被用户启用，无截图副作用，捕获前后和识别返回时复核
async function checkImageEnabled(url: string): Promise<void> {
  if (!(await readSettings()).enabled || !(await readImageSettings()).enabled || !scopeAllows(await readScope(), url)) throw new Error('当前网站或图片翻译已停用，请先在设置中开启');
}

// checkImageFrame 核对current标签和文档身份，rect用于检查iframe及敏感输入交叉区域
// 只读取顶层窗口几何与URL，不读取任何输入值，也不访问iframe内部页面
async function checkImageFrame(current: CaptureSession, rect: ImageRect): Promise<FrameState> {
  assertImageSession(current); const tab = await activeImageTab();
  if (tab?.id !== current.tabId || tab.windowId !== current.windowId || imagePageUrl(tab.url) !== current.url) throw new Error('当前标签或页面已切换，请重新框选');
  const result = (await browser.scripting.executeScript({ target: { tabId: current.tabId, frameIds: [0] }, args: [rect],
    // inspectFrame 在目标顶层页读取真实视口，area为已校验框选，不返回网页正文或输入内容
    func: function inspectFrame(area: ImageRect) {
      const blocked = [...document.querySelectorAll('iframe,frame,embed,object,input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]')].some((element) => {
        if (element.closest('flowword-image-ui')) return false;
        const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && area.left < box.right && area.left + area.width > box.left && area.top < box.bottom && area.top + area.height > box.top;
      });
      return { url: location.href, blocked, viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY, scale: visualViewport?.scale ?? 1 } };
    },
  }))[0];
  assertImageSession(current);
  const frame = result?.result;
  if (!frame || result.documentId !== current.documentId || imagePageUrl(frame.url) !== current.url) throw new Error('页面文档已切换，请重新框选');
  if (frame.blocked) throw new Error('框选包含内嵌框架或输入区域，请在原网页图片上重新框选');
  return { ...frame, viewport: imageViewport(frame.viewport) };
}

// beginImageCapture 仅由真实快捷键或扩展按钮处理器调用，无参数，主动锁定当前激活顶层标签
// activeTab临时注入独立框选脚本，不授予全站常驻权限，浏览器内部页和原生PDF不可截图
export async function beginImageCapture(): Promise<{ ok: boolean; error?: string; cancelled?: boolean }> {
  if (starting) return { ok: false, error: '图片框选正在启动，请稍后重试' };
  starting = true;
  try {
    if (session) { await abortImageCapture(); return { ok: true, cancelled: true }; }
    const tab = await activeImageTab(); const url = imagePageUrl(tab?.url);
    if (!tab?.id || !Number.isInteger(tab.windowId) || !url) throw new Error('图片翻译仅支持当前普通网页，无法截取浏览器内部页面');
    await checkImageEnabled(url);
    const injected = (await browser.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: ['/content-scripts/image.js'] }))[0];
    if (!injected?.documentId) throw new Error('当前页面无法启用图片框选，请在普通网页重试');
    const current: CaptureSession = { id: crypto.randomUUID(), tabId: tab.id, windowId: tab.windowId!, documentId: injected.documentId, url, title: tab.title?.slice(0, 500) ?? '', expires: Date.now() + IMAGE_LIMITS.selectionTimeout, processing: false, cancelled: false };
    session = current;
    const response = await browser.tabs.sendMessage(tab.id, { type: 'FLOWWORD_IMAGE_BEGIN', requestId: current.id, url, title: current.title, expires: current.expires }, { frameId: 0 });
    if (!response?.ok) throw new Error(response?.error || '当前页面无法显示图片框选，请退出原生视频全屏后重试');
    return { ok: true };
  } catch (error) { await abortImageCapture(); return { ok: false, error: error instanceof Error ? error.message : '图片框选启动失败，请在普通网页重试' }; }
  finally { starting = false; }
}

// handleImageMessage 只接受本扩展顶层脚本的有期限框选令牌，message不允许携带截图URL或任意图片地址
// 截图只交本扩展offscreen页面，响应只包含本地识别文字，原图不返回网页且不写入storage
export async function handleImageMessage(message: unknown, sender: Browser.runtime.MessageSender): Promise<object | undefined> {
  if (!message || typeof message !== 'object' || !('type' in message) || !['FLOWWORD_IMAGE_CAPTURE', 'FLOWWORD_IMAGE_CANCEL'].includes(String(message.type))) return;
  const input = message as Record<string, unknown>; const current = session;
  if (sender.id !== browser.runtime.id || sender.frameId !== 0 || !current || sender.tab?.id !== current.tabId || sender.documentId !== current.documentId || imagePageUrl(sender.url) !== current.url || input.requestId !== current.id) return { ok: false, error: '图片请求不是当前顶层用户框选' };
  if (input.type === 'FLOWWORD_IMAGE_CANCEL') { await abortImageCapture(); return { ok: true }; }
  if (current.processing) return { ok: false, error: '当前图片正在识别，请等待或按Esc取消' };
  current.processing = true; current.expires = Date.now() + IMAGE_LIMITS.timeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (Object.keys(input).some((key) => !['type', 'requestId', 'rect', 'viewport'].includes(key))) throw new Error('图片框选字段无效');
    await checkImageEnabled(current.url);
    const viewport = imageViewport(input.viewport); const rect = imageRect(input.rect, viewport);
    const before = await checkImageFrame(current, rect); if (!sameImageViewport(viewport, before.viewport)) throw new Error('页面位置或视口已变化，请重新框选');
    const screenshot = await browser.tabs.captureVisibleTab(current.windowId, { format: 'png' });
    const after = await checkImageFrame(current, rect); if (!sameImageViewport(before.viewport, after.viewport)) throw new Error('截图时页面发生滚动，请重新框选');
    await checkImageEnabled(current.url);
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(screenshot) || screenshot.length > 48_000_000) throw new Error('当前截图过大或无效，请缩小窗口后重试');
    await browser.tabs.sendMessage(current.tabId, { type: 'FLOWWORD_IMAGE_PROGRESS', requestId: current.id }, { frameId: 0 });
    await openOcrDocument(); assertImageSession(current);
    const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { current.cancelled = true; void closeOcrDocument(); reject(new Error('本地图片识别超时，请缩小框选范围后重试')); }, IMAGE_LIMITS.timeout); });
    const result = await Promise.race([browser.runtime.sendMessage({ type: 'FLOWWORD_OCR_RUN', target: 'offscreen', requestId: current.id, screenshot, rect, viewport }), timeout]);
    assertImageSession(current); await checkImageEnabled(current.url);
    if (!result?.ok || typeof result.text !== 'string' || result.text.length > IMAGE_LIMITS.text || !Number.isFinite(result.confidence)) throw new Error(result?.error || '本地OCR未返回有效文字');
    const preview = typeof result.preview === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(result.preview) && result.preview.length < 1_000_000 ? { preview: result.preview } : {};
    const layout = Array.isArray(result.blocks) && Array.isArray(result.units) ? { blocks: result.blocks, units: result.units, defaultMode: result.defaultMode } : {};
    return { ok: true, text: result.text, confidence: result.confidence, url: current.url, title: current.title, ...layout, ...preview };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '本地识别失败，请重新框选' }; }
  finally { clearTimeout(timer); if (session === current) { await closeOcrDocument(); session = undefined; } }
}
