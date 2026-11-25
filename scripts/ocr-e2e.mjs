import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { launchTestBrowser } from './test-browser.mjs';

const temporaryBase = resolve('.cache/ocr-extension-tests'); await mkdir(temporaryBase, { recursive: true });
const extension = await mkdtemp(join(temporaryBase, 'run-')); await cp(resolve('.output/chrome-mv3'), extension, { recursive: true });
const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
manifest.permissions = [...new Set([...manifest.permissions, 'tabs'])]; manifest.host_permissions = [...new Set([...manifest.host_permissions, '<all_urls>'])];
await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest, null, 2));
const run = await launchTestBrowser({ browserOptions: { args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--autoplay-policy=no-user-gesture-required'] } });
await mkdir('test-results', { recursive: true });
const report = { realOcr: false, realCaptureVisibleTab: false, realTranslation: false, screenshotUploaded: false, testPermissionGrant: 'isolated copy only: tabs + <all_urls>; production manifest unchanged', nativeShortcutAndActiveTabGesture: 'not verified in headless browser; requires real installation acceptance', cases: [], errors: [], externalRequests: [] };
const source = 'A resilient system can recover quickly.';
let page;
try {
  await run.worker.evaluate(() => chrome.storage.local.set({ 'flowword.enabled.v1': true, 'flowword.onlineTranslation.v1': false, 'flowword.image.settings.v1': { enabled: true, autoTranslate: false } }));
  const settings = await run.context.newPage(); await settings.goto(`chrome-extension://${run.extensionId}/settings.html`);
  await settings.getByLabel('服务', { exact: true }).selectOption('mymemory'); await settings.getByRole('button', { name: '授权接口并保存' }).click(); await settings.getByText('配置已保存', { exact: false }).waitFor();
  await run.worker.evaluate(() => chrome.storage.local.set({ 'flowword.onlineTranslation.v1': false })); await settings.close();
  await run.context.route('https://www.youtube.com/**', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><title>Self-authored OCR fixture</title><style>body{margin:0;background:#fff;font:18px Arial}canvas{display:block}</style></head><body><canvas width="1100" height="230"></canvas><p>This page is self-authored test material</p><script>const canvas=document.querySelector('canvas');const drawing=canvas.getContext('2d');drawing.fillStyle='#fff';drawing.fillRect(0,0,1100,230);drawing.fillStyle='#111';drawing.font='40px Arial';drawing.fillText(${JSON.stringify(source)},30,85);drawing.fillText('Local images stay on this device.',30,155);</script></body></html>` }));
  page = await run.context.newPage(); page.on('pageerror', (error) => report.errors.push(error.message));
  run.context.on('request', (request) => { if (/^https?:/.test(request.url()) && new URL(request.url()).hostname !== 'www.youtube.com') report.externalRequests.push({ url: request.url(), method: request.method(), body: request.postData() }); });
  await page.goto('https://www.youtube.com/watch?v=ocr-owned-fixture'); await page.bringToFront();
  const firstLauncher = await run.context.newPage(); await firstLauncher.goto(`chrome-extension://${run.extensionId}/popup.html`); await page.bringToFront();
  const begun = await firstLauncher.evaluate(() => chrome.runtime.sendMessage({ type: 'FLOWWORD_IMAGE_START' }));
  assert.equal(begun?.ok, true, JSON.stringify(begun)); await page.getByRole('dialog', { name: '图片文字框选' }).waitFor();
  report.activation = 'extension-origin test request in explicitly preauthorized isolated production copy';
  const before = await page.getByRole('dialog', { name: '图片文字框选' }).count(); assert.equal(before, 1);
  await page.evaluate(() => { const overlay = document.querySelector('flowword-image-ui')?.shadowRoot?.querySelector('.fw-image-overlay'); overlay?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20, button: 0 })); overlay?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 1050, clientY: 210, button: 0 })); });
  assert.equal(await page.getByRole('dialog', { name: '图片文字框选' }).count(), 1);
  report.cases.push({ name: '网页合成pointer事件不能替用户发起截图', passed: true });
  await page.mouse.move(20, 25); await page.mouse.down(); await page.mouse.move(1070, 205, { steps: 10 }); await page.mouse.up();
  const area = page.getByLabel('已选择图片区域', { exact: true });
  const initialArea = await area.boundingBox(); assert.equal(await page.getByRole('textbox', { name: '图片识别文字' }).count(), 0);
  // dragControl 用真实鼠标拖动control，dx和dy为增量，所有调整在确认前完成
  async function dragControl(control, dx, dy) { const box = await control.boundingBox(); const x = box.x + box.width / 2; const y = box.y + box.height / 2; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 3 }); await page.mouse.up(); }
  await dragControl(area, 4, 3); await dragControl(area, -4, -3);
  for (const label of ['左上角', '上边', '右上角', '右边', '右下角', '下边', '左下角', '左边']) { const handle = page.getByRole('button', { name: '调整框选 ' + label, exact: true }); await dragControl(handle, 2, 2); await dragControl(handle, -2, -2); }
  const adjustedArea = await area.boundingBox(); for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(initialArea[key] - adjustedArea[key]) < 1, JSON.stringify(adjustedArea));
  assert.equal(await page.getByRole('textbox', { name: '图片识别文字' }).count(), 0);
  await page.screenshot({ path: 'test-results/ocr-selection-adjust.png' });
  report.cases.push({ name: '松手不识别，真实鼠标可移动及八方向缩放，Enter确认前不提交', passed: true });
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: '图片识别文字' }).waitFor({ timeout: 40000 });
  const recognized = await page.getByRole('textbox', { name: '图片识别文字' }).inputValue(); assert.ok(recognized.includes(source), recognized); assert.ok(recognized.includes('Local images stay on this device.'), recognized);
  report.realOcr = true; report.realCaptureVisibleTab = true;
  assert.equal(report.externalRequests.length, 0, JSON.stringify(report.externalRequests));
  report.cases.push({ name: '生产MV3截图裁剪与本地随包WASM真实识别自编图片，不访问CDN或翻译服务', passed: true, recognized });
  await run.context.route('https://api.mymemory.translated.net/**', (route) => {
    const query = new URL(route.request().url()).searchParams.get('q') ?? ''; assert.ok(query.length > 0); assert.ok(!query.includes('data:image')); assert.ok(!route.request().postData());
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ responseStatus: 200, responseData: { translatedText: '有韧性的系统能迅速恢复，本地图片留在本设备上' } }) });
  });
  await run.worker.evaluate(() => chrome.storage.local.set({ 'flowword.onlineTranslation.v1': true }));
  // 原气泡采用启动时配置，关闭后重新框选确保翻译授权变化由全新操作读取
  await page.getByRole('button', { name: '关闭图片翻译' }).click();
  const launcher = await run.context.newPage(); await launcher.goto(`chrome-extension://${run.extensionId}/popup.html`); await page.bringToFront();
  const started = await launcher.evaluate(() => chrome.runtime.sendMessage({ type: 'FLOWWORD_IMAGE_START' })); assert.equal(started?.ok, true, JSON.stringify(started));
  await page.getByRole('dialog', { name: '图片文字框选' }).waitFor(); await page.mouse.move(20, 25); await page.mouse.down(); await page.mouse.move(1070, 205, { steps: 10 }); await page.mouse.up();
  await page.getByRole('button', { name: '识别翻译', exact: true }).click();
  await page.getByRole('textbox', { name: '图片识别文字' }).waitFor({ timeout: 40000 }); await page.getByRole('button', { name: '翻译文字', exact: true }).click();
  await page.getByText('有韧性的系统能迅速恢复，本地图片留在本设备上', { exact: true }).waitFor();
  report.cases.push({ name: '真实本地OCR结果仅以文字调用mock翻译，气泡显示中文并保留可编辑原文', passed: true });
  await page.getByRole('button', { name: '收藏这段文字', exact: true }).click(); await page.getByRole('button', { name: '保存到单词本', exact: true }).click(); await page.getByRole('status').filter({ hasText: '已加入单词本' }).waitFor();
  const saved = await launcher.evaluate(() => chrome.runtime.sendMessage({ type: 'FLOWWORD_BOOK_QUERY', query: { search: 'resilient', offset: 0, limit: 20 } }));
  assert.equal(saved?.ok, true); assert.equal(saved.entries.length, 1); assert.equal(saved.entries[0].contexts[0].source.kind, 'web'); assert.equal(saved.entries[0].contexts[0].time, undefined); assert.ok(saved.entries[0].tags.includes('图片OCR'));
  report.cases.push({ name: '图片文字确认分类后真实入库为网页OCR来源，不伪造视频时间', passed: true });
  await page.getByRole('button', { name: '设置', exact: true }).click(); await page.frameLocator('iframe').getByRole('heading', { name: '图片翻译', exact: true }).waitFor();
  await page.frameLocator('iframe').getByText('启用图片框选翻译', { exact: true }).waitFor(); assert.ok((await page.locator('iframe').boundingBox()).height > 350);
  report.cases.push({ name: '图片设置在当前气泡内嵌打开', passed: true });
  await page.screenshot({ path: 'test-results/ocr-result.png' });
  await page.screenshot({ path: 'test-results/ocr-settings.png' });
  await page.getByRole('button', { name: '关闭图片翻译' }).click();
  await run.worker.evaluate(() => chrome.storage.local.set({ 'flowword.onlineTranslation.v1': false }));
  await page.locator('canvas').evaluate((canvas) => { const drawing = canvas.getContext('2d'); drawing.fillStyle = '#fff'; drawing.fillRect(0, 0, canvas.width, canvas.height); drawing.fillStyle = '#111'; drawing.font = '48px Arial'; drawing.fillText('resilient', 50, 85); });
  await page.bringToFront(); assert.equal((await launcher.evaluate(() => chrome.runtime.sendMessage({ type: 'FLOWWORD_IMAGE_START' }))).ok, true);
  await page.getByRole('dialog', { name: '图片文字框选' }).waitFor(); await page.mouse.move(35, 30); await page.mouse.down(); await page.mouse.move(260, 100, { steps: 5 }); await page.mouse.up(); await page.getByRole('button', { name: '识别翻译', exact: true }).click();
  await page.getByRole('textbox', { name: '图片识别文字' }).waitFor({ timeout: 40000 }); assert.equal((await page.getByRole('textbox', { name: '图片识别文字' }).inputValue()).trim().toLowerCase(), 'resilient');
  report.cases.push({ name: '小区域单个英文单词真实本地OCR可识别', passed: true });
  await page.getByRole('button', { name: '关闭图片翻译' }).click(); await page.bringToFront(); assert.equal((await launcher.evaluate(() => chrome.runtime.sendMessage({ type: 'FLOWWORD_IMAGE_START' }))).ok, true);
  await page.getByRole('dialog', { name: '图片文字框选' }).waitFor(); await page.mouse.move(35, 30); await page.mouse.down(); await page.mouse.move(260, 100); await page.mouse.up(); await page.getByRole('button', { name: '重新框选', exact: true }).click(); assert.equal(await area.count(), 0); await page.keyboard.press('Escape'); assert.equal(await page.getByRole('dialog', { name: '图片文字框选' }).count(), 0);
  report.cases.push({ name: '可重选及Esc取消而不执行识别', passed: true });
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.errors.push(error.stack || String(error));
  if (page) { report.visible = await page.locator('flowword-image-ui').evaluate((host) => host.shadowRoot?.querySelector('section')?.textContent ?? '').catch(() => null); await mkdir('test-results', { recursive: true }); await page.screenshot({ path: 'test-results/ocr-failure.png' }).catch(() => {}); }
  console.error(error); process.exitCode = 1;
} finally {
  report.passed = report.errors.length === 0; await mkdir('test-results', { recursive: true }); await writeFile('test-results/ocr-report.json', JSON.stringify(report, null, 2)); await run.context.close();
  const target = await realpath(extension); assert.match(relative(temporaryBase, target), /^run-[^\\/]+$/); await rm(target, { recursive: true, force: true });
}
