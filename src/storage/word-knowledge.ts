import { canonicalDatabase } from './archive';
import { knowledgeKey, type KnowledgeRecord, type KnowledgeSnapshot } from '../core/word-knowledge';

// knowledgeDatabase 打开独立反馈库，无参数，仅新增本机词汇认识状态，不写词本或复习字段
function knowledgeDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => { const request = indexedDB.open('flowword-knowledge', 1); request.onupgradeneeded = () => request.result.createObjectStore('records', { keyPath: 'id' }); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(new Error('个人词汇记录不可用')); });
}

// setWordKnowledge 保存或重置反馈，text为目标词语，knowledge为认识/不认识/reset，事务串行保证不丢并发写入
export async function setWordKnowledge(text: unknown, knowledge: unknown): Promise<void> {
  if (typeof text !== 'string' || !text.trim() || text.length > 150 || /[\u0000-\u001f]/.test(text) || typeof knowledge !== 'string' || !['known', 'unknown', 'reset'].includes(knowledge)) throw new Error('词汇反馈内容无效');
  const id = knowledgeKey(text); const db = await knowledgeDatabase();
  try { await new Promise<void>((resolve, reject) => { const tx = db.transaction('records', 'readwrite'); const store = tx.objectStore('records');
    if (knowledge === 'reset') store.delete(id);
    else { const count = store.count(); count.onsuccess = () => { const get = store.getKey(id); get.onsuccess = () => { if (count.result >= 10000 && get.result === undefined) { tx.abort(); return; } store.put({ id, knowledge, updatedAt: Date.now() }); }; }; }
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(new Error('保存失败或个人词汇记录已达一万条，可先重置部分反馈')); tx.onerror = () => {};
  }); } finally { db.close(); }
}

// getWordKnowledge 读取反馈和已掌握词汇键，无参数，词本只读，不修改评分、到期日或分类
export async function getWordKnowledge(): Promise<KnowledgeSnapshot> {
  const db = await knowledgeDatabase();
  const records = await new Promise<KnowledgeRecord[]>((resolve, reject) => { const tx = db.transaction('records'); const request = tx.objectStore('records').getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(new Error('个人词汇读取失败')); }).finally(() => db.close());
  const book = await canonicalDatabase(); const masteredKeys: string[] = [];
  await new Promise<void>((resolve, reject) => { const tx = book.transaction('entries'); const cursor = tx.objectStore('entries').openCursor(); cursor.onsuccess = () => { const row = cursor.result; if (!row) return; if (row.value.status === 'mastered') { masteredKeys.push(knowledgeKey(row.value.text)); if (row.value.lemma) masteredKeys.push(knowledgeKey(row.value.lemma)); } row.continue(); }; tx.oncomplete = () => resolve(); tx.onabort = () => reject(new Error('已掌握词汇读取失败')); });
  return { records, masteredKeys: [...new Set(masteredKeys)] };
}
