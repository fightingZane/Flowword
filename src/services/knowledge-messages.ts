import { browser } from 'wxt/browser';
import { setWordKnowledge } from '../storage/word-knowledge';
import { invalidateKnowledgeCache, readKnowledgeSnapshot } from './knowledge-cache';

// notifyKnowledgeChanged 通知扩展页面与内容脚本刷新个人排序，无参数，只发送不含词汇资料的事件
async function notifyKnowledgeChanged() {
  void browser.runtime.sendMessage({ type: 'FLOWWORD_KNOWLEDGE_CHANGED' }).catch(() => {});
  try { const tabs = await browser.tabs.query({}); await Promise.all(tabs.filter((tab) => tab.id !== undefined).map((tab) => browser.tabs.sendMessage(tab.id!, { type: 'FLOWWORD_KNOWLEDGE_CHANGED' }).catch(() => {}))); } catch { /* 通知失败不影响已经保存的反馈 */ }
}

// handleKnowledgeMessage 处理个人词汇反馈RPC，message为GET或SET，sender限制为本扩展页面与自有内容脚本
// 页面脚本可信操作门控由内容UI负责，本接口不调用模型也不更改复习状态
export async function handleKnowledgeMessage(message: unknown, sender: { id?: string; url?: string }): Promise<object | undefined> {
  if (!message || typeof message !== 'object' || !('type' in message) || !['FLOWWORD_KNOWLEDGE_GET', 'FLOWWORD_KNOWLEDGE_SET'].includes(String(message.type))) return;
  if (sender.id !== browser.runtime.id || !(sender.url?.startsWith(browser.runtime.getURL('/')) || /^https?:\/\//.test(sender.url ?? ''))) return { ok: false, error: '仅允许本扩展使用个人词汇反馈' };
  try { if (message.type === 'FLOWWORD_KNOWLEDGE_SET') { const request = message as { text?: unknown; knowledge?: unknown }; await setWordKnowledge(request.text, request.knowledge); invalidateKnowledgeCache(); await notifyKnowledgeChanged(); return { ok: true }; } return { ok: true, ...await readKnowledgeSnapshot() }; }
  catch (error) { return { ok: false, error: error instanceof Error ? error.message : '个人词汇操作失败' }; }
}
