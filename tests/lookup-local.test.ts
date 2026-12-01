import { beforeEach, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
vi.mock('wxt/browser', () => ({ browser: { runtime: { id: 'fixture', getURL: (path: string) => `chrome-extension://fixture${path}` } } }));
let lookup: typeof import('../src/services/lookup-local-messages');
let archive: typeof import('../src/storage/archive');
beforeEach(async () => { vi.resetModules(); vi.stubGlobal('indexedDB', new IDBFactory()); vi.stubGlobal('IDBKeyRange', IDBKeyRange); archive = await import('../src/storage/archive'); lookup = await import('../src/services/lookup-local-messages'); });
it('matches whole words and normalized phrases without compound or substring false positives', () => {
  expect(lookup.lookupSentenceMatches('I understand this.', 'stand')).toBe(false);
  expect(lookup.lookupSentenceMatches('A stand-alone solution.', 'stand')).toBe(false);
  expect(lookup.lookupSentenceMatches('We take\nfor granted the result.', 'take for granted')).toBe(true);
  expect(lookup.lookupSentenceMatches('Charge the device.', 'charge')).toBe(true);
  expect(lookup.lookupSentenceMatches('This is C++ code.', 'C++')).toBe(true);
});
it('validates bounded lookup text and rejects foreign senders', async () => {
  expect(lookup.normalizeLookupText('  take   for granted ')).toBe('take for granted');
  expect(() => lookup.normalizeLookupText('x'.repeat(121))).toThrow();
  expect(await lookup.handleLookupLocalMessage({ type: 'FLOWWORD_LOOKUP_LOCAL', text: 'charge' }, { id: 'foreign', url: 'https://example.test' })).toMatchObject({ ok: false });
});
it('preserves capture order across batches, excludes orphans and counts each linked sentence once', async () => {
  const db = await archive.canonicalDatabase();
  const expectedIds: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['captures', 'occurrences'], 'readwrite');
    const captures = tx.objectStore('captures');
    const occurrences = tx.objectStore('occurrences');
    for (let index = 520; index >= 0; index--) {
      const id = `c${String(index).padStart(3, '0')}`;
      const sentence = index % 16 === 0 ? `Please charge device ${index}.` : `A stand-alone device ${index}.`;
      captures.put({ id, sentence, url: 'https://example.test/article', source: { kind: 'web' } });
      if (index % 16 !== 0 || index === 256) continue;
      expectedIds.unshift(id);
      occurrences.put({ id: `o${index}`, captureId: id, entryId: 'word:device', translation: '设备' });
      occurrences.put({ id: `p${index}`, captureId: id, entryId: 'word:charge', translation: '充电' });
    }
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
  });
  const result = await lookup.searchSavedSentences('charge');
  expect(result.total).toBe(expectedIds.length);
  expect(result.matches.map(capture => capture.id)).toEqual(expectedIds.slice(0, 20));
  expect(result.matches.every((capture) => capture.source?.kind === 'web' && capture.time === undefined)).toBe(true);
});
