import { browser } from 'wxt/browser';
import { canonicalDatabase, type ArchiveCapture } from '../storage/archive';

const CAPTURE_BATCH_SIZE = 256;

// normalizeLookupText 归一化查词输入，value 是单词或短语，限制长度避免误传整段网页
export function normalizeLookupText(value: unknown): string {
  if (typeof value !== 'string') throw new Error('请输入单词或词组');
  const text = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!text || text.length > 120 || /[\r\n\u0000-\u001f]/.test(text)) throw new Error('请输入 120 字以内的单词或词组');
  return text;
}

// lookupSentenceMatches 检查sentence是否包含完整text词组，词内连字符与撇号不拆开，避免stand误中understand
export function lookupSentenceMatches(sentence: string, text: string): boolean {
  return lookupPattern(text).test(sentence.normalize('NFKC'));
}

// lookupPattern 编译完整词组匹配式，text为已校验的查询词，每次查询复用一次且不启用有状态全局标记
function lookupPattern(text: string): RegExp {
  const escaped = text.normalize('NFKC').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\s]+$/u.test(text)) return new RegExp(escaped, 'iu');
  return new RegExp(`(?<![\\p{L}\\p{N}’'\\-])${escaped}(?![\\p{L}\\p{N}’'\\-])`, 'iu');
}

// searchSavedSentences 扫描完整归档原句，text 是已校验词组，只返回仍有关联收藏的真实语境
// 最多保留二十句，total统计全部命中，不加载整个词本且不产生网络请求
export async function searchSavedSentences(text: string): Promise<{ matches: ArchiveCapture[]; total: number }> {
  const db = await canonicalDatabase();
  const pattern = lookupPattern(text);
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['captures', 'occurrences'], 'readonly');
    const captures = transaction.objectStore('captures');
    const occurrences = transaction.objectStore('occurrences').index('captureId');
    const matches: ArchiveCapture[] = [];
    let total = 0;

    // 按 captures 的主键 id 分批读取，下一批从上一批末尾的主键之后开始
    function readBatch(range?: IDBKeyRange) {
      const request = captures.getAll(range, CAPTURE_BATCH_SIZE);
      request.onsuccess = () => {
        const batch = request.result as ArchiveCapture[];
        // 同一事务按请求顺序返回，保留原有主键顺序；每句只需确认存在至少一条关联收藏
        for (const capture of batch) {
          if (!pattern.test(capture.sentence.normalize('NFKC'))) continue;
          const occurrence = occurrences.getKey(capture.id);
          occurrence.onsuccess = () => {
            if (occurrence.result === undefined) return;
            total++;
            if (matches.length < 20) matches.push(capture);
          };
        }
        if (batch.length === CAPTURE_BATCH_SIZE) readBatch(IDBKeyRange.lowerBound(batch.at(-1)!.id, true));
      };
    }

    transaction.oncomplete = () => resolve({ matches, total });
    transaction.onerror = () => reject(new Error('收藏原句读取失败')); transaction.onabort = () => reject(new Error('收藏原句读取中断'));
    readBatch();
  });
}

// handleLookupLocalMessage 路由本地查词语境请求，sender必须为本扩展页面或自有http内容脚本
// 未知消息交还其他路由，返回值不含密钥或完整数据库备份
export async function handleLookupLocalMessage(message: unknown, sender: { id?: string; url?: string }): Promise<object | undefined> {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'FLOWWORD_LOOKUP_LOCAL') return;
  if (sender.id !== browser.runtime.id || !(sender.url?.startsWith(browser.runtime.getURL('/')) || /^https?:\/\//.test(sender.url ?? ''))) return { ok: false, error: '仅允许本扩展查询收藏原句' };
  try { return { ok: true, ...await searchSavedSentences(normalizeLookupText((message as { text?: unknown }).text)) }; }
  catch (error) { return { ok: false, error: error instanceof Error ? error.message : '读取收藏失败' }; }
}
