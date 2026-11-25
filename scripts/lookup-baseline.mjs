import { mkdir, writeFile } from 'node:fs/promises';
import { launchTestBrowser } from './test-browser.mjs';
const run = await launchTestBrowser(); const page = await run.context.newPage(); const measurements = [];
try {
  await page.goto(`chrome-extension://${run.extensionId}/wordbook.html`);
  await page.evaluate(() => chrome.runtime.sendMessage({ type: 'FLOWWORD_BOOK_QUERY', query: { limit: 1 } }));
  for (const count of [1000, 10000, 50000]) {
    await page.evaluate((size) => new Promise((resolve, reject) => {
      const open = indexedDB.open('flowword-archive'); open.onsuccess = () => {
        const db = open.result; const tx = db.transaction(['captures', 'occurrences'], 'readwrite'); const captures = tx.objectStore('captures'); const occurrences = tx.objectStore('occurrences'); captures.clear(); occurrences.clear();
        for (let index = 0; index < size; index++) { const match = index % 100 === 0; captures.put({ id: `capture-${index}`, sentence: match ? `We take for granted lesson ${index}.` : `A familiar learning sentence number ${index}.`, url: 'https://example.test/reading', source: { kind: 'web' } }); occurrences.put({ id: `occurrence-${index}`, captureId: `capture-${index}`, entryId: 'word:fixture', translation: '测试' }); }
        tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => reject(tx.error);
      }; open.onerror = () => reject(open.error);
    }), count);
    const samples = [];
    for (let repeat = 0; repeat < 3; repeat++) {
      const result = await page.evaluate(async () => { const start = performance.now(); const result = await chrome.runtime.sendMessage({ type: 'FLOWWORD_LOOKUP_LOCAL', text: 'take for granted' }); return { elapsedMs: performance.now() - start, total: result.total, displayed: result.matches?.length, ok: result.ok }; });
      if (!result.ok || result.total !== count / 100) throw new Error('基线语境计数错误'); samples.push(result.elapsedMs);
    }
    const row = { captures: count, matches: count / 100, samplesMs: samples.map((value) => Math.round(value)), medianMs: Math.round([...samples].sort((a, b) => a - b)[1]) }; measurements.push(row); console.log(JSON.stringify(row));
  }
  await mkdir('test-results', { recursive: true }); await writeFile('test-results/lookup-baseline.json', JSON.stringify({ environment: 'isolated Chromium MV3 production extension; synthetic captures; no network; 1% matching; three sequential queries', measurements }, null, 2));
} finally { await run.context.close(); }
