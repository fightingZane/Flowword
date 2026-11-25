import { getWordKnowledge } from '../storage/word-knowledge';
import type { KnowledgeSnapshot } from '../core/word-knowledge';

let pending: Promise<KnowledgeSnapshot> | undefined;
let expiresAt = 0;

// invalidateKnowledgeCache 清理后台个人排序快照，无参数，在反馈或词本成功写入后且广播前调用
// 正在进行的旧读取可以完成，但不再供后续请求复用
export function invalidateKnowledgeCache(): void { pending = undefined; expiresAt = 0; }

// readKnowledgeSnapshot 合并并发读取，无参数，最多缓存十秒，避免每次换句重新遍历整个词本
// 仅缓存本机反馈与已掌握键，不缓存网页内容；失败不缓存，后台重启后自然重建
export function readKnowledgeSnapshot(): Promise<KnowledgeSnapshot> {
  if (pending && Date.now() < expiresAt) return pending;
  const reading = getWordKnowledge(); pending = reading; expiresAt = Date.now() + 10000;
  void reading.catch(() => { if (pending === reading) invalidateKnowledgeCache(); });
  return reading;
}
