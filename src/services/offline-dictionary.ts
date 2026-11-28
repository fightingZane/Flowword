import { browser } from 'wxt/browser';

interface DictionaryEntry { translation: string; phonetic: string; exams?: string[] }
const nativeFetch = globalThis.fetch.bind(globalThis);
const shards = new Map<string, Promise<Record<string, DictionaryEntry>>>();
// offlineMeaning 只在本扩展本地词典查text，按首两字母读分片，最多缓存六片，不调用模型或上传文本
// 返回通用参考义，不代表当前句的语境释义，未知或缺失资源返回undefined
export async function offlineMeaning(text: unknown): Promise<DictionaryEntry | undefined> {
  if (typeof text !== 'string') return;
  const word = text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!/^[a-z][a-z '\-]{0,79}$/.test(word)) return;
  const prefix = word.slice(0, 2).replace(/[^a-z]/g, '_');
  try {
    let pending = shards.get(prefix);
    if (!pending) {
      pending = nativeFetch(new URL('dictionary/' + prefix + '.json', browser.runtime.getURL('/')).href, { credentials: 'omit' }).then(async (response) => response.ok ? response.json() : {});
      if (shards.size >= 6) shards.delete(shards.keys().next().value!);
      shards.set(prefix, pending);
    }
    const result = (await pending)[word];
    return result && typeof result.translation === 'string' && /[\u3400-\u9fff]/.test(result.translation) ? { translation: result.translation, phonetic: typeof result.phonetic === 'string' ? result.phonetic : '', ...(Array.isArray(result.exams) ? { exams: result.exams } : {}) } : undefined;
  } catch { shards.delete(prefix); return; }
}
