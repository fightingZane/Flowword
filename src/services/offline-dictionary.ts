import { browser } from 'wxt/browser';
import { coreMeaning, spellingDistance, type QuizCandidate } from '../core/review-quiz';

interface DictionaryEntry { translation: string; phonetic: string; exams?: string[] }
const nativeFetch = globalThis.fetch.bind(globalThis);
const shards = new Map<string, Promise<Record<string, DictionaryEntry>>>();
async function dictionaryShard(prefix: string): Promise<Record<string, DictionaryEntry>> {
  let pending = shards.get(prefix);
  if (!pending) {
    pending = nativeFetch(new URL('dictionary/' + prefix + '.json', browser.runtime.getURL('/')).href, { credentials: 'omit' }).then(async response => response.ok ? response.json() : {});
    if (shards.size >= 6) shards.delete(shards.keys().next().value!);
    shards.set(prefix, pending);
  }
  try { return await pending; } catch { if (shards.get(prefix) === pending) shards.delete(prefix); return {}; }
}
// offlineMeaning 只在本扩展本地词典查text，按首两字母读分片，最多缓存六片，不调用模型或上传文本
// 返回通用参考义，不代表当前句的语境释义，未知或缺失资源返回undefined
export async function offlineMeaning(text: unknown): Promise<DictionaryEntry | undefined> {
  if (typeof text !== 'string') return;
  const word = text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!/^[a-z][a-z '\-]{0,79}$/.test(word)) return;
  const prefix = word.slice(0, 2).replace(/[^a-z]/g, '_');
  const result = (await dictionaryShard(prefix))[word];
  return result && typeof result.translation === 'string' && /[\u3400-\u9fff]/.test(result.translation) ? { translation: result.translation, phonetic: typeof result.phonetic === 'string' ? result.phonetic : '', ...(Array.isArray(result.exams) ? { exams: result.exams } : {}) } : undefined;
}

// similarWords 只读取同一离线词典分片，返回有核心义的近拼写词供出题
export async function similarWords(text: string, n: number): Promise<QuizCandidate[]> {
  const word = text.trim().toLowerCase();
  if (!/^[a-z][a-z '-]{0,79}$/.test(word) || !Number.isInteger(n) || n < 1) return [];
  const prefix = word.slice(0, 2).replace(/[^a-z]/g, '_');
  const entries = await dictionaryShard(prefix);
  return Object.entries(entries)
    .filter(([text, entry]) => text !== word && /^[a-z][a-z'-]{0,79}$/.test(text) && typeof entry.translation === 'string')
    .map(([text, entry]) => ({ text, translation: coreMeaning(entry.translation), distance: spellingDistance(word, text) }))
    .filter(item => /[\u3400-\u9fff]/.test(item.translation))
    .sort((a, b) => a.distance - b.distance || a.text.localeCompare(b.text))
    .slice(0, n)
    .map(({ text, translation }) => ({ text, translation }));
}
