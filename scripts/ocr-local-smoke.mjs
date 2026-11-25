import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createWorker } from 'tesseract.js';
import { prepareOcrAssets } from './prepare-ocr-assets.mjs';

process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.cache/ms-playwright');
const { chromium } = await import('playwright');
await prepareOcrAssets();
const directory = resolve('.cache/ocr-validation'); await mkdir(directory, { recursive: true });
const browser = await chromium.launch({ channel: 'chromium', headless: true });
let worker;
try {
  const page = await browser.newPage();
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 1100; canvas.height = 210;
    const drawing = canvas.getContext('2d'); drawing.fillStyle = '#fff'; drawing.fillRect(0, 0, canvas.width, canvas.height);
    drawing.fillStyle = '#111'; drawing.font = '40px Arial'; drawing.fillText('A resilient system can recover quickly.', 28, 75);
    drawing.fillText('Local images stay on this device.', 28, 145); return canvas.toDataURL('image/png');
  });
  const path = resolve(directory, 'self-authored-english.png'); await writeFile(path, Buffer.from(image.split(',')[1], 'base64'));
  worker = await createWorker('eng', 1, { langPath: resolve('public/ocr'), cacheMethod: 'none' });
  const result = await worker.recognize(path); const text = result.data.text.replace(/\s+/g, ' ').trim();
  assert.ok(text.includes('A resilient system can recover quickly.'), text); assert.ok(text.includes('Local images stay on this device.'), text);
  const report = { passed: true, realOcr: true, realTranslation: false, selfAuthoredImage: path, engine: 'Tesseract.js 7.0.0', trainedData: 'packaged eng best_int', text, confidence: result.data.confidence, screenshotUploaded: false };
  await writeFile(resolve(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report));
} finally { await worker?.terminate(); await browser.close(); }
