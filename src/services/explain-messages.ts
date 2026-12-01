import { browser } from 'wxt/browser';
import { effectiveProvider } from './learning-background';
import { RequestScheduler } from './request-scheduler';
import { cachedTranslation, cacheTranslation, CODEX_BRIDGE_ENDPOINT } from '../storage/provider';
import { readCloudText } from './cloud-stream';
import { measureModelRequest } from './request-metrics';
import { answerSummary, cleanAnswer, explainBody, explainInput, type ExplainInput } from './explain';
import type { ProviderConfig } from '../storage/provider';

const scheduler = new RequestScheduler(2, 8);
const active = new Map<string, AbortController>();
interface Sender { id?: string; tab?: { id?: number }; frameId?: number; documentId?: string; url?: string }
function owner(sender: Sender): string { return [sender.tab?.id ?? 'extension', sender.documentId ?? sender.url, sender.frameId ?? 0].join(':'); }
// explainCacheKey 隔离服务、协议、上下文和追问，fresh 不参与结果身份
export function explainCacheKey(config: ProviderConfig, input: ExplainInput): string { return JSON.stringify(['explain-v1', config.mode, config.endpoint, config.model, config.protocol, input.length, input.term, input.context, input.question, input.history]); }
// cancelExplains 取消全部或指定标签页的讲解，供关闭联网和更换服务时调用
export function cancelExplains(tabId?: number): void { for (const [key, controller] of active) if (tabId === undefined || key.startsWith(`${tabId}:`)) { controller.abort(); active.delete(key); } }
browser.storage.onChanged?.addListener((changes, area) => { if (area === 'local' && changes['flowword.onlineTranslation.v1']?.newValue !== undefined) cancelExplains(); });
// handleExplainMessage 将请求绑定发送文档，deliver 仅向可信宿主发送累计 Markdown
export async function handleExplainMessage(message: Record<string, unknown>, sender: Sender, deliver: (id: string, text: string) => unknown): Promise<object | undefined> {
  if (!['FLOWWORD_EXPLAIN', 'FLOWWORD_EXPLAIN_CANCEL'].includes(String(message.type))) return;
  if (sender.id !== browser.runtime.id || sender.tab || !sender.url?.startsWith(browser.runtime.getURL('/'))) return { ok: false, code: 'unauthorized', error: '仅允许原生界面调用 AI 讲解' };
  const id = message.requestId;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(id)) return { ok: false, code: 'invalid', error: '讲解请求编号无效' };
  const key = owner(sender) + ':' + id;
  active.get(key)?.abort(); active.delete(key);
  if (message.type === 'FLOWWORD_EXPLAIN_CANCEL') return { ok: true };
  const controller = new AbortController(); let streamed = false;
  const fail = (code: string, error: string): never => { throw Object.assign(new Error(error), { code }); };
  try {
    const input = explainInput(message);
    if (active.size >= 6) return { ok: false, code: 'busy', error: '同时讲解的任务较多，请稍后重试' };
    active.set(key, controller);
    const config = await effectiveProvider(); const cli = config.mode === 'codex-cli';
    const online = (await browser.storage.local.get('flowword.onlineTranslation.v1'))['flowword.onlineTranslation.v1'] === true;
    if (!online) fail('offline', '请先开启联网翻译');
    if (!cli && (config.mode !== 'cloud' || !config.model.trim())) fail('unsupported', 'AI 讲解需要配置云端模型或本机 CLI');
    if (!config.apiKey) fail('unconfigured', cli ? '请导入本机 CLI 连接文件' : '请先填写模型 API Key');
    let endpoint: URL; try { endpoint = new URL(config.endpoint); } catch { return fail('unconfigured', '请检查模型接口地址'); }
    if (cli ? endpoint.href !== CODEX_BRIDGE_ENDPOINT + '/' || !/^[a-f0-9]{64}$/.test(config.apiKey) : endpoint.protocol !== 'https:' || !!endpoint.username || !!endpoint.password || !!endpoint.search || !!endpoint.hash || !['chat-completions', 'responses'].includes(config.protocol ?? 'chat-completions')) fail('unconfigured', '请检查模型连接配置');
    if (!await browser.permissions.contains({ origins: [endpoint.origin + '/*'] })) fail('unauthorized', '请先授权模型接口');
    const cacheKey = explainCacheKey(config, input);
    let cached: string | undefined; if (!input.fresh) { try { cached = await cachedTranslation(cacheKey); } catch { /* 缓存不可用仍可讲解 */ } }
    controller.signal.throwIfAborted();
    const success = (answer: string, cached: boolean) => ({ ok: true, answer, summary: answerSummary(answer), cached, streamed: cached ? false : streamed, provider: config.mode, model: config.model });
    if (cached) { try { return success(cleanAnswer(cached), true); } catch { /* 损坏缓存重新生成 */ } }
    const result = await scheduler.run(async () => {
      const current = await effectiveProvider(); controller.signal.throwIfAborted();
      if (JSON.stringify(current) !== JSON.stringify(config)) fail(current.mode === 'off' ? 'offline' : 'failed', '模型服务已变更，请重新提问');
      if (!await browser.permissions.contains({ origins: [endpoint.origin + '/*'] })) fail('unauthorized', '模型接口授权已撤销');
      return measureModelRequest(cli ? 'codex-cli' : config.protocol === 'responses' ? 'cloud-responses' : 'cloud-chat', 'explain', async fetcher => {
        const response = await fetcher(cli ? CODEX_BRIDGE_ENDPOINT + '/translate' : endpoint.href, { method: 'POST', headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(explainBody(config, input)), credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(95000)]) });
        if (!response.ok) fail('failed', `讲解服务请求失败（HTTP ${response.status}），请检查配置或额度`);
        if (cli) return cleanAnswer((await response.json())?.answer);
        const content = await readCloudText(response, config.protocol ?? 'chat-completions', chunk => {
          if (controller.signal.aborted || chunk.length > 12000) return;
          streamed = true; try { void Promise.resolve(deliver(id, chunk)).catch(() => {}); } catch { /* 卡片已关闭时不影响请求结算 */ }
        });
        controller.signal.throwIfAborted(); return cleanAnswer(content);
      }, fetch, controller.signal);
    }, 'foreground', controller.signal);
    controller.signal.throwIfAborted();
    if (typeof result !== 'string') fail('failed', '讲解未能完成，请重试');
    try { await cacheTranslation(cacheKey, result as string); } catch { /* 缓存写入失败不丢回答 */ }
    controller.signal.throwIfAborted(); return success(result as string, false);
  } catch (error) {
    const cancelled = controller.signal.aborted;
    return { ok: false, code: cancelled ? 'cancelled' : (error as { code?: string })?.code ?? 'failed', cancelled, error: cancelled ? '已停止讲解' : error instanceof TypeError ? '讲解服务无法连接，请检查模型配置' : error instanceof DOMException ? '讲解等待超时，请重试' : error instanceof Error ? error.message : '讲解失败，请重试' };
  } finally { if (active.get(key) === controller) active.delete(key); }
}
