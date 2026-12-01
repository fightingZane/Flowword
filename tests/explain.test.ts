import { beforeEach, expect, it, vi } from 'vitest';
import type { ProviderConfig } from '../src/storage/provider';
import { answerSummary, cleanAnswer, explainBody, explainInput } from '../src/services/explain';

const state = vi.hoisted(() => ({
  config: { mode: 'cloud', endpoint: 'https://api.deepseek.com/chat/completions', model: 'fixture', apiKey: 'fixture-only', prefetch: false } as ProviderConfig,
  online: true, allow: true, cache: new Map<string, string>(),
}));
vi.mock('wxt/browser', () => ({ browser: {
  runtime: { id: 'flowword-desktop', getURL: () => 'https://app.flowword/' },
  storage: { local: { get: async () => ({ 'flowword.onlineTranslation.v1': state.online }) } },
  permissions: { contains: async () => state.allow },
} }));
vi.mock('../src/services/learning-background', () => ({ effectiveProvider: async () => state.config }));
vi.mock('../src/storage/provider', () => ({
  CODEX_BRIDGE_ENDPOINT: 'http://127.0.0.1:17863',
  cachedTranslation: async (key: string) => state.cache.get(key),
  cacheTranslation: async (key: string, text: string) => state.cache.set(key, text),
}));
import { cancelExplains, explainCacheKey, handleExplainMessage } from '../src/services/explain-messages';

const sender = { id: 'flowword-desktop', url: 'https://app.flowword/' };
const request = { type: 'FLOWWORD_EXPLAIN', requestId: 'one', term: 'Transformer', context: 'The term appears here.', question: '它是什么？', length: 'brief', stream: true };
const answer = '一句话：一种注意力模型。';
const json = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }));
beforeEach(() => { cancelExplains(); state.cache.clear(); state.online = true; state.allow = true; state.config = { mode: 'cloud', endpoint: 'https://api.deepseek.com/chat/completions', model: 'fixture', apiKey: 'fixture-only', prefetch: false }; vi.unstubAllGlobals(); });

it('校验前端请求的范围、类型和最近两轮历史', () => {
  expect(explainInput({ ...request, term: ' A \t I ' })).toMatchObject({ term: 'A I', length: 'brief' });
  expect(explainInput({ ...request, term: 'a'.repeat(80), context: 'a'.repeat(600), question: '中'.repeat(300),
    history: [{ question: '中'.repeat(300), answer: '文'.repeat(1200) }] }).history).toHaveLength(1);
  for (const patch of [{ term: '术语' }, { term: 'a'.repeat(81) }, { context: 'a'.repeat(601) }, { question: '中'.repeat(301) },
    { history: [{ question: '问题', answer: 'a'.repeat(1201) }] }, { history: [{}, {}, {}] }, { length: ['brief'] }, { fresh: 1 }, { stream: 'yes' }]) {
    expect(() => explainInput({ ...request, ...patch })).toThrow(expect.objectContaining({ code: 'invalid' }));
  }
});

it('按协议设置上限、校验清洗 Markdown 与摘要', () => {
  const input = explainInput(request);
  expect(explainBody(state.config, input)).toMatchObject({ max_tokens: 900, stream: true, thinking: { type: 'disabled' } });
  expect(explainBody(state.config, { ...input, length: 'standard' })).toMatchObject({ max_tokens: 1500 });
  expect(explainBody({ ...state.config, protocol: 'responses' }, { ...input, length: 'detailed' })).toMatchObject({ max_output_tokens: 2600, stream: true });
  expect(explainBody({ ...state.config, mode: 'codex-cli' }, input)).toMatchObject({ task: 'explain', sentence: request.term, question: request.question });
  const cleaned = cleanAnswer('```markdown\n<b>一句话：中文</b>\n[文字](https://test/a(b)) ![图](https://test)\n```');
  expect(cleaned).toBe('一句话：中文\n文字');
  expect(answerSummary(cleaned)).toBe('中文');
  expect(answerSummary('一句话：\n下一行')).toBe('');
  expect(cleanAnswer('中'.repeat(6400))).toHaveLength(6000);
  expect(() => cleanAnswer('<b>English</b>')).toThrow();
});

it('缓存按原句、问题、历史、长度区分，fresh 跳过读缓存并写入新结果', async () => {
  const input = explainInput(request);
  for (const patch of [{ context: 'Other.' }, { question: '怎么用？' }, { history: [{ question: '问题', answer }] }, { length: 'detailed' as const }]) {
    expect(explainCacheKey(state.config, { ...input, ...patch })).not.toBe(explainCacheKey(state.config, input));
  }
  const fetcher = vi.fn().mockImplementationOnce(() => json(answer)).mockImplementationOnce(() => json('一句话：新的说明。'));
  vi.stubGlobal('fetch', fetcher);
  expect(await handleExplainMessage(request, sender, vi.fn())).toMatchObject({ ok: true, answer, cached: false, streamed: false });
  expect(await handleExplainMessage(request, sender, vi.fn())).toMatchObject({ ok: true, answer, cached: true, streamed: false });
  expect(await handleExplainMessage({ ...request, fresh: true }, sender, vi.fn())).toMatchObject({ ok: true, answer: '一句话：新的说明。', cached: false });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('只向可信界面发送当前完整增量，并按请求文档取消', async () => {
  const parts = [answer, '\n\n详细说明。', '\n\n- 例子。'];
  const encoder = new TextEncoder();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const part of parts) {
        controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: part } }] }) + '\n\n'));
        await new Promise(resolve => setTimeout(resolve, 90));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })));
  const deliver = vi.fn();
  expect(await handleExplainMessage(request, sender, deliver)).toMatchObject({ ok: true, answer: parts.join(''), streamed: true });
  expect(deliver.mock.calls).toEqual(parts.map((_part, index) => ['one', parts.slice(0, index + 1).join('')]));
  const pendingFetch = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })));
  vi.stubGlobal('fetch', pendingFetch);
  const pending = handleExplainMessage({ ...request, fresh: true }, sender, deliver);
  await vi.waitFor(() => expect(pendingFetch).toHaveBeenCalledOnce());
  await handleExplainMessage({ type: 'FLOWWORD_EXPLAIN_CANCEL', requestId: 'one' }, { ...sender, documentId: 'other' }, deliver);
  expect(pendingFetch.mock.calls[0]![1].signal?.aborted).toBe(false);
  await handleExplainMessage({ type: 'FLOWWORD_EXPLAIN_CANCEL', requestId: 'one' }, sender, deliver);
  expect(await pending).toMatchObject({ ok: false, cancelled: true, code: 'cancelled' });
});

it('拒绝网页、关闭联网、机译、缺少密钥、无域名授权与超并发，CLI 返回非流式整段', async () => {
  expect(await handleExplainMessage(request, { ...sender, tab: { id: 2 } }, vi.fn())).toMatchObject({ code: 'unauthorized' });
  expect(await handleExplainMessage({ ...request, requestId: '../invalid' }, sender, vi.fn())).toMatchObject({ code: 'invalid' });
  state.online = false; state.config.mode = 'off';
  expect(await handleExplainMessage(request, sender, vi.fn())).toMatchObject({ code: 'offline' });
  state.online = true; state.config.mode = 'off';
  expect(await handleExplainMessage(request, sender, vi.fn())).toMatchObject({ code: 'unsupported' });
  state.config.mode = 'mymemory';
  expect(await handleExplainMessage(request, sender, vi.fn())).toMatchObject({ code: 'unsupported' });
  state.config.mode = 'cloud'; state.config.apiKey = '';
  expect(await handleExplainMessage(request, sender, vi.fn())).toMatchObject({ code: 'unconfigured' });
  state.config.apiKey = 'fixture-only'; state.allow = false;
  expect(await handleExplainMessage(request, sender, vi.fn())).toMatchObject({ code: 'unauthorized' });

  state.allow = true;
  state.config = { mode: 'codex-cli', endpoint: 'http://127.0.0.1:17863', model: 'gpt-5', apiKey: 'a'.repeat(64), prefetch: false };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ answer }))));
  const cliDeliver = vi.fn();
  expect(await handleExplainMessage(request, sender, cliDeliver)).toMatchObject({ ok: true, answer, streamed: false, provider: 'codex-cli', model: 'gpt-5' });
  expect(cliDeliver).not.toHaveBeenCalled();

  state.config = { mode: 'cloud', endpoint: 'https://api.deepseek.com/chat/completions', model: 'fixture', apiKey: 'fixture-only', prefetch: false };
  vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }))));
  const pending = Array.from({ length: 6 }, (_, index) => handleExplainMessage({ ...request, requestId: `busy-${index}`, fresh: true }, sender, vi.fn()));
  expect(await handleExplainMessage({ ...request, requestId: 'busy-overflow', fresh: true }, sender, vi.fn())).toMatchObject({ ok: false, code: 'busy' });
  cancelExplains();
  await Promise.all(pending);
});
