import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { launchTestBrowser } from './test-browser.mjs';

// 本基线只测隔离Chromium自编网页，不请求模型，不访问用户标签页
await mkdir('.cache', { recursive: true });
const extension = await mkdtemp(resolve('.cache/idle-baseline-'));
await cp('.output/chrome-mv3', extension, { recursive: true });
const manifest = JSON.parse(await readFile(resolve(extension, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('https://*/*');
await writeFile(resolve(extension, 'manifest.json'), JSON.stringify(manifest));
const run = await launchTestBrowser({ browserOptions: { args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] } });
const report = { environment: 'isolated headless Chromium, 20 authored ordinary pages, pregranted HTTPS permission, no model calls',
  limitation: 'CDP renderer TaskDuration and JS heap only; not system CPU, browser total memory, battery or real-site benchmark; sequential samples subject to noise', samples: [] };
try {
  await run.context.route('https://**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Idle reading fixture</title><p>English reading without a video player</p>' }));
  await run.worker.evaluate(async () => {
    await chrome.storage.local.set({ 'flowword.enabled.v1': true, 'flowword.onlineTranslation.v1': false, 'flowword.scope.v1': { allSites: true, allowed: [], blocked: [] } });
    await chrome.scripting.registerContentScripts([{ id: 'flowword-idle-benchmark', matches: ['https://*/*'], js: ['content-scripts/flowword.js'], runAt: 'document_idle' }]);
  });
  const pages = [];
  for (let index = 0; index < 20; index++) {
    const page = await run.context.newPage(); await page.goto(`https://idle-${index}.test/`);
    await page.locator('flowword-selection-ui').waitFor({ state: 'attached' }); pages.push(page);
  }
  const clients = await Promise.all(pages.map((page) => run.context.newCDPSession(page)));
  await Promise.all(clients.map((client) => client.send('Performance.enable')));
  // sample 读取所有页面渲染任务差值，label标注开关状态，固定5秒窗口不包含启动
  async function sample(label) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const before = await Promise.all(clients.map((client) => client.send('Performance.getMetrics')));
    const start = performance.now(); await new Promise((resolve) => setTimeout(resolve, 5000));
    const after = await Promise.all(clients.map((client) => client.send('Performance.getMetrics')));
    const metric = (result, name) => result.metrics.find((item) => item.name === name)?.value ?? 0;
    const taskSeconds = after.reduce((sum, item, index) => sum + Math.max(0, metric(item, 'TaskDuration') - metric(before[index], 'TaskDuration')), 0);
    const result = { label, tabs: pages.length, windowMs: Math.round(performance.now() - start), rendererTaskMs: Math.round(taskSeconds * 1000),
      summedJsHeapMiB: Math.round(after.reduce((sum, item) => sum + metric(item, 'JSHeapUsedSize'), 0) / 1048576 * 10) / 10 };
    assert.ok(Number.isFinite(result.rendererTaskMs)); report.samples.push(result); console.log(JSON.stringify(result));
  }
  await sample('enabled-idle');
  await run.worker.evaluate(() => chrome.storage.local.set({ 'flowword.enabled.v1': false }));
  await Promise.all(pages.map((page) => page.locator('flowword-selection-ui').waitFor({ state: 'detached' })));
  await sample('disabled-idle');
} finally {
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/idle-baseline.json', JSON.stringify(report, null, 2)); await run.context.close();
}
