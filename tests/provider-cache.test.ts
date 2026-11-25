import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';

let provider: typeof import('../src/storage/provider');

async function seedCache(rows: [string, { text: string; expires: number }][]): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('flowword-provider', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('config')) request.result.createObjectStore('config');
      if (!request.result.objectStoreNames.contains('cache')) request.result.createObjectStore('cache');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('cache', 'readwrite');
    const store = tx.objectStore('cache');
    for (const [key, value] of rows) store.put(value, key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  provider = await import('../src/storage/provider');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('译文缓存淘汰策略', () => {
  it('超过1000条时优先清理已过期项，不误删字典序更小的新分析缓存', async () => {
    const now = Date.now();
    const rows: [string, { text: string; expires: number }][] = [
      ['["analysis-v1","fresh"]', { text: '新句子解析', expires: now + 6 * 86400000 }],
      ['["zzz-expired-1"]', { text: '旧缓存1', expires: now - 1000 }],
      ['["zzz-expired-2"]', { text: '旧缓存2', expires: now - 5000 }],
    ];
    for (let i = 0; i < 998; i++) rows.push([`["context-v4-quality","item-${String(i).padStart(4, '0')}"]`, { text: `译文${i}`, expires: now + 3 * 86400000 + i }]);
    await seedCache(rows);

    await provider.cacheTranslation('["context-v4-quality","latest"]', '最新译文');

    expect(await provider.cachedTranslation('["analysis-v1","fresh"]')).toBe('新句子解析');
    expect(await provider.cachedTranslation('["context-v4-quality","latest"]')).toBe('最新译文');
    expect(await provider.cachedTranslation('["zzz-expired-1"]')).toBeUndefined();
    expect(await provider.cachedTranslation('["zzz-expired-2"]')).toBeUndefined();
  });

  it('全部未过期且超过1000条时按最早到期时间淘汰，而不是按字符串键字典序删除', async () => {
    const now = Date.now();
    const rows: [string, { text: string; expires: number }][] = [
      ['["analysis-v1","newest"]', { text: '最新解析', expires: now + 6 * 86400000 }],
      ['["zzz-oldest"]', { text: '最早到期', expires: now + 1000 }],
    ];
    for (let i = 0; i < 998; i++) rows.push([`["context-v4-quality","live-${String(i).padStart(4, '0')}"]`, { text: `译文${i}`, expires: now + 2 * 86400000 + i }]);
    await seedCache(rows);

    await provider.cacheTranslation('["context-v4-quality","trigger"]', '触发淘汰');

    expect(await provider.cachedTranslation('["zzz-oldest"]')).toBeUndefined();
    expect(await provider.cachedTranslation('["analysis-v1","newest"]')).toBe('最新解析');
    expect(await provider.cachedTranslation('["context-v4-quality","trigger"]')).toBe('触发淘汰');
  });
});
