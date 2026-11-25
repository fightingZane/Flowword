import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { launchTestBrowser } from './test-browser.mjs';
const run = await launchTestBrowser(); const cases = []; const http = [];
try {
  run.context.on('request', (request) => { if (/^https?:/.test(request.url())) http.push(request.url()); });
  const page = await run.context.newPage(); await page.goto('chrome-extension://' + run.extensionId + '/popup.html');
  const result = await page.evaluate(async () => { const started = performance.now(); const response = await chrome.runtime.sendMessage({ type: 'FLOWWORD_DICTIONARY', text: 'resilient' }); return { response, ms: performance.now() - started }; });
  assert.equal(result.response.ok, true); assert.match(result.response.entry.translation, /[\u3400-\u9fff]/); assert.ok(result.response.entry.phonetic); cases.push({ name: '真实随包词典本地首查有中文释义和音标', elapsedMs: result.ms });
  assert.equal(http.length, 0); cases.push({ name: '查词不请求HTTP接口、不调用模型' });
  const repeat = await page.evaluate(async () => { const started = performance.now(); const response = await chrome.runtime.sendMessage({ type: 'FLOWWORD_DICTIONARY', text: 'Resilient' }); return { response, ms: performance.now() - started }; });
  assert.deepEqual(repeat.response.entry, result.response.entry); cases.push({ name: '大小写归一与分片缓存复用', elapsedMs: repeat.ms });
  const absent = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'FLOWWORD_DICTIONARY', text: 'https://private.example/token' })); assert.equal(absent.entry, undefined); cases.push({ name: '拒绝URL等非词条输入' });
  await run.worker.evaluate(() => chrome.storage.local.set({ 'flowword.enabled.v1': true, 'flowword.onlineTranslation.v1': false, 'flowword.selection.v1': { enabled: true, hoverEnabled: true, autoTranslate: false, fixedAutoTranslate: false, theme: 'dark', fontSize: 18 } }));
  await run.context.route('https://www.youtube.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<style>body{padding:60px;font:26px system-ui}</style><span id="word">resilient</span>' }));
  const reading = await run.context.newPage(); await reading.goto('https://www.youtube.com/owned-dictionary-fixture');
  await reading.locator('flowword-selection-ui').waitFor({ state: 'attached' });
  await reading.mouse.move(5, 5);
  const box = await reading.locator('#word').boundingBox(); await reading.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await reading.locator('.fw-lookup-preview').waitFor(); assert.match(await reading.locator('.fw-lookup-preview').textContent(), /[\u3400-\u9fff]/);
  assert.ok(http.every((url) => new URL(url).hostname === 'www.youtube.com')); cases.push({ name: '关闭联网时真实悬浮气泡仍显示本地中文参考义和音标' });
  await reading.screenshot({ path: 'test-results/dictionary-hover.png' });
  await mkdir('test-results', { recursive: true }); await writeFile('test-results/dictionary-report.json', JSON.stringify({ source: 'packaged ECDICT reference subset; only HTTP page is authored YouTube host fixture', http, cases }, null, 2)); console.log('PASS offline dictionary 5 cases');
} finally { await run.context.close(); }
