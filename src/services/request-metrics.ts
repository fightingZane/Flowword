import { browser } from 'wxt/browser';
export type MetricBackend = 'cloud-chat' | 'cloud-responses' | 'codex-cli' | 'mymemory';
export type MetricTask = 'translate' | 'context' | 'lookup' | 'analysis' | 'explain';
export interface RequestMetric { backend: MetricBackend; task: MetricTask; sent: number; success: number; failed: number; cancelled: number; totalMs: number; maxMs: number }
const KEY = 'flowword.requestMetrics.v1';
let queue = Promise.resolve();
// recordRequestMetric 将单次实际已发请求的有限聚合写入本机，record不含正文网址密钥，所有写入由后台串行执行
export async function recordRequestMetric(record: { backend: MetricBackend; task: MetricTask; outcome: 'success' | 'failed' | 'cancelled'; elapsedMs: number }): Promise<void> {
  if (!record || typeof record !== 'object') return;
  if (!['cloud-chat', 'cloud-responses', 'codex-cli', 'mymemory'].includes(record.backend) || !['translate', 'context', 'lookup', 'analysis', 'explain'].includes(record.task) || !['success', 'failed', 'cancelled'].includes(record.outcome) || !Number.isFinite(record.elapsedMs) || record.elapsedMs < 0) return;
  const job = queue.then(async () => {
    const rows = await readRequestMetricsRaw(); const previous = rows.find((row) => row.backend === record.backend && row.task === record.task);
    const row = previous ?? { backend: record.backend, task: record.task, sent: 0, success: 0, failed: 0, cancelled: 0, totalMs: 0, maxMs: 0 };
    const elapsed = Math.min(600000, Math.round(record.elapsedMs)); row.sent++; row[record.outcome]++; row.totalMs += elapsed; row.maxMs = Math.max(row.maxMs, elapsed);
    await browser.storage.local.set({ [KEY]: previous ? rows : [...rows, row] });
  });
  queue = job.catch(() => {}); await job;
}
// readRequestMetricsRaw 读取最多十六种服务任务聚合，无参数，只供已鉴权扩展设置入口展示
async function readRequestMetricsRaw(): Promise<RequestMetric[]> {
  const stored = (await browser.storage.local.get(KEY))[KEY];
  if (!Array.isArray(stored)) return [];
  return stored.filter((row) => row && ['cloud-chat', 'cloud-responses', 'codex-cli', 'mymemory'].includes(row.backend) && ['translate', 'context', 'lookup', 'analysis', 'explain'].includes(row.task) && ['sent', 'success', 'failed', 'cancelled', 'totalMs', 'maxMs'].every((key) => Number.isFinite(row[key]) && row[key] >= 0)).slice(0, 20).map(({ backend, task, sent, success, failed, cancelled, totalMs, maxMs }) => ({ backend, task, sent, success, failed, cancelled, totalMs, maxMs }));
}
// readRequestMetrics 等待已排队聚合后读取，无参数，不让设置统计读到尚未结算的旧计数
export async function readRequestMetrics(): Promise<RequestMetric[]> { await queue; return readRequestMetricsRaw(); }
// clearRequestMetrics 按写入队列重置聚合，无参数，不删除词本缓存配置
export async function clearRequestMetrics(): Promise<void> { const job = queue.then(() => browser.storage.local.remove(KEY)); queue = job.catch(() => {}); await job; }
// measureModelRequest 计量run真正调用fetcher后到解析校验结束的耗时，缓存和调用前拒绝不计，失败取消已发同样计一次
// backend与task是白名单标识，测试可传mockfetch，统计存储故障永不改变原请求结果
export async function measureModelRequest<T>(backend: MetricBackend, task: MetricTask, run: (fetcher: typeof fetch) => Promise<T>, fetcher: typeof fetch, signal?: AbortSignal): Promise<T> {
  let started: number | undefined; let outcome: 'success' | 'failed' | 'cancelled' = 'failed';
  const measured = ((...args: Parameters<typeof fetch>) => { started ??= performance.now(); return fetcher(...args); }) as typeof fetch;
  try { const result = await run(measured); outcome = 'success'; return result; }
  catch (error) { outcome = signal?.aborted || error instanceof DOMException && error.name === 'AbortError' ? 'cancelled' : 'failed'; throw error; }
  finally {
    if (started !== undefined) {
      const record = { backend, task, outcome, elapsedMs: performance.now() - started };
      try { if (typeof document === 'undefined') void recordRequestMetric(record).catch(() => {}); else void browser.runtime.sendMessage({ type: 'FLOWWORD_METRICS_RECORD', record }).catch(() => {}); } catch { /* 统计失败不能丢弃译文 */ }
    }
  }
}
