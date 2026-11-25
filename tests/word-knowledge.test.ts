import { beforeEach, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { personalizeCandidates, knowledgeKey } from '../src/core/word-knowledge';
vi.mock('wxt/browser', () => ({ browser: { runtime: { id: 'fixture', getURL: (path: string) => `chrome-extension://fixture${path}`, sendMessage: async () => undefined }, tabs: { query: async () => [], sendMessage: async () => undefined } } }));
let storage: typeof import('../src/storage/word-knowledge');
beforeEach(async () => { vi.resetModules(); vi.stubGlobal('indexedDB', new IDBFactory()); vi.stubGlobal('IDBKeyRange', IDBKeyRange); storage = await import('../src/storage/word-knowledge'); });
it('normalizes only explicit text and stably prioritizes unknown before default before known or mastered', () => {
  expect(knowledgeKey('  TAKE  for granted ')).toBe('take for granted');
  const items = [{ text: 'latency' }, { text: 'charge' }, { text: 'obscure' }, { text: 'take for granted' }];
  const snapshot = { records: [{ id: 'charge', knowledge: 'unknown' as const, updatedAt: 1 }, { id: 'latency', knowledge: 'known' as const, updatedAt: 1 }], masteredKeys: ['obscure', 'charge'] };
  expect(personalizeCandidates(items, snapshot).map((item) => item.text)).toEqual(['charge', 'take for granted', 'latency', 'obscure']);
  expect(items[0]?.text).toBe('latency');
});
it('resolves lemma feedback while keeping cloud ordering unchanged within an equal priority', () => {
  const items = [{ text: 'charges', lemma: 'charge' }, { text: 'refractive lens' }, { text: 'latency' }];
  expect(personalizeCandidates(items, { records: [{ id: 'charge', knowledge: 'known', updatedAt: 1 }], masteredKeys: [] }).map((item) => item.text)).toEqual(['refractive lens', 'latency', 'charges']);
});
it('persists concurrent feedback independently and reset deletes only selected knowledge', async () => {
  await Promise.all([storage.setWordKnowledge('Charge', 'known'), storage.setWordKnowledge('latency', 'unknown')]);
  expect((await storage.getWordKnowledge()).records).toHaveLength(2);
  await storage.setWordKnowledge('charge', 'reset'); expect((await storage.getWordKnowledge()).records.map((record) => record.id)).toEqual(['latency']);
  await expect(storage.setWordKnowledge('x', 'mastered')).rejects.toThrow();
});
it('reads mastered status without modifying any review plan or grade', async () => {
  const archive = await import('../src/storage/archive'); const db = await archive.canonicalDatabase();
  const review = { dueAt: 987654321, step: 3, lastReviewedAt: 10 };
  await new Promise<void>((resolve) => { const tx = db.transaction('entries', 'readwrite'); tx.objectStore('entries').put({ id: 'word:charge', text: 'Charge', status: 'mastered', review }); tx.oncomplete = () => resolve(); });
  await storage.setWordKnowledge('charge', 'unknown'); expect((await storage.getWordKnowledge()).masteredKeys).toEqual(['charge']);
  const saved = await new Promise<{ review: unknown }>((resolve) => { const request = db.transaction('entries').objectStore('entries').get('word:charge'); request.onsuccess = () => resolve(request.result); });
  expect(saved.review).toEqual(review);
});
it('rejects forged sender and malformed feedback without writing records', async () => {
  const { handleKnowledgeMessage } = await import('../src/services/knowledge-messages');
  expect(await handleKnowledgeMessage({ type: 'FLOWWORD_KNOWLEDGE_SET', text: 'charge', knowledge: 'known' }, { id: 'other', url: 'https://example.test' })).toMatchObject({ ok: false });
  await expect(storage.setWordKnowledge('charge', { toString: () => 'known' })).rejects.toThrow();
  await expect(storage.setWordKnowledge('bad\nword', 'known')).rejects.toThrow();
  expect((await storage.getWordKnowledge()).records).toEqual([]);
});
