import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { launchTestBrowser } from './test-browser.mjs';

// 必须显式选择live，配置仅从项目.local读取，禁止将密钥写到命令行或报告
if (!process.argv.includes('--live')) {
  console.log('未调用模型。需在 .local/benchmark-provider.json 填写自己的服务配置，再运行 node scripts/model-baseline.mjs --live [--task=context]，每次最多20次实际调用，可能消耗额度');
  process.exit(0);
}
const folder = resolve('.local'); const path = resolve(folder, 'benchmark-provider.json');
if (relative(folder, path).startsWith('..')) throw new Error('配置必须位于项目.local内');
let provider;
try { provider = JSON.parse(await readFile(path, 'utf8')); } catch { throw new Error('请先在项目.local/benchmark-provider.json填写有效JSON服务配置，不要在聊天中提供密钥'); }
if (!['cloud', 'codex-cli'].includes(provider.mode) || typeof provider.endpoint !== 'string' || typeof provider.model !== 'string' || typeof provider.apiKey !== 'string' || !provider.apiKey) throw new Error('配置需要mode、endpoint、model和apiKey四个字段');
if (provider.mode === 'cloud' && new URL(provider.endpoint).protocol !== 'https:') throw new Error('云端地址必须使用HTTPS');
if (provider.mode === 'codex-cli' && !['http://127.0.0.1:17863', 'http://127.0.0.1:17863/'].includes(provider.endpoint)) throw new Error('CLI仅支持官方本机桥接地址');
const task = process.argv.includes('--task=context') ? 'context' : 'translate';
await mkdir('.cache', { recursive: true });
const extension = await mkdtemp(resolve('.cache/model-baseline-'));
await cp('.output/chrome-mv3', extension, { recursive: true });
const manifest = JSON.parse(await readFile(resolve(extension, 'manifest.json'), 'utf8'));
manifest.host_permissions.push(new URL(provider.endpoint).origin + '/*');   // 只给隔离副本预授予被测服务，不改用户扩展权限
await writeFile(resolve(extension, 'manifest.json'), JSON.stringify(manifest));
const proxy = provider.mode === 'cloud' ? process.env.HTTPS_PROXY ?? process.env.HTTP_PROXY : undefined;
const run = await launchTestBrowser({ browserOptions: { args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`], ...(proxy ? { proxy: { server: proxy } } : {}) } });
const report = { environment: 'isolated production MV3 extension, authored English, sequential cold cache, at most 20 paid requests', task,
  limitation: 'small local sample; round-trip includes scheduling and cache write; failure times excluded from success percentiles; no semantic-quality scoring', samples: [] };
try {
  await run.worker.evaluate(async (config) => {
    const opening = indexedDB.open('flowword-provider', 1);
    await new Promise((resolve, reject) => { opening.onupgradeneeded = () => { opening.result.createObjectStore('config'); opening.result.createObjectStore('cache'); }; opening.onsuccess = resolve; opening.onerror = reject; });
    const db = opening.result;
    await new Promise((resolve, reject) => { const tx = db.transaction('config', 'readwrite'); tx.objectStore('config').put({ ...config, prefetch: false, prefetchExpressions: false }, 'provider'); tx.oncomplete = resolve; tx.onabort = reject; });
    db.close(); await chrome.storage.local.set({ 'flowword.onlineTranslation.v1': true });
  }, provider);
  const page = await run.context.newPage(); await page.goto(`chrome-extension://${run.extensionId}/wordbook.html`);
  for (let index = 1; index <= 20; index++) {
    const result = await page.evaluate(async ({ index, task }) => {
      const start = performance.now();
      const response = await chrome.runtime.sendMessage({ type: task === 'translate' ? 'FLOWWORD_TRANSLATE' : 'FLOWWORD_CONTEXT', sentence: `During experiment ${index}, the engineer took apart the device to inspect its vapor chamber.`, context: [] });
      return { index, ok: response?.ok === true, cached: response?.cached === true, elapsedMs: Math.round(performance.now() - start) };
    }, { index, task });
    report.samples.push(result); console.log(JSON.stringify(result));
    if (!result.ok) break;   // 连接或额度错误时停止，不重复消耗请求
  }
  const times = report.samples.filter((item) => item.ok && !item.cached).map((item) => item.elapsedMs).sort((a, b) => a - b);
  const percentile = (p) => times.length ? times[Math.ceil(times.length * p) - 1] : null;
  report.summary = { successfulColdRequests: times.length, failed: report.samples.filter((item) => !item.ok).length, p50Ms: percentile(.5), p95Ms: percentile(.95) };
} finally {
  await mkdir('test-results', { recursive: true });
  await writeFile(`test-results/model-baseline-${task}.json`, JSON.stringify(report, null, 2)); await run.context.close();
}
