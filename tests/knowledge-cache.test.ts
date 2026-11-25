import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const read = vi.hoisted(() => vi.fn());
vi.mock('../src/storage/word-knowledge', () => ({ getWordKnowledge: read }));
import { invalidateKnowledgeCache, readKnowledgeSnapshot } from '../src/services/knowledge-cache';
const snapshot = { records: [], masteredKeys: ['known'] };
beforeEach(() => { invalidateKnowledgeCache(); read.mockReset(); read.mockResolvedValue(snapshot); vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());
it('连续换句和并发请求复用一次读取，过期后重读', async () => {
  await Promise.all([readKnowledgeSnapshot(), readKnowledgeSnapshot(), readKnowledgeSnapshot()]); expect(read).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(10000); await readKnowledgeSnapshot(); expect(read).toHaveBeenCalledTimes(2);
});
it('写入失效后不复用旧在途读取，旧失败不清掉新快照', async () => {
  let reject!: (error: Error) => void;
  read.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  const previous = readKnowledgeSnapshot(); invalidateKnowledgeCache();
  expect(await readKnowledgeSnapshot()).toBe(snapshot); reject(new Error('old read'));
  await expect(previous).rejects.toThrow('old read'); await readKnowledgeSnapshot(); expect(read).toHaveBeenCalledTimes(2);
});
it('失败的读取不会在十秒内反复复用', async () => {
  read.mockRejectedValueOnce(new Error('storage'));
  await expect(readKnowledgeSnapshot()).rejects.toThrow('storage'); expect(await readKnowledgeSnapshot()).toBe(snapshot); expect(read).toHaveBeenCalledTimes(2);
});
