import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ enabled: true, imageEnabled: true, allowed: true, tab: { id: 7, windowId: 1, url: 'https://example.test/image', title: 'Test image' }, documentId: 'doc-7', blocked: false, offscreen: false, requestId: '', run: vi.fn(), capture: vi.fn(), inject: vi.fn(), messages: vi.fn(), create: vi.fn(), close: vi.fn() }));
vi.mock('wxt/browser', () => ({ browser: { runtime: { id: 'a'.repeat(32), getURL: (path: string) => 'chrome-extension://' + 'a'.repeat(32) + '/' + path.replace(/^\//, ''), getContexts: async () => mocks.offscreen ? [{}] : [], sendMessage: mocks.run },
  tabs: { query: async () => [mocks.tab], captureVisibleTab: mocks.capture, sendMessage: mocks.messages }, scripting: { executeScript: mocks.inject }, offscreen: { createDocument: mocks.create, closeDocument: mocks.close } } }));
vi.mock('../src/storage/settings', () => ({ readSettings: async () => ({ enabled: mocks.enabled }) }));
vi.mock('../src/storage/image-settings', () => ({ readImageSettings: async () => ({ enabled: mocks.imageEnabled }) }));
vi.mock('../src/storage/site-scope', () => ({ readScope: async () => undefined, scopeAllows: () => mocks.allowed }));
import { abortImageCapture, beginImageCapture, handleImageMessage } from '../src/services/image-messages';

const viewport = { width: 1000, height: 600, scrollX: 0, scrollY: 0, scale: 1 };
// sender 构造可信顶层消息身份，patch仅用于安全边界测试，不是生产权限授予
function sender(patch = {}) { return { id: 'a'.repeat(32), frameId: 0, documentId: 'doc-7', url: 'https://example.test/image', tab: { id: 7 }, ...patch } as Parameters<typeof handleImageMessage>[1]; }
// request 构造当前令牌与用户框选，patch验证越界或未知字段在截图API之前被拒绝
function request(patch = {}) { return { type: 'FLOWWORD_IMAGE_CAPTURE', requestId: mocks.requestId, rect: { left: 20, top: 20, width: 300, height: 100 }, viewport, ...patch }; }
beforeEach(async () => {
  await abortImageCapture(); vi.clearAllMocks(); mocks.enabled = true; mocks.imageEnabled = true; mocks.allowed = true; mocks.blocked = false; mocks.offscreen = false; mocks.requestId = ''; mocks.documentId = 'doc-7'; mocks.tab = { id: 7, windowId: 1, url: 'https://example.test/image', title: 'Test image' };
  mocks.capture.mockResolvedValue('data:image/png;base64,YWJj');
  mocks.inject.mockImplementation(async (options) => [{ documentId: mocks.documentId, frameId: 0, ...(options.func ? { result: { url: mocks.tab.url, blocked: mocks.blocked, viewport } } : {}) }]);
  mocks.messages.mockImplementation(async (_tabId, message) => { if (message.type === 'FLOWWORD_IMAGE_BEGIN') mocks.requestId = message.requestId; return { ok: true }; });
  mocks.create.mockImplementation(async () => { mocks.offscreen = true; }); mocks.close.mockImplementation(async () => { mocks.offscreen = false; });
  mocks.run.mockResolvedValue({ ok: true, text: 'A resilient system.', confidence: 95 });
});
afterEach(async () => { await abortImageCapture(); });

describe('用户主动图片截图安全路由', () => {
  it('仅开始框选不截图，只向当前顶层注入固定脚本', async () => {
    expect(await beginImageCapture()).toEqual({ ok: true }); expect(mocks.capture).not.toHaveBeenCalled();
    expect(mocks.inject).toHaveBeenCalledWith({ target: { tabId: 7, frameIds: [0] }, files: ['/content-scripts/image.js'] }); expect(mocks.requestId).toMatch(/^[a-f0-9-]{36}$/);
  });
  it('拒绝iframe、其他扩展、其他标签和旧文档，不截图也不打开OCR', async () => {
    await beginImageCapture();
    for (const patch of [{ id: 'other' }, { frameId: 1 }, { documentId: 'old-document' }, { tab: { id: 8 } }, { url: 'https://example.test/new-page' }]) expect(await handleImageMessage(request(), sender(patch))).toMatchObject({ ok: false });
    expect(await handleImageMessage(request({ requestId: 'expired-token' }), sender())).toMatchObject({ ok: false }); expect(mocks.capture).not.toHaveBeenCalled(); expect(mocks.create).not.toHaveBeenCalled();
  });
  it('开关或网站停用时禁止注入，不因快捷键绕过用户选择', async () => {
    for (const key of ['enabled', 'imageEnabled', 'allowed'] as const) { mocks[key] = false; expect(await beginImageCapture()).toMatchObject({ ok: false }); mocks[key] = true; }
    expect(mocks.inject).not.toHaveBeenCalled(); expect(mocks.capture).not.toHaveBeenCalled();
  });
  it('拒绝错误裁剪、额外图片URL和滚动旧坐标，截图前失败', async () => {
    for (const patch of [{ rect: { left: -1, top: 0, width: 100, height: 100 } }, { screenshot: 'https://outside.test/file.png' }, { viewport: { ...viewport, scrollY: 50 } }]) {
      await beginImageCapture(); expect(await handleImageMessage(request(patch), sender())).toMatchObject({ ok: false });
    }
    expect(mocks.capture).not.toHaveBeenCalled();
  });
  it('框选包含iframe或敏感输入区域时绝不调用截图API', async () => {
    await beginImageCapture(); mocks.blocked = true; expect(await handleImageMessage(request(), sender())).toMatchObject({ ok: false, error: expect.stringContaining('内嵌框架') }); expect(mocks.capture).not.toHaveBeenCalled();
  });
  it('激活标签切换或相同URL文档替换后旧请求都不能截图', async () => {
    await beginImageCapture(); mocks.tab.id = 8; expect(await handleImageMessage(request(), sender())).toMatchObject({ ok: false });
    mocks.tab.id = 7; await beginImageCapture(); mocks.documentId = 'new-document'; expect(await handleImageMessage(request(), sender())).toMatchObject({ ok: false }); expect(mocks.capture).not.toHaveBeenCalled();
  });
  it('截图后若用户关闭功能，不再把截图交OCR，后台不持久保存任何像素', async () => {
    await beginImageCapture(); mocks.capture.mockImplementationOnce(async () => { mocks.enabled = false; return 'data:image/png;base64,YWJj'; });
    expect(await handleImageMessage(request(), sender())).toMatchObject({ ok: false }); expect(mocks.capture).toHaveBeenCalledOnce(); expect(mocks.run).not.toHaveBeenCalled();
  });
  it('原图只交本扩展offscreen，本页仅收到文字和真实来源且结束后关闭OCR', async () => {
    await beginImageCapture(); const result = await handleImageMessage(request(), sender());
    expect(result).toEqual({ ok: true, text: 'A resilient system.', confidence: 95, url: 'https://example.test/image', title: 'Test image' }); expect(JSON.stringify(result)).not.toContain('data:image');
    expect(mocks.capture).toHaveBeenCalledExactlyOnceWith(1, { format: 'png' }); expect(mocks.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'FLOWWORD_OCR_RUN', target: 'offscreen', screenshot: 'data:image/png;base64,YWJj' })); expect(mocks.close).toHaveBeenCalledOnce();
  });
  it('同一用户框选最多一个在途OCR，重复消息不能多次截图', async () => {
    let finish!: (value: unknown) => void; mocks.run.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await beginImageCapture(); const pending = handleImageMessage(request(), sender()); await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledOnce());
    expect(await handleImageMessage(request(), sender())).toMatchObject({ ok: false }); expect(mocks.capture).toHaveBeenCalledOnce();
    finish({ ok: true, text: 'A resilient system.', confidence: 95 }); expect(await pending).toMatchObject({ ok: true });
  });
});
