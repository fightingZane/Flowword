export type Knowledge = 'known' | 'unknown';
export interface KnowledgeRecord { id: string; knowledge: Knowledge; updatedAt: number }
export interface KnowledgeSnapshot { records: KnowledgeRecord[]; masteredKeys: string[] }

// knowledgeKey 归一化个人词汇键，text为单词或词组，不猜测词形或上传模型
export function knowledgeKey(text: string): string { return text.normalize('NFKC').trim().toLocaleLowerCase('en').replace(/[’]/g, "'").replace(/\s+/g, ' '); }

// personalizeCandidates 按个人反馈稳定排序，items保留本地或模型原序，snapshot提供本机反馈及已掌握词
// 不认识优先，其次默认推荐，认识与已掌握后置，明确不认识可覆盖旧已掌握状态但不改复习计划
export function personalizeCandidates<T extends { text: string; lemma?: string }>(items: T[], snapshot: KnowledgeSnapshot): T[] {
  const records = new Map(snapshot.records.map((record) => [record.id, record.knowledge])); const mastered = new Set(snapshot.masteredKeys);
  // priority 计算item优先级，原文反馈先于lemma，任何操作都不写回模型缓存
  const priority = (item: T) => {
    const text = knowledgeKey(item.text); const lemma = knowledgeKey(item.lemma || item.text); const feedback = records.get(text) ?? records.get(lemma);
    return feedback === 'unknown' ? 0 : feedback === 'known' || mastered.has(text) || mastered.has(lemma) ? 2 : 1;
  };
  return items.map((item, index) => ({ item, index, priority: priority(item) })).sort((left, right) => left.priority - right.priority || left.index - right.index).map(({ item }) => item);
}
