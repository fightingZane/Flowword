import { browser } from 'wxt/browser';
import type { LearningContext } from '../core/types';
import { contextIdentity, validateContext } from '../storage/data-validation';
export interface LearningHistoryItem { id: string; context: LearningContext; viewedAt: number }

// historyDatabase 打开独立最近学习库，无参数，不写收藏/复习状态，只保留最近二十句及来源断点
function historyDatabase(): Promise<IDBDatabase> { return new Promise((resolve, reject) => { const request = indexedDB.open('flowword-learning-history', 1); request.onupgradeneeded = () => request.result.createObjectStore('recent', { keyPath: 'id' }); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(new Error('最近学习记录不可用')); }); }

// historyOperation 在独立库执行action，context仅append需要，来源经现有白名单验证，不存密钥或整页内容
export async function historyOperation(action: 'append' | 'list' | 'clear', input?: unknown): Promise<LearningHistoryItem[]> {
  const context = action === 'append' ? validateContext(input as LearningContext, true) : undefined;
  if (action === 'append' && !context) throw new Error('学习记录需要真实来源与原句');
  const db = await historyDatabase();
  try { return await new Promise((resolve, reject) => {
    const tx = db.transaction('recent', action === 'list' ? 'readonly' : 'readwrite'); const store = tx.objectStore('recent'); let result: LearningHistoryItem[] = [];
    if (action === 'clear') store.clear();
    else {
      const read = store.getAll(); read.onsuccess = () => {
        result = read.result as LearningHistoryItem[];
        if (context) { const id = context.source?.kind === 'desktop' ? contextIdentity(context) : JSON.stringify([context.url, context.videoKey, context.time, context.sentence]); const previous = result.find((row) => row.id === id); const viewedAt = Math.max(Date.now(), ...result.map((row) => row.viewedAt + 1)); const item = { id, context: { ...context, translation: context.translation ?? previous?.context.translation }, viewedAt }; store.put(item); result = [...result.filter((row) => row.id !== id), item]; }
        result.sort((left, right) => right.viewedAt - left.viewedAt || left.id.localeCompare(right.id)); if (action === 'append') for (const row of result.slice(20)) store.delete(row.id); result = result.slice(0, 20);
      };
    }
    tx.oncomplete = () => resolve(result); tx.onabort = () => reject(new Error('学习记录操作失败')); tx.onerror = () => {};
  }); } finally { db.close(); }
}

// handleLearningHistoryMessage 路由最近学习消息，sender限制本扩展页面或自有内容脚本，未知消息交给其他路由
export async function handleLearningHistoryMessage(message: unknown, sender: { id?: string; url?: string }): Promise<object | undefined> {
  if (!message || typeof message !== 'object' || !('type' in message) || !['FLOWWORD_HISTORY_APPEND', 'FLOWWORD_HISTORY_LIST', 'FLOWWORD_HISTORY_CLEAR'].includes(String(message.type))) return;
  if (sender.id !== browser.runtime.id || !(sender.url?.startsWith(browser.runtime.getURL('/')) || /^https?:\/\//.test(sender.url ?? ''))) return { ok: false, error: '仅允许本扩展访问学习记录' };
  try { const action = message.type === 'FLOWWORD_HISTORY_APPEND' ? 'append' : message.type === 'FLOWWORD_HISTORY_CLEAR' ? 'clear' : 'list'; return { ok: true, items: await historyOperation(action, (message as { context?: unknown }).context) }; } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '学习记录操作失败' }; }
}
