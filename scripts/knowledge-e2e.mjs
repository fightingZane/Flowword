import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { launchTestBrowser } from './test-browser.mjs';
const run = await launchTestBrowser(); const book = await run.context.newPage(); const cases = [];
// rpc 从可信扩展页面发送本地消息，type指定操作，payload只使用测试资料
async function rpc(type, payload = {}) { const response = await book.evaluate((message) => chrome.runtime.sendMessage(message), { type, ...payload }); assert.equal(response.ok, true, response.error); return response; }
try {
  await book.goto(`chrome-extension://${run.extensionId}/wordbook.html`);
  const saved = await rpc('FLOWWORD_BOOK_SAVE', { entry: { text: 'obscure', kind: 'word', translation: '生僻的', partOfSpeech: '形容词', examTags: [], tags: [], contexts: [] } });
  await rpc('FLOWWORD_REVIEW_GRADE', { id: saved.entry.id, grade: 'remember' });
  await rpc('FLOWWORD_BOOK_BATCH', { ids: [saved.entry.id], patch: { status: 'mastered' } });
  const before = (await rpc('FLOWWORD_BOOK_EXPORT')).backup.entries.find((entry) => entry.id === saved.entry.id);
  const fixture = await readFile('tests/fixtures/player.html', 'utf8'); const media = await readFile('tests/fixtures/test-video.webm');
  await run.context.route('https://www.youtube.com/**', (route) => {
    if (new URL(route.request().url()).pathname !== '/flowword-test-video.webm') return route.fulfill({ contentType: 'text/html', body: fixture });
    return route.fulfill({ contentType: 'video/webm', body: media });
  });
  await run.worker.evaluate(() => chrome.storage.local.set({ 'flowword.enabled.v1': true }));
  const page = await run.context.newPage(); await page.goto('https://www.youtube.com/watch?v=knowledge-fixture');
  await page.getByRole('button', { name: '暂停视频并捕获字幕', exact: true }).click();
  await page.locator('.fw-candidate').first().waitFor();
  if (await page.getByRole('button', { name: '展开更多表达', exact: true }).count()) await page.getByRole('button', { name: '展开更多表达', exact: true }).click();
  const obscure = page.getByLabel('词汇反馈 obscure', { exact: true }); await obscure.waitFor();
  await page.waitForFunction(() => { const rows = [...document.querySelector('flowword-ui').shadowRoot.querySelectorAll('.fw-candidate strong')].map((item) => item.textContent); return rows.at(-1) === 'obscure'; });
  const unknown = obscure.getByRole('button', { name: '不认识', exact: true });
  await unknown.evaluate((button) => button.dispatchEvent(new MouseEvent('click', { bubbles: true }))); assert.equal((await rpc('FLOWWORD_KNOWLEDGE_GET')).records.length, 0);
  await unknown.click(); await page.waitForFunction(() => document.querySelector('flowword-ui').shadowRoot.querySelector('.fw-candidate strong')?.textContent === 'obscure');
  assert.equal((await rpc('FLOWWORD_KNOWLEDGE_GET')).records[0].knowledge, 'unknown'); cases.push('已掌握后置，真实不认识反馈覆盖排序，合成点击不写入');
  await obscure.getByRole('button', { name: '认识', exact: true }).click(); await page.waitForFunction(() => [...document.querySelector('flowword-ui').shadowRoot.querySelectorAll('.fw-candidate strong')].at(-1)?.textContent === 'obscure');
  await obscure.getByRole('button', { name: '重置', exact: true }).click(); await page.waitForFunction(() => !document.querySelector('flowword-ui').shadowRoot.querySelector('[aria-label="词汇反馈 obscure"] button[aria-pressed=true]'));
  assert.equal((await rpc('FLOWWORD_KNOWLEDGE_GET')).records.length, 0);
  const after = (await rpc('FLOWWORD_BOOK_EXPORT')).backup.entries.find((entry) => entry.id === saved.entry.id); assert.deepEqual(after, before); cases.push('认识与重置持久生效，原收藏与复习计划逐字段保持不变');
  await page.close();
  await run.worker.evaluate(async () => {
    globalThis.knowledgeModelCalls = 0;
    globalThis.fetch = async (_url, init) => {
      globalThis.knowledgeModelCalls++; const body = JSON.parse(init.body); const translation = body.messages[0].content.includes('Translate ONLY');
      const output = translation ? { translation: '我偶然发现一条生僻的参考资料' } : { expressions: ['obscure', 'reference'].map((text) => ({ text, meaning: '用于验证反馈排序的模拟释义', partOfSpeech: '名词', kind: 'word', reason: '模拟语境用法' })) };
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }), { status: 200 });
    };
    const opened = indexedDB.open('flowword-provider', 1); await new Promise((resolve, reject) => { opened.onupgradeneeded = () => { opened.result.createObjectStore('config'); opened.result.createObjectStore('cache'); }; opened.onsuccess = resolve; opened.onerror = reject; });
    const db = opened.result; await new Promise((resolve) => { const tx = db.transaction('config', 'readwrite'); tx.objectStore('config').put({ mode: 'cloud', endpoint: 'https://api.mymemory.translated.net/knowledge-mock', model: 'fixture', apiKey: 'fixture-only', prefetch: false }, 'provider'); tx.oncomplete = resolve; }); db.close(); await chrome.storage.local.set({ 'flowword.onlineTranslation.v1': true });
  });
  const cloud = await run.context.newPage(); await cloud.goto('https://www.youtube.com/watch?v=knowledge-cloud'); await cloud.getByRole('button', { name: '暂停视频并捕获字幕', exact: true }).click();
  await cloud.waitForFunction(() => document.querySelector('flowword-ui')?.shadowRoot.querySelectorAll('.fw-context-expression').length === 2);
  assert.equal(await cloud.locator('.fw-context-expression strong').last().innerText(), 'obscure');
  const calls = await run.worker.evaluate(() => globalThis.knowledgeModelCalls);
  await cloud.getByLabel('词汇反馈 obscure', { exact: true }).getByRole('button', { name: '不认识', exact: true }).click();
  await cloud.waitForFunction(() => document.querySelector('flowword-ui')?.shadowRoot.querySelector('.fw-context-expression strong')?.textContent === 'obscure');
  assert.equal(await run.worker.evaluate(() => globalThis.knowledgeModelCalls), calls); cases.push('模拟云端表达同样按个人反馈重排，反馈不额外调用模型');
  await mkdir('test-results', { recursive: true }); await cloud.screenshot({ path: 'test-results/knowledge-feedback.png', fullPage: true });
  await writeFile('test-results/knowledge-report.json', JSON.stringify({ environment: 'isolated production extension; synthetic subtitles; local feedback and mocked cloud expressions; no live model request', cases }, null, 2)); console.log(`PASS knowledge ${cases.length} cases`);
} finally { await run.context.close(); }
