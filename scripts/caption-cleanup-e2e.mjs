import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { launchTestBrowser } from './test-browser.mjs';

const run = await launchTestBrowser();
const fixture = await readFile('tests/fixtures/player.html', 'utf8');
const media = await readFile('tests/fixtures/test-video.webm');
const cases = [];
try {
  await run.worker.evaluate(() => chrome.storage.local.set({ 'flowword.enabled.v1': false, 'flowword.onlineTranslation.v1': false }));
  await run.context.route('https://www.youtube.com/**', (route) => route.fulfill(new URL(route.request().url()).pathname.endsWith('.webm') ? { contentType: 'video/webm', body: media } : { contentType: 'text/html', body: fixture }));
  const page = await run.context.newPage(); await page.goto('https://www.youtube.com/watch?v=caption-cleanup');
  await page.locator('video.html5-main-video').evaluate((video) => video.pause());
  await page.locator('.ytp-caption-window-container').evaluate((container) => {
    container.innerHTML = '<div class="caption-window"><span class="ytp-caption-segment">I just bought this entire <span class="ytp-caption-segment">grocery store--</span></span></div><div class="caption-window"><span class="ytp-caption-segment">I just bought this entire grocery store--</span></div><div style="display:none"><span class="ytp-caption-segment">Hidden text must not appear</span></div>';
  });
  await run.worker.evaluate(() => chrome.storage.local.set({ 'flowword.enabled.v1': true }));
  await page.getByRole('button', { name: '暂停视频并捕获字幕', exact: true }).click();
  await page.locator('.fw-sentence').waitFor();
  assert.equal(await page.locator('.fw-sentence').textContent(), 'I just bought this entire grocery store--');
  assert.equal(await page.locator('.fw-neighbor').count(), 0); cases.push('真实DOM双窗口与嵌套segment只采一次，隐藏字幕不进入原句，也不重复显示同文邻句');
  const style = await page.locator('.fw-sentence').evaluate((element) => ({ whiteSpace: getComputedStyle(element).whiteSpace, align: getComputedStyle(element).textAlign }));
  assert.equal(style.whiteSpace, 'normal'); assert.equal(style.align, 'left'); cases.push('原句正常折行，清除异常空白排版');
  await mkdir('test-results', { recursive: true }); await page.screenshot({ path: 'test-results/caption-cleanup.png' });
  await writeFile('test-results/caption-cleanup-report.json', JSON.stringify({ environment: 'production extension; authored duplicate caption DOM; no model calls', cases }, null, 2));
  console.log('PASS caption cleanup 2 cases');
} finally { await run.context.close(); }
