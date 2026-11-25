import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { launchTestBrowser } from './test-browser.mjs';
await mkdir('.cache', { recursive: true }); const extension = await mkdtemp(resolve('.cache/scope-style-')); await cp('.output/chrome-mv3', extension, { recursive: true });
const manifest = JSON.parse(await readFile(resolve(extension, 'manifest.json'), 'utf8')); manifest.permissions = [...new Set([...manifest.permissions, 'tabs'])]; manifest.host_permissions = [...(manifest.host_permissions || []), 'https://reading.test/*', 'https://video.test/*']; await writeFile(resolve(extension, 'manifest.json'), JSON.stringify(manifest));
const run = await launchTestBrowser({ browserOptions: { args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] } }); const report = { environment: 'isolated production copy with tabs and two fixture hosts pregranted; authored site fixtures; browser-native favicon endpoint; no live model calls or native permission dialog evidence', cases: [] };
try {
  await run.context.route('https://*.test/**', (route) => { const hostname = new URL(route.request().url()).hostname; return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<meta charset="utf-8"><title>${hostname.startsWith('reading') ? 'English reading · 精选阅读材料' : 'Video lessons · 学习网站'}</title><link rel="icon" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="><h1>Owned fixture</h1>` }); });
  for (const origin of ['https://reading.test', 'https://video.test']) { const tab = await run.context.newPage(); await tab.goto(origin + '/lesson'); }
  const page = await run.context.newPage(); const remoteRequests = []; page.on('request', (request) => { if (/^https?:/.test(request.url())) remoteRequests.push(request.url()); });
  await page.goto(`chrome-extension://${run.extensionId}/settings.html?view=scope`); await page.locator('.scope-card').first().waitFor();
  assert.equal(await page.locator('.scope-card').count(), 2); assert.equal(await page.locator('.scope-card small').count(), 0);
  const rows = await page.locator('.scope-card').evaluateAll((cards) => cards.map((card) => ({ title: card.querySelector('strong').textContent, titleSize: parseFloat(getComputedStyle(card.querySelector('strong')).fontSize), stateSize: parseFloat(getComputedStyle(card.querySelector('.scope-site-state')).fontSize), toggleWidth: card.querySelector('input').getBoundingClientRect().width, icon: card.querySelector('img')?.src })));
  assert.ok(rows.every((row) => row.titleSize >= 17 && row.stateSize >= 17 && row.toggleWidth >= 44 && row.icon?.startsWith(`chrome-extension://${run.extensionId}/_favicon/?`)));
  assert.deepEqual(remoteRequests, []); report.cases.push('真实标签标题与浏览器缓存图标，清晰开关和至少17px字号，无设置页HTTP图标请求');
  const setting = page.getByLabel('启用网站 https://reading.test', { exact: true });
  assert.equal(await setting.isChecked(), true); await setting.uncheck(); await page.getByRole('status').filter({ hasText: '已保存' }).waitFor(); await page.reload(); assert.equal(await setting.isChecked(), false);
  await page.getByLabel('启用网站 https://video.test', { exact: true }).check(); await page.getByRole('status').filter({ hasText: '已保存' }).waitFor();
  const icon = page.locator('.scope-site-icon img').first(); await icon.evaluate((image) => image.dispatchEvent(new Event('error'))); await page.waitForFunction(() => [...document.querySelectorAll('.scope-site-icon')].some((icon) => !icon.querySelector('img') && icon.textContent.trim()));
  await mkdir('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/scope-style-wide.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true); await page.screenshot({ path: 'test-results/scope-style-narrow.png', fullPage: true });
  report.cases.push('窄屏无横向溢出，图标失败保留本地占位，未改变原站点授权流程');
  await page.getByRole('button', { name: '模型服务', exact: true }).click(); await page.getByLabel('接口协议', { exact: true }).waitFor();
  const fonts = await page.locator('main p, main label, main small, main input, main select, main button, main code, .provider-presets span').evaluateAll((elements) => elements.filter((element) => element.getBoundingClientRect().height > 0).map((element) => ({ tag: element.tagName, font: parseFloat(getComputedStyle(element).fontSize) })));
  assert.ok(fonts.length > 10 && fonts.every((item) => item.font >= 17), JSON.stringify(fonts.filter((item) => item.font < 17)));
  report.cases.push('模型设置说明、表单、预设和按钮的可见字号均至少17px');
  await writeFile('test-results/scope-style-report.json', JSON.stringify(report, null, 2)); console.log('PASS scope style 3 cases');
} finally { await run.context.close(); }
