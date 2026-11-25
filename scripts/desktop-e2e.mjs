import assert from 'node:assert/strict';
import { _electron } from 'playwright';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
const media = await readFile('tests/fixtures/test-video.webm');
const server = createServer((request, response) => {
  if (request.url === '/media.webm') { response.writeHead(200, {'Content-Type':'video/webm'}); response.end(media); return; }
  response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<!doctype html><title>Owned English fixture</title><body style="padding:70px;font:26px sans-serif"><p id="english">Learning English builds resilient thinking</p>' + (request.url === '/video' ? '<video style="width:640px;height:360px" controls muted src="/media.webm"></video>' : '') + '</body>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
// authoredPdf 创建单页自编PDF，无用户文件，用于验证随包worker的真实文字提取
function authoredPdf() {
  const stream='BT /F1 18 Tf 50 750 Td (Desktop learning stays local.) Tj ET'; const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let result='%PDF-1.4\n'; const offsets=[0]; objects.forEach((object,index)=>{offsets.push(Buffer.byteLength(result));result+=`${index+1} 0 obj\n${object}\nendobj\n`;}); const start=Buffer.byteLength(result); result+='xref\n0 6\n0000000000 65535 f \n'; offsets.slice(1).forEach((offset)=>{result+=`${String(offset).padStart(10,'0')} 00000 n \n`;}); return Buffer.from(result+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
}
const env = { ...process.env, FLOWWORD_DESKTOP_DATA: new URL('../.local/desktop-test-' + Date.now(), import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1') }; delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ ...(process.env.FLOWWORD_DESKTOP_EXE ? {executablePath:process.env.FLOWWORD_DESKTOP_EXE,args:[]} : {args:['desktop']}), env }); const cases = [];
try {
  await app.firstWindow();
  if (!app.windows().some((page) => page.url().includes('mode=home'))) await app.waitForEvent('window', { predicate: (page) => page.url().includes('mode=home') });
  const home = app.windows().find((page) => page.url().includes('mode=home'));
  assert.ok(home); await home.getByPlaceholder('查找单词或词组').waitFor();
  const native = await app.evaluate(({ BrowserWindow, globalShortcut }) => ({ hotkey: globalShortcut.isRegistered('Control+Alt+F9'), ball: BrowserWindow.getAllWindows().filter((win) => win.webContents.getURL().includes('mode=ball')).map((win) => ({ top: win.isAlwaysOnTop(), size: win.getSize() })) }));
  assert.equal(native.hotkey, true); assert.equal(native.ball.length, 1); assert.equal(native.ball[0].top, true); cases.push('独立桌面启动、常驻球置顶、系统快捷键实际注册');
  const unsafeShortcut=await home.evaluate(async()=>{try{await window.flowwordDesktop.invoke('shortcut',{action:'repeat-sentence',shortcut:'A'});return false;}catch{return true;}});assert.equal(unsafeShortcut,true);assert.equal(await app.evaluate(({globalShortcut})=>globalShortcut.isRegistered('Control+Alt+F7')&&globalShortcut.isRegistered('Control+Alt+F8')),true);cases.push('三个系统快捷键独立注册，拒绝普通字母键且保留原组合');
  await home.getByPlaceholder('查找单词或词组').fill('resilient'); await home.getByRole('button', { name: '查词', exact: true }).click();
  await home.locator('.meaning').filter({ hasText: /[\u3400-\u9fff]/ }).waitFor(); cases.push('真实随包离线词典读取中文释义');
  await home.getByRole('button', { name: '单词本与复习' }).click();
  const book = await app.waitForEvent('window'); await book.waitForLoadState(); await book.getByText('全部收藏', { exact: true }).first().waitFor();
  assert.equal(await book.getByRole('alert').count(), 0); cases.push('桌面共享词本服务与完整词本界面挂载');
  await home.getByRole('button', { name: '收藏查词结果' }).click(); await home.getByRole('button', { name: '保存到单词本' }).click();
  await home.getByRole('status').filter({ hasText: '已加入单词本' }).waitFor(); await book.bringToFront(); await book.locator('.book-card h2').filter({ hasText: 'resilient' }).waitFor({state:'attached'});
  await book.locator('.book-card h2').filter({ hasText: 'resilient' }).waitFor(); cases.push('离线释义收藏、跨窗口通知、真实IndexedDB读取');
  const ocr = await home.evaluate(async () => { const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 160; const ctx = canvas.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 720, 160); ctx.fillStyle = 'black'; ctx.font = '48px Arial'; ctx.fillText('Learning English every day', 25, 95); return window.flowwordDesktop.invoke('ocr', canvas.toDataURL()); });
  assert.match(ocr, /Learning English every day/i); await home.getByRole('textbox', { name: '识别文字' }).filter({ hasText: /./ }).count(); assert.match(await home.getByRole('textbox', { name: '识别文字' }).inputValue(), /Learning English/);
  const ocrSecond = await home.evaluate(async () => { const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 160; const ctx = canvas.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 720, 160); ctx.fillStyle = 'black'; ctx.font = '48px Arial'; ctx.fillText('Resilient minds grow fast', 25, 95); return window.flowwordDesktop.invoke('ocr', canvas.toDataURL()); });
  assert.match(ocrSecond, /Resilient minds grow fast/i); cases.push('本机OCR首次与连续复用识别自制图片，结果自动回填主面板');
  const rejected = await home.evaluate(async () => { try { await window.flowwordDesktop.invoke('not-allowed'); return false; } catch { return true; } }); assert.equal(rejected, true); cases.push('预载接口拒绝未知命令');
  await home.getByRole('button', { name: '配置', exact: true }).click(); const config = await app.waitForEvent('window'); await config.waitForLoadState(); await config.getByRole('button', { name: '保存快捷键' }).click(); await config.getByRole('status').filter({ hasText: '已注册' }).waitFor(); cases.push('小配置窗口可保存实际快捷键');
  await home.getByRole('textbox', { name: '学习网页' }).fill('http://127.0.0.1:' + server.address().port); const opened = app.waitForEvent('window'); await home.getByRole('button', { name: '打开学习网页' }).click(); const reading = await opened; const errors = []; reading.on('pageerror', (error) => errors.push(error.message)); await reading.waitForLoadState();
  await reading.locator('flowword-selection-ui').waitFor({state:'attached'});
  const rect = await reading.locator('#english').boundingBox(); await reading.mouse.move(rect.x + 2, rect.y + 15); await reading.mouse.down(); await reading.mouse.move(rect.x + 250, rect.y + 15, { steps: 12 }); await reading.mouse.up();
  await reading.getByRole('button', { name: '翻译', exact: true }).first().waitFor();
  await reading.getByRole('button', { name: '划词更多操作', exact: true }).click();
  await reading.getByRole('menuitem', { name: '固定划词框', exact: true }).click();
  await reading.waitForTimeout(180);
  const savedLayout = await home.evaluate(async () => (await window.flowwordDesktop.invoke('storage:get'))['flowword.selectionLayout.v1']);
  assert.equal(savedLayout?.fixed, true);
  assert.deepEqual(errors, []); cases.push('内置浏览器独立加载网页、原划词组件与固定布局持久化实际运行');
  assert.equal(await reading.evaluate(() => typeof window.flowwordDesktop), 'undefined'); assert.equal(await reading.evaluate(() => typeof window.require), 'undefined'); cases.push('远程网页无法读取桌面特权API或Node');
  await home.getByRole('textbox', { name: '学习网页' }).fill('http://127.0.0.1:' + server.address().port + '/video'); const videoOpened = app.waitForEvent('window'); await home.getByRole('button', { name: '打开学习网页' }).click(); const videoPage = await videoOpened; await videoPage.waitForLoadState(); await videoPage.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
  await videoPage.evaluate(() => { const video = document.querySelector('video'); const track = video.addTextTrack('captions','English','en'); track.addCue(new VTTCue(0, 3, 'Learning English builds resilient thinking.')); track.mode='showing'; video.currentTime=.1; });
  await videoPage.getByRole('button', {name:'暂停视频并捕获字幕'}).click(); await videoPage.getByRole('dialog', {name:'FlowWord 字幕面板'}).waitFor(); await videoPage.locator('.fw-sentence').filter({hasText:'Learning English'}).waitFor(); cases.push('真实WebM与英文TextTrack、原视频捕获及字幕面板在EXE中运行');
  await videoPage.getByRole('button',{name:'重听这一句 ↻',exact:true}).click(); await videoPage.waitForFunction(()=>{const video=document.querySelector('video');return video.paused && video.currentTime>=2.95;}); cases.push('桌面视频重听在真实字幕结束处暂停');
  await videoPage.evaluate(()=>{const video=document.querySelector('video');window.desktopLoops=0;let previous=video.currentTime;video.addEventListener('timeupdate',()=>{if(previous>2.7 && video.currentTime<.4)window.desktopLoops++;previous=video.currentTime;});}); await videoPage.getByLabel('精听速度',{exact:true}).selectOption('0.8'); await videoPage.getByRole('button',{name:'循环精听',exact:true}).click(); await videoPage.waitForFunction(()=>document.querySelector('video').playbackRate===.8 && window.desktopLoops>=2); await videoPage.getByRole('button',{name:'停止精听',exact:true}).click(); cases.push('桌面精听按0.8倍速实际循环并可停止');
  await book.getByRole('button',{name:'复习',exact:true}).click(); await book.getByRole('button',{name:'查看中文答案'}).click(); await book.getByRole('button',{name:'记住了',exact:true}).click(); await book.getByText('本次完成 1 条',{exact:true}).waitFor(); cases.push('真实词卡揭示中文并评分，复习计划持久化');
  await book.getByRole('button',{name:'词本',exact:true}).click();await mkdir('test-results',{recursive:true});const backupPath=resolve('test-results/desktop-backup-'+Date.now()+'.json');await app.evaluate(({session},output)=>{globalThis.desktopBackupDone=new Promise((done)=>session.defaultSession.once('will-download',(_event,item)=>{item.setSavePath(output);item.once('done',(_event,state)=>done(state));}));},backupPath);await book.getByRole('button',{name:'导出单词本',exact:true}).click();assert.equal(await app.evaluate(()=>globalThis.desktopBackupDone),'completed');const backupText=await readFile(backupPath,'utf8');assert.match(backupText,/resilient/);assert.ok(!backupText.includes('not-a-real-key'));await book.locator('input[type=file]').setInputFiles(backupPath);await book.getByRole('status').filter({hasText:'已导入'}).waitFor();cases.push('真实桌面文件下载导出与备份导入，不包含模型密钥');
  await app.evaluate(({session}) => session.defaultSession.protocol.handle('https', (request) => new URL(request.url).hostname === 'model.fixture.test' ? new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({translation:'每天坚持学习英语'})}}]}),{headers:{'Content-Type':'application/json'}}) : new Response('Blocked test host',{status:403})));
  await config.getByLabel('HTTPS 接口完整地址',{exact:true}).fill('https://model.fixture.test/chat/completions'); await config.getByLabel('模型名称',{exact:true}).fill('owned-fixture'); await config.getByLabel('API Key',{exact:true}).fill('not-a-real-key'); await config.getByRole('button',{name:'授权接口并保存',exact:true}).click(); await config.getByRole('status').filter({hasText:'配置已保存'}).waitFor();
  await home.getByRole('button',{name:'翻译文字',exact:true}).click(); await home.getByRole('status').filter({hasText:'每天坚持学习英语'}).waitFor(); cases.push('模型配置授权、跨窗口配置读取、主进程网络转发及译文解析通过受控模型响应验证');
  const denied = await home.evaluate(async () => {try {await window.flowwordDesktop.invoke('network:fetch',{url:'https://not-authorized.fixture.test',id:'denied'});return false;} catch {return true;}}); assert.equal(denied,true); cases.push('未授权模型域名请求在发送前被拒绝');
  const metricsCheck = await home.evaluate(async () => {
    const before = await window.flowwordDesktop.invoke('storage:get');
    const hasMetrics = Array.isArray(before['flowword.requestMetrics.v1']) && before['flowword.requestMetrics.v1'].length > 0;
    await window.flowwordDesktop.invoke('storage:remove', 'flowword.requestMetrics.v1');
    const after = await window.flowwordDesktop.invoke('storage:get');
    let blockedAuthRemove = false;
    try { await window.flowwordDesktop.invoke('storage:remove', 'authorizedOrigins'); } catch { blockedAuthRemove = true; }
    return { hasMetrics, cleared: !('flowword.requestMetrics.v1' in after), blockedAuthRemove, authPreserved: Array.isArray(after.authorizedOrigins) && after.authorizedOrigins.includes('https://model.fixture.test') };
  });
  assert.deepEqual(metricsCheck, { hasMetrics: true, cleared: true, blockedAuthRemove: true, authPreserved: true }); cases.push('桌面请求统计可清理，storage:remove 拒绝删除授权域名');
  await home.evaluate(() => window.flowwordDesktop.invoke('storage:set', { 'flowword.selection.v1': { enabled: true, hoverEnabled: true, autoTranslate: false, fixedAutoTranslate: false, theme: 'dark', fontSize: 18 } }));
  await reading.bringToFront(); await reading.keyboard.press('Escape'); await reading.mouse.click(5, 5); await reading.waitForTimeout(250);
  const hoverPoint = await reading.locator('#english').evaluate((element) => { const node = element.firstChild; const start = node.textContent.indexOf('resilient'); const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + 'resilient'.length); const box = range.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; });
  await reading.mouse.move(hoverPoint.x, hoverPoint.y);
  const hoverBubble = reading.getByRole('dialog', { name: 'FlowWord 悬浮查词' });
  await hoverBubble.locator('.fw-lookup-preview').filter({ hasText: /弹回|恢复/ }).waitFor();
  assert.match(await hoverBubble.textContent(), /不会自动请求模型/); cases.push('桌面内置浏览器悬浮查词展示离线词典与准确离线提示');
  await home.bringToFront();
  const screenshotOpened = app.waitForEvent('window'); await home.getByRole('button',{name:'框选识别',exact:true}).click(); const capture = await screenshotOpened; await capture.waitForLoadState(); await capture.waitForFunction(() => document.querySelector('.capture')?.style.backgroundImage.includes('data:image/png'));
  await capture.evaluate(()=>{window.pointerLog=[];for(const name of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture','dragstart'])addEventListener(name,(e)=>window.pointerLog.push([name,e.clientX,e.clientY,e.buttons,e.target.className]),true);});await capture.mouse.move(100,100);await capture.mouse.down();await capture.mouse.move(300,230,{steps:8});await capture.mouse.up();assert.equal(await capture.locator('.capture-handle').count(),8);const selected=await capture.locator('.selection').boundingBox();const handle=await capture.locator('.capture-se').boundingBox();await capture.mouse.move(handle.x+6,handle.y+6);await capture.mouse.down();await capture.mouse.move(handle.x+46,handle.y+46,{steps:8});await capture.mouse.up();await capture.waitForFunction(()=>{const r=document.querySelector('.selection').getBoundingClientRect();return r.width>=235&&r.height>=165;},{},{timeout:2000}).catch(async(error)=>{console.log(await capture.evaluate(()=>window.pointerLog));throw error;});const resized=await capture.locator('.selection').boundingBox();assert.ok(resized.width>selected.width+30&&resized.height>selected.height+30,JSON.stringify({selected,handle,resized}));cases.push('桌面框选八方向手柄和真实指针缩放');
  const captureClosed=capture.waitForEvent('close'); await capture.keyboard.press('Escape').catch((error)=>{if(!capture.isClosed())throw error;}); await captureClosed; cases.push('实际桌面捕获进入框选层，Esc取消并释放截图');
  const pdfOpened=app.waitForEvent('window'); await home.getByRole('button',{name:'本地PDF阅读',exact:true}).click(); const pdf=await pdfOpened; await pdf.waitForLoadState(); await pdf.getByLabel('打开本地PDF').setInputFiles({name:'owned-desktop.pdf',mimeType:'application/pdf',buffer:authoredPdf()}); await pdf.locator('.pdf-text').filter({hasText:'Desktop learning stays local.'}).waitFor(); cases.push('独立PDF窗口和随包PDF worker实际解析自编文件');
  await mkdir('test-results', { recursive: true }); await home.screenshot({ path: 'test-results/desktop-home.png' });
  await writeFile('test-results/desktop-report.json', JSON.stringify({ executable:process.env.FLOWWORD_DESKTOP_EXE||'development Electron',cases, limits: ['尚未验证真实系统按键触发', '本轮不表示完整功能迁移完成'] }, null, 2)); console.log('PASS desktop', cases.length);
} finally { await app.close(); await new Promise((resolve) => server.close(resolve)); }
