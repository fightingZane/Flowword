import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { launchTestBrowser } from './test-browser.mjs';
const run = await launchTestBrowser();
const page = await run.context.newPage(); page.setDefaultTimeout(12000);
const report = { realPaidApiCalled: false, environment: 'production extension with isolated mocked provider fetch', cases: [] };
// select 选择selector里的真实可见文本，trusted为true时通过浏览器真实键盘完成手势，不直接调用组件
async function select(selector, trusted = true) {
  await page.evaluate((selector) => { document.activeElement?.blur(); const range = document.createRange(); range.selectNodeContents(document.querySelector(selector)); getSelection().removeAllRanges(); getSelection().addRange(range); document.dispatchEvent(new Event('selectionchange')); }, selector);
  if (trusted) await page.keyboard.press('Shift+F8');
  await page.waitForTimeout(250);
}
// count 读取隔离模拟fetch调用次数，只统计实际服务请求，不声称代表真实费用
async function count() { return run.worker.evaluate(() => globalThis.fixedCalls); }
try {
  await run.context.route('https://**/*', (route) => route.request().url().startsWith('https://www.youtube.com/') ? route.fulfill({ contentType: 'text/html', body: '<title>Fixed fixture</title><style>body{padding:40px;font:22px/2 system-ui}p{margin:30px}</style><p id="a">A vapor chamber improves cooling.</p><p id="b">A resilient engine supports learning.</p><p id="c">Thermal throttling reduces performance.</p><p id="d">An optical mechanism changes direction.</p><p id="e">An unusual expression deserves attention.</p><p id="f">A careful engineer checks assumptions.</p><p id="g">An explicit permission starts this new translation.</p>' }) : route.abort());
  await run.worker.evaluate(async () => {
    globalThis.fixedCalls = 0;
    globalThis.fetch = async (_url, init) => { globalThis.fixedCalls++; const body = JSON.parse(init.body); const text = JSON.parse(body.messages[1].content).current; await new Promise((resolve) => setTimeout(resolve, 100)); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(body.messages[0].content.includes('Translate ONLY') ? { translation: '模拟中文译文：' + text } : { expressions: [] }) } }] })); };
    const opening = indexedDB.open('flowword-provider', 1); await new Promise((resolve, reject) => { opening.onupgradeneeded = () => { opening.result.createObjectStore('config'); opening.result.createObjectStore('cache'); }; opening.onsuccess = resolve; opening.onerror = reject; });
    const db = opening.result; await new Promise((resolve, reject) => { const tx = db.transaction('config', 'readwrite'); tx.objectStore('config').put({ mode: 'cloud', endpoint: 'https://api.mymemory.translated.net/fixed-fixture', model: 'mock', apiKey: 'fixture-not-real', prefetch: false }, 'provider'); tx.oncomplete = resolve; tx.onerror = reject; }); db.close();
    await chrome.storage.local.set({ 'flowword.enabled.v1': true, 'flowword.onlineTranslation.v1': true, 'flowword.selection.v1': { enabled: true, autoTranslate: false, fixedAutoTranslate: false, fontSize: 16, theme: 'dark' } });
  });
  await page.goto('https://www.youtube.com/fixed-policy-fixture');
  await page.locator('flowword-selection-ui').waitFor({ state: 'attached' });
  await page.waitForTimeout(100);
  await select('#a'); assert.equal(await count(), 0);
  await page.getByRole('button', { name: '翻译', exact: true }).click(); await page.locator('.fw-selection-translation').waitFor(); assert.equal(await count(), 2);
  await page.getByRole('button', { name: '固定划词框', exact: true }).click(); const initial = await page.locator('.fw-selection').boundingBox();
  await select('#b'); assert.equal(await count(), 2); assert.match(await page.locator('.fw-selection-original').innerText(), /resilient/); const next = await page.locator('.fw-selection').boundingBox(); assert(Math.abs(next.x - initial.x) < 2 && Math.abs(next.y - initial.y) < 2); await page.getByRole('button', { name: '翻译当前选区' }).click(); await page.locator('.fw-selection-translation').waitFor(); assert.equal(await count(), 4); report.cases.push('默认固定跟随原文但不联网，位置保留且手动翻译可用');
  await run.worker.evaluate(async () => { const key = 'flowword.selection.v1'; const value = (await chrome.storage.local.get(key))[key]; await chrome.storage.local.set({ [key]: { ...value, autoTranslate: true } }); }); await page.waitForTimeout(100);
  await select('#c'); assert.equal(await count(), 4); report.cases.push('普通自动开启不会覆盖固定框独立关闭');
  await run.worker.evaluate(async () => { const key = 'flowword.selection.v1'; const value = (await chrome.storage.local.get(key))[key]; await chrome.storage.local.set({ [key]: { ...value, fixedAutoTranslate: true, autoTranslate: false } }); }); await page.waitForTimeout(100);
  await select('#d', false); assert.equal(await count(), 4); report.cases.push('固定自动开启仍拒绝合成选区事件联网');
  await select('#e'); await page.locator('.fw-selection-translation').waitFor(); assert.equal(await count(), 6); report.cases.push('固定独立开关授权后真实选择自动翻译');
  await page.keyboard.press('Escape'); await select('#f'); assert.equal(await count(), 8); // 持久固定仍使用固定开关
  await page.getByRole('button', { name: '取消固定划词框', exact: true }).click(); await select('#a'); assert.equal(await count(), 8); report.cases.push('取消固定后普通自动关闭生效，持久固定模式明确独立');
  const metricsPage = await run.context.newPage(); await metricsPage.goto(`chrome-extension://${run.extensionId}/settings.html`);
  const measured = await metricsPage.evaluate(() => chrome.runtime.sendMessage({ type: 'FLOWWORD_METRICS_READ' }));
  assert.equal(measured.ok, true); assert.equal(measured.rows.reduce((sum, row) => sum + row.sent, 0), 8);
  await page.bringToFront(); await page.getByRole('button', { name: /^(翻译|翻译当前选区)$/, exact: true }).click(); await page.locator('.fw-selection-translation').waitFor();
  assert.equal(await count(), 8);
  const cachedMetrics = await metricsPage.evaluate(() => chrome.runtime.sendMessage({ type: 'FLOWWORD_METRICS_READ' })); assert.equal(cachedMetrics.rows.reduce((sum, row) => sum + row.sent, 0), 8);
  await metricsPage.getByText('实际请求统计', { exact: true }).click(); await metricsPage.getByRole('button', { name: '刷新统计', exact: true }).click(); await metricsPage.getByText(/已发4/).first().waitFor();
  await metricsPage.getByRole('button', { name: '重置统计', exact: true }).click(); await metricsPage.getByText('暂无已发请求', { exact: true }).waitFor();
  report.cases.push('真实后台聚合与8次mock fetch一致，缓存不新增统计，设置可查看刷新重置');
  await metricsPage.close();
  await run.worker.evaluate(async () => { const key = 'flowword.selection.v1'; const value = (await chrome.storage.local.get(key))[key]; await chrome.storage.local.set({ [key]: { ...value, autoTranslate: false, fixedAutoTranslate: false } }); }); await page.waitForTimeout(100);
  await page.getByRole('button', { name: '固定划词框', exact: true }).click(); await select('#g');
  await page.getByText('自动翻译已关闭', { exact: true }).waitFor(); await mkdir('test-results', { recursive: true }); await page.screenshot({ path: 'test-results/selection-auto-off.png' });
  const enable = page.getByRole('button', { name: '开启固定框自动翻译并翻译', exact: true });
  await enable.evaluate((element) => element.click()); assert.equal(await count(), 8);
  await enable.click(); await page.locator('.fw-selection-translation').filter({ hasText: 'explicit permission' }).waitFor(); assert.equal(await count(), 10);
  const afterEnable = await run.worker.evaluate(async () => (await chrome.storage.local.get('flowword.selection.v1'))['flowword.selection.v1']);
  assert.equal(afterEnable.autoTranslate, false); assert.equal(afterEnable.fixedAutoTranslate, true);
  report.cases.push('关闭状态明确可见，一键只开启固定模式并翻译，配置事件不取消当前请求，合成点击无效');
  await mkdir('test-results', { recursive: true }); await page.screenshot({ path: 'test-results/selection-policy-v093.png' });
  console.log('PASS fixed selection request control matrix');
} finally { await mkdir('test-results', { recursive: true }); await writeFile('test-results/selection-policy-v093-report.json', JSON.stringify(report, null, 2)); await run.context.close(); }


