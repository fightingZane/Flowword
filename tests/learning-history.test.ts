import { beforeEach, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
vi.mock('wxt/browser', () => ({ browser: { runtime: { id: 'fixture', getURL: (path: string) => `chrome-extension://fixture${path}` } } }));
let history: typeof import('../src/services/learning-history-messages');
beforeEach(async () => { vi.resetModules(); vi.stubGlobal('indexedDB', new IDBFactory()); history = await import('../src/services/learning-history-messages'); });
// context 创建合法测试视频来源，index控制句子与断点，保留域不请求网络
function context(index = 0) { return { sentence: `Learning sentence ${index}`, url: 'https://example.test/watch', title: 'Testing', time: index, end: index + 1, videoKey: 'test-video' }; }
it('keeps only twenty recent sentences and refreshing the same sentence updates its place', async () => {
  for (let index = 0; index < 25; index++) await history.historyOperation('append', context(index));
  let rows = await history.historyOperation('list'); expect(rows).toHaveLength(20);
  await history.historyOperation('append', context(10)); rows = await history.historyOperation('list'); expect(rows.filter((row) => row.context.time === 10)).toHaveLength(1); expect(rows[0]?.context.time).toBe(10);
});
it('preserves real web identity without adding video time, rejects script URLs', async () => {
  await history.historyOperation('append', { source: { kind: 'web' }, sentence: 'A reading sentence.', url: 'https://example.test/article#notes' });
  const rows = await history.historyOperation('list'); expect(rows[0]?.context.source?.kind).toBe('web'); expect(rows[0]?.context.time).toBeUndefined();
  await expect(history.historyOperation('append', { ...context(), url: 'javascript:alert(1)' })).rejects.toThrow();
  await expect(history.historyOperation('append', undefined)).rejects.toThrow();
});
it('clear affects only recent learning and foreign senders cannot read', async () => {
  await history.historyOperation('append', context()); await history.historyOperation('clear'); expect(await history.historyOperation('list')).toEqual([]);
  expect(await history.handleLearningHistoryMessage({ type: 'FLOWWORD_HISTORY_LIST' }, { id: 'foreign', url: 'https://example.test' })).toMatchObject({ ok: false });
});
it('reopening offline retains the previously prepared sentence translation', async () => {
  await history.historyOperation('append', { ...context(), translation: '已理解的译文' }); await history.historyOperation('append', context());
  expect((await history.historyOperation('list'))[0]?.context.translation).toBe('已理解的译文');
});
