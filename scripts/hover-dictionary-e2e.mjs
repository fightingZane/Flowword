import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { launchTestBrowser } from './test-browser.mjs';
const run = await launchTestBrowser(); const cases = []; const page = await run.context.newPage(); page.setDefaultTimeout(12000);
// hover 将真实鼠标移到id内文字中心，先离开旧气泡，避免合成事件参与查词
async function hover(id) { await page.mouse.move(5, 5); const box = await page.locator(id).boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); }
// patch 只修改本地文字设置value，模拟跨设置入口即时同步，不向服务发送请求
async function patch(value) { await run.worker.evaluate(async (value) => { const key = 'flowword.selection.v1'; const old = (await chrome.storage.local.get(key))[key]; await chrome.storage.local.set({ [key]: { ...old, ...value } }); }, value); await page.waitForTimeout(180); }
const bubble = page.getByRole('dialog', { name: 'FlowWord 悬浮查词' });
try {
  await run.context.route('https://www.youtube.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<style>body{padding:45px;font:26px/2 system-ui}span{display:inline-block}p{margin:10px}</style><p><span id="a">their</span></p><p><span id="b">resilient</span></p><p><span id="c">zzzzunknownzzzz</span></p><input id="password" type="password" value="privateWord"><p contenteditable="true" id="edit">privateEditableWord</p><p style="opacity:0" id="hidden">privateHiddenWord</p>' }));
  await run.worker.evaluate(() => { globalThis.hoverModelCalls = 0; globalThis.fetch = async () => { globalThis.hoverModelCalls++; throw new Error('Hover must not call any model'); }; return chrome.storage.local.set({ 'flowword.enabled.v1': true, 'flowword.onlineTranslation.v1': true, 'flowword.selection.v1': { enabled: true, hoverEnabled: false, autoTranslate: false, fixedAutoTranslate: false, theme: 'dark', fontSize: 18 } }); });
  await page.goto('https://www.youtube.com/owned-hover-dictionary'); await hover('#a'); await page.waitForTimeout(400); assert.equal(await bubble.count(), 0); cases.push('悬浮默认关闭');
  await patch({ hoverEnabled: true }); await hover('#a'); await bubble.locator('.fw-lookup-preview').waitFor(); assert.match(await bubble.textContent(), /他们的/); assert.equal(await bubble.getByText('AI 生成例句', { exact: true }).count(), 0); cases.push('真实悬浮只展示本地释义音标和发音，不调用模型');
  const first = await bubble.boundingBox(); assert.equal(Math.round(first.x), 838); assert.equal(Math.round(first.width), 430); assert.equal(Math.round(first.height), 520);
  await hover('#b'); await bubble.locator('.fw-lookup-preview').filter({ hasText: '弹回' }).waitFor(); const second = await bubble.boundingBox(); assert.equal(second.x, first.x); assert.equal(second.y, first.y); cases.push('默认固定右上，不随单词左右位置跳边');
  await page.keyboard.press('Escape'); await hover('#c'); await bubble.getByRole('alert').filter({ hasText: '不会自动请求大模型' }).waitFor(); assert.equal(await run.worker.evaluate(() => globalThis.hoverModelCalls), 0); cases.push('词典未收录时明确提示，禁止自动转大模型');
  await page.keyboard.press('Escape'); await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 90, clientY: 90 }))); await page.waitForTimeout(300); assert.equal(await bubble.count(), 0); cases.push('网页合成指针不能触发查词');
  for (const id of ['#password', '#edit', '#hidden']) { await hover(id); await page.waitForTimeout(300); assert.equal(await bubble.count(), 0); } cases.push('编辑区、密码及透明文本仍不取词');
  const settings = await run.context.newPage(); await settings.goto('chrome-extension://' + run.extensionId + '/settings.html?view=selection');
  await settings.getByLabel('悬浮查词位置', { exact: true }).selectOption('bottom-left');
  await settings.getByLabel('悬浮查词宽度', { exact: true }).focus(); await settings.keyboard.press('Home'); for (let i = 0; i < 6; i++) await settings.keyboard.press('ArrowRight');
  await settings.getByLabel('悬浮查词高度', { exact: true }).focus(); await settings.keyboard.press('Home'); for (let i = 0; i < 8; i++) await settings.keyboard.press('ArrowRight');
  await settings.waitForTimeout(400); await page.bringToFront(); await hover('#b'); await bubble.locator('.fw-lookup-preview').waitFor(); const configured = await bubble.boundingBox(); assert.equal(Math.round(configured.x), 12); assert.equal(Math.round(configured.width), 360); assert.equal(Math.round(configured.height), 340); assert.equal(Math.round(configured.y), 448); cases.push('真实设置UI保存左下位置和独立宽高，气泡即时采用');
  await settings.reload(); await settings.getByLabel('悬浮查词位置', { exact: true }).waitFor(); assert.equal(await settings.getByLabel('悬浮查词位置', { exact: true }).inputValue(), 'bottom-left'); assert.equal(await settings.getByLabel('悬浮查词宽度', { exact: true }).inputValue(), '360'); cases.push('重载后位置与尺寸配置保留');
  await settings.getByLabel('悬浮查词位置', { exact: true }).selectOption('custom'); await settings.waitForTimeout(300); await page.bringToFront(); await hover('#b'); await bubble.locator('.fw-lookup-preview').waitFor(); const custom = await bubble.boundingBox(); assert.equal(Math.round(custom.x), 908); assert.equal(Math.round(custom.y), 12); cases.push('自定义位置百分比按保存值定位');
  await mkdir('test-results', { recursive: true }); await page.screenshot({ path: 'test-results/hover-dictionary-wide.png' });
  await page.setViewportSize({ width: 375, height: 720 }); await hover('#b'); await bubble.locator('.fw-lookup-preview').waitFor(); const narrow = await bubble.boundingBox(); assert.ok(narrow.x >= 0 && narrow.x + narrow.width <= 375 && narrow.y >= 0 && narrow.y + narrow.height <= 720); cases.push('窄屏临时限位，不覆盖保存尺寸'); await page.screenshot({ path: 'test-results/hover-dictionary-narrow.png' });
  await patch({ enabled: false }); await hover('#a'); await bubble.locator('.fw-lookup-preview').waitFor(); assert.equal(await run.worker.evaluate(() => globalThis.hoverModelCalls), 0); cases.push('关闭划词时悬浮仍可独立使用，全部场景模型请求为零');
  console.log('PASS hover dictionary ' + cases.length + ' cases');
} finally { await mkdir('test-results', { recursive: true }); await writeFile('test-results/hover-dictionary-report.json', JSON.stringify({ environment: 'production MV3; actual packaged dictionary; authored HTML; model fetch trap; no paid API', cases }, null, 2)); await run.context.close(); }
