import { browser } from 'wxt/browser';
import { invalidateKnowledgeCache } from './knowledge-cache';
import type { EntryPatch, EntryQuery, ReviewGrade, SourceKind, WordbookEntry } from '../core/types';
import { detectLanguage } from '../core/languages';
import { scoreReviewQuiz } from '../core/review-quiz';
import { readLanguageSettings } from '../storage/settings';
import { recommendStudyTags, studyTagSettings, updateStudyTags } from './study-tags';
import { studyActivity, type ReviewQuery } from '../storage/archive';
import { allEntries, batchEntries, bookSummary, deleteEntries, entryOccurrences, exportBackup, gradeReview, importBackup, queryEntries, reviewDue, savedEntryIds, saveEntry, undoDelete, updateOccurrence } from '../storage/wordbook';

interface MessageSender { id?: string; url?: string; tab?: { id?: number } }
const TYPES = new Set(['FLOWWORD_BOOK_SAVE', 'FLOWWORD_BOOK_LIST', 'FLOWWORD_BOOK_STATUS', 'FLOWWORD_BOOK_DELETE', 'FLOWWORD_BOOK_QUERY', 'FLOWWORD_BOOK_SUMMARY',
  'FLOWWORD_BOOK_OCCURRENCES', 'FLOWWORD_OCCURRENCE_UPDATE', 'FLOWWORD_BOOK_BATCH', 'FLOWWORD_BOOK_DELETE_MANY', 'FLOWWORD_BOOK_UNDO',
  'FLOWWORD_BOOK_EXPORT', 'FLOWWORD_BOOK_IMPORT', 'FLOWWORD_REVIEW_DUE', 'FLOWWORD_REVIEW_GRADE', 'FLOWWORD_STUDY_TAGS', 'FLOWWORD_STUDY_TAG_SETTINGS', 'FLOWWORD_STUDY_ACTIVITY']);
const CONTENT_TYPES = new Set(['FLOWWORD_BOOK_SAVE', 'FLOWWORD_BOOK_LIST', 'FLOWWORD_BOOK_STATUS', 'FLOWWORD_BOOK_QUERY', 'FLOWWORD_REVIEW_DUE', 'FLOWWORD_REVIEW_GRADE', 'FLOWWORD_STUDY_TAGS']);

async function withEntryLanguage(entry: WordbookEntry): Promise<WordbookEntry> {
  if (entry?.language !== undefined || typeof entry?.text !== 'string') return entry;
  const settings = await readLanguageSettings();
  const sentence = entry.contexts?.[0]?.sentence;
  const text = typeof sentence === 'string' ? entry.text + ' ' + sentence : entry.text;
  return { ...entry, language: detectLanguage(text, settings) ?? detectLanguage(entry.text, settings) ?? 'en' };
}

// broadcastBookChanged 通知扩展页面和已注入标签页刷新收藏，无参数，只发送无资料的变更事件
// 查询tab只使用id，不读取URL或新增tabs权限，通知失败不能把已提交保存报告为失败
async function broadcastBookChanged(): Promise<void> {
  invalidateKnowledgeCache();   // 数据提交后先失效排序快照，收到通知的新读取不能复用旧掌握状态
  void browser.runtime.sendMessage({ type: 'FLOWWORD_BOOK_CHANGED' }).catch(() => {});
  try {
    const tabs = await browser.tabs.query({});
    await Promise.all(tabs.filter((tab) => tab.id !== undefined).map((tab) => browser.tabs.sendMessage(tab.id!, { type: 'FLOWWORD_BOOK_CHANGED' }).catch(() => {})));
  } catch { /* 页面关闭或浏览器退出不影响已提交的本地事务 */ }
}

// handleWordbookMessage 处理message本地词本RPC，sender用于校验本扩展页面或自有内容脚本
// 未知消息返回undefined交给其他路由，数据操作失败返回明确错误，不泄露配置或密钥
// 完整备份与批量编辑只向扩展页面开放，自有内容脚本可使用收藏、分页与本地复习
export async function handleWordbookMessage(message: unknown, sender: MessageSender): Promise<object | undefined> {
  if (!message || typeof message !== 'object' || !('type' in message) || typeof message.type !== 'string' || !TYPES.has(message.type)) return;
  const request = message as Record<string, unknown>;
  const extensionPage = sender.url?.startsWith(browser.runtime.getURL('/')) === true;
  if (sender.id !== browser.runtime.id || (!extensionPage && !/^https?:\/\//.test(sender.url ?? ''))) return { ok: false, error: '仅允许本扩展使用本地词本' };
  if (!extensionPage && !CONTENT_TYPES.has(message.type)) return { ok: false, error: '请在单词本页面执行此操作' };
  try {
    let result: object; let changed = false;
    switch (message.type) {
      case 'FLOWWORD_BOOK_SAVE': {
        let draft = request.entry as WordbookEntry;
        const replaceId = typeof request.replaceId === 'string' ? request.replaceId : undefined;
        if (!replaceId) draft = await withEntryLanguage(draft);
        const directNative = !replaceId && request.autoExamTags === true && extensionPage;
        const proposed = directNative ? Object.keys(await recommendStudyTags(draft ?? {})) : [];
        const value = directNative && draft ? { ...draft, examTags: [...new Set([...(draft.examTags ?? []), ...proposed])] } : draft;
        result = { entry: await saveEntry(value, replaceId) };
        if (Array.isArray(request.dismissedStudyTags)) await updateStudyTags(undefined, request.dismissedStudyTags).catch(() => {});
        changed = true;
        break;
      }
      case 'FLOWWORD_STUDY_TAGS': result = request.entry ? { recommendations: await recommendStudyTags(await withEntryLanguage(request.entry as WordbookEntry)) } : { settings: await studyTagSettings() }; break;
      case 'FLOWWORD_STUDY_TAG_SETTINGS': result = { settings: await updateStudyTags(request.target, Array.isArray(request.dismissed) ? request.dismissed : [], { enabled: request.enabled, targets: request.targets, resetDismissed: request.resetDismissed === true }) }; break;
      case 'FLOWWORD_STUDY_ACTIVITY': result = await studyActivity(); break;
      case 'FLOWWORD_BOOK_LIST': result = { entries: await allEntries() }; break;
      case 'FLOWWORD_BOOK_STATUS': result = { savedIds: await savedEntryIds(request.ids as string[]) }; break;
      case 'FLOWWORD_BOOK_QUERY': result = await queryEntries((request.query ?? {}) as EntryQuery); break;
      case 'FLOWWORD_BOOK_SUMMARY': result = await bookSummary(); break;
      case 'FLOWWORD_BOOK_OCCURRENCES': result = { occurrences: await entryOccurrences(request.id as string, typeof request.sourceId === 'string' ? request.sourceId : typeof request.videoId === 'string' ? request.videoId : undefined) }; break;
      case 'FLOWWORD_OCCURRENCE_UPDATE': result = { occurrence: await updateOccurrence(request.id as string, request.translation as string) }; changed = true; break;
      case 'FLOWWORD_BOOK_BATCH': result = await batchEntries(request.ids as string[], request.patch as EntryPatch); changed = true; break;
      case 'FLOWWORD_BOOK_DELETE': result = await deleteEntries([request.id as string]); changed = true; break;
      case 'FLOWWORD_BOOK_DELETE_MANY': result = await deleteEntries(request.ids as string[]); changed = true; break;
      case 'FLOWWORD_BOOK_UNDO': result = await undoDelete(request.token as string); changed = true; break;
      case 'FLOWWORD_BOOK_EXPORT': result = { backup: await exportBackup((request.query ?? {}) as { videoId?: string; sourceId?: string; sourceKind?: SourceKind }) }; break;
      case 'FLOWWORD_BOOK_IMPORT': result = await importBackup(request.backup); changed = true; break;
      case 'FLOWWORD_REVIEW_DUE': result = { cards: await reviewDue((request.query ?? {}) as ReviewQuery) }; break;
      case 'FLOWWORD_REVIEW_GRADE': {
        let grade = request.grade as ReviewGrade;
        if (request.grade === undefined && request.result && extensionPage) {
          const attempt = request.result as Parameters<typeof scoreReviewQuiz>[0];
          const validText = (value: unknown) => typeof value === 'string' && value.length <= 150;
          if (!Number.isFinite(attempt.elapsedMs) || attempt.elapsedMs < 0 ||
              (attempt.hinted !== undefined && typeof attempt.hinted !== 'boolean') || (attempt.answer !== undefined && !validText(attempt.answer)) ||
              (attempt.accepted !== undefined && (!Array.isArray(attempt.accepted) || attempt.accepted.length > 2 || attempt.accepted.some(value => !validText(value)))) ||
              (attempt.typed !== undefined ? !validText(attempt.typed) || !validText(attempt.answer) : typeof attempt.correct !== 'boolean')) throw new Error('作答结果无效');
          grade = scoreReviewQuiz(attempt);
        }
        result = { review: await gradeReview(request.id as string, grade) }; changed = true; break;
      }
      default: return;
    }
    if (changed) await broadcastBookChanged();
    return { ok: true, ...result };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '本地操作未完成，请重试' }; }
}
