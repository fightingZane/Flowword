import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { launchTestBrowser } from './test-browser.mjs';
// makePdf 创建两页自编PDF，第一页有真实可选文本，第二页无文本，不使用用户文件
function makePdf() {
  const stream = 'BT /F1 18 Tf 50 750 Td (Local PDFs keep files on this device.) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 7 0 R >>', '<< /Length 0 >>\nstream\n\nendstream'];
  let body = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(body)); body += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'; });
  const xref = Buffer.byteLength(body); body += 'xref\n0 8\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) body += String(offset).padStart(10, '0') + ' 00000 n \n';
  body += 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF'; return Buffer.from(body);
}
const run = await launchTestBrowser(); const report = { environment: 'production extension, authored local two-page PDF, mock model; no PDF upload or live model', cases: [] };
try {
  await run.worker.evaluate(async () => {
    globalThis.pdfCalls = []; globalThis.fetch = async (_url, init) => { const body = JSON.parse(init.body); globalThis.pdfCalls.push(body); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(body.messages[0].content.includes('Analyze ONLY') ? { analysis: '主语是本地PDF，谓语是保留，宾语是文件' } : { translation: '本地PDF将文件保留在这台设备上' }) } }] })); };
    const open = indexedDB.open('flowword-provider', 1); await new Promise((done, reject) => { open.onupgradeneeded = () => { open.result.createObjectStore('config'); open.result.createObjectStore('cache'); }; open.onsuccess = done; open.onerror = reject; });
    await new Promise((done) => { const tx = open.result.transaction('config', 'readwrite'); tx.objectStore('config').put({ mode: 'cloud', endpoint: 'https://api.mymemory.translated.net/fixture', apiKey: 'mock-only', model: 'fixture', protocol: 'chat-completions' }, 'provider'); tx.oncomplete = done; }); open.result.close();
    await chrome.storage.local.set({ 'flowword.onlineTranslation.v1': true });
  });
  const page = await run.context.newPage(); await page.goto('chrome-extension://' + run.extensionId + '/pdf.html');
  await page.getByLabel('打开本地PDF').setInputFiles({ name: 'authored-learning.pdf', mimeType: 'application/pdf', buffer: makePdf() });
  await page.locator('.pdf-text').filter({ hasText: 'Local PDFs keep files on this device.' }).waitFor();
  assert.equal(await run.worker.evaluate(() => globalThis.pdfCalls.length), 0); report.cases.push('真实本地PDF提取可选英文，两页文件加载不调用模型');
  await page.locator('.pdf-text').click({ clickCount: 3 }); await page.getByLabel('PDF选文翻译').waitFor();
  assert.equal(await run.worker.evaluate(() => globalThis.pdfCalls.length), 0);
  await page.getByRole('button', { name: '翻译选文', exact: true }).click(); await page.locator('.pdf-translation').filter({ hasText: '本地PDF' }).waitFor();
  const sent = await run.worker.evaluate(() => globalThis.pdfCalls); assert.equal(sent.length, 1); assert(!JSON.stringify(sent).includes('authored-learning.pdf')); assert(!JSON.stringify(sent).includes('application/pdf')); report.cases.push('气泡显式翻译仅发送所选英文，不发送PDF文件或文件名');
  await page.getByRole('button', { name: '解析句子结构', exact: true }).click(); await page.getByText('主语是本地PDF，谓语是保留，宾语是文件').waitFor(); report.cases.push('句子结构固定任务与模拟结果在PDF气泡内展示');
  await page.getByRole('button', { name: '关闭', exact: true }).click(); await page.getByRole('button', { name: '下一页', exact: true }).click(); await page.getByText('本页无可选文字，扫描件请使用图片翻译').waitFor();
  assert.equal(await page.getByLabel('PDF选文翻译').count(), 0); report.cases.push('无文字页明确提示，切页清理旧选文与气泡');
  await page.setViewportSize({ width: 375, height: 720 }); assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); report.cases.push('375宽文字阅读页无横向页面溢出');
  await mkdir('test-results', { recursive: true }); await page.screenshot({ path: 'test-results/pdf-reading.png' });
} finally { await mkdir('test-results', { recursive: true }); await writeFile('test-results/pdf-reading-report.json', JSON.stringify(report, null, 2)); await run.context.close(); }
