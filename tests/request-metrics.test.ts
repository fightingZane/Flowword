import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ store: {} as Record<string, unknown>, broken: false }));
vi.mock('wxt/browser', () => ({ browser: { storage: { local: { get: async (key: string) => { if (state.broken) throw new Error('disk'); return { [key]: state.store[key] }; }, set: async (value: object) => Object.assign(state.store, value), remove: async (key: string) => { delete state.store[key]; } } } } }));
import { clearRequestMetrics, measureModelRequest, readRequestMetrics, recordRequestMetric } from '../src/services/request-metrics';
describe('真实调用聚合不存文本或费用', () => {
  beforeEach(async () => { state.broken = false; await clearRequestMetrics(); });
  it('缓存或前置拒绝未进入fetch不计数，实际调用读取解析完成才成功', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('{}'));
    await measureModelRequest('cloud-chat', 'translate', async () => 'cached', fetcher);
    expect(await readRequestMetrics()).toEqual([]);
    await measureModelRequest('cloud-chat', 'translate', async (fetch) => { const response = await fetch('https://fake.example'); await response.json(); return '中文'; }, fetcher);
    expect(await readRequestMetrics()).toMatchObject([{ sent: 1, success: 1, failed: 0, cancelled: 0 }]);
    expect(JSON.stringify(await readRequestMetrics())).not.toContain('fake.example');
  });
  it('已发失败和取消也计一次，不伪装成功或免费', async () => {
    const controller = new AbortController(); const fetcher = vi.fn().mockRejectedValue(new Error('network'));
    await expect(measureModelRequest('codex-cli', 'lookup', async (fetch) => fetch('http://fake'), fetcher)).rejects.toThrow();
    const aborted = vi.fn().mockImplementation(async () => { controller.abort(); throw new DOMException('cancel', 'AbortError'); });
    await expect(measureModelRequest('codex-cli', 'lookup', async (fetch) => fetch('http://fake'), aborted, controller.signal)).rejects.toThrow();
    expect(await readRequestMetrics()).toMatchObject([{ sent: 2, failed: 1, cancelled: 1, success: 0 }]);
  });
  it('写入串行不丢并发计数，任务白名单与耗时上限生效', async () => {
    await Promise.all(Array.from({ length: 12 }, () => recordRequestMetric({ backend: 'mymemory', task: 'translate', outcome: 'success', elapsedMs: 999999 })));
    expect(await readRequestMetrics()).toMatchObject([{ sent: 12, success: 12, totalMs: 7200000, maxMs: 600000 }]);
    await recordRequestMetric({ backend: 'secret' as any, task: 'lookup', outcome: 'failed', elapsedMs: 10 }); expect((await readRequestMetrics()).length).toBe(1);
  });
  it('统计存储失败仍返回成功译文', async () => { state.broken = true; const fetcher = vi.fn().mockResolvedValue({}); expect(await measureModelRequest('cloud-responses', 'context', async (fetch) => { await fetch('https://fake'); return '成功'; }, fetcher)).toBe('成功'); });
});
