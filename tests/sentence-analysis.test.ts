import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ config: { mode: 'cloud', endpoint: 'https://fixture.test/chat', model: 'mock', apiKey: 'fixture-key', protocol: 'chat-completions' }, cached: undefined as string | undefined }));
vi.mock('wxt/browser', () => ({ browser: { storage: {}, permissions: { contains: async () => true } } }));
vi.mock('../src/services/learning-background', () => ({ learningLanguage: async () => ({ source: 'en', target: 'zh-CN' }), effectiveProvider: async () => state.config }));
vi.mock('../src/storage/provider', () => ({ CODEX_BRIDGE_ENDPOINT: 'http://127.0.0.1:17863', cachedTranslation: async () => state.cached, cacheTranslation: async () => {} }));
vi.mock('../src/services/request-metrics', () => ({ measureModelRequest: async (_backend: unknown, _task: unknown, run: (fetch: typeof globalThis.fetch) => unknown, fetch: typeof globalThis.fetch) => run(fetch) }));
import { cancelAnalyses, handleAnalysisMessage, parseAnalysis } from '../src/services/sentence-analysis';
const sender = { tab: { id: 3 }, documentId: 'fixture' };
beforeEach(() => { cancelAnalyses(); state.cached = undefined; state.config.mode = 'cloud'; vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ analysis: '主语是设备，谓语是改善，宾语是散热' }) } }] })))); });
it('固定输出拒绝HTML、空白和非中文', () => { for (const value of [null, {}, { analysis: '123' }, { analysis: '<b>中文</b>' }]) expect(() => parseAnalysis(value)).toThrow(); expect(parseAnalysis({ analysis: ' 主语和谓语 ' })).toBe('主语和谓语'); });
it('显式解析发送固定任务且不发送来源和密钥到正文', async () => {
  const result = await handleAnalysisMessage({ type: 'FLOWWORD_ANALYZE', text: 'The device improves cooling.', requestId: 'one' }, sender);
  expect(result).toMatchObject({ ok: true, cached: false });
  const init = vi.mocked(fetch).mock.calls[0]![1]!; expect(init.body).not.toContain('fixture-key'); expect(init.body).not.toContain('documentId'); expect(init.redirect).toBe('error');
});
it('缓存命中不发请求，过长输入和关闭服务被拒绝', async () => {
  state.cached = '主语和谓语'; expect(await handleAnalysisMessage({ type: 'FLOWWORD_ANALYZE', text: 'It works.', requestId: 'one' }, sender)).toMatchObject({ ok: true, cached: true }); expect(fetch).not.toHaveBeenCalled();
  state.config.mode = 'off'; expect(await handleAnalysisMessage({ type: 'FLOWWORD_ANALYZE', text: 'It works.' }, sender)).toMatchObject({ ok: false });
  expect(await handleAnalysisMessage({ type: 'FLOWWORD_ANALYZE', text: 'a'.repeat(2001) }, sender)).toMatchObject({ ok: false });
});
it('新任务取消旧订阅，取消不能跨标签页', async () => {
  const running = handleAnalysisMessage({ type: 'FLOWWORD_ANALYZE', text: 'It works.', requestId: 'one' }, sender);
  await handleAnalysisMessage({ type: 'FLOWWORD_ANALYZE_CANCEL', requestId: 'one' }, sender);
  expect(await running).toMatchObject({ ok: false, cancelled: true }); expect(fetch).not.toHaveBeenCalled();
});
