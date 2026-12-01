import { browser } from 'wxt/browser';
import type { WordbookEntry } from '../core/types';
import { allEntries } from '../storage/wordbook';
import { offlineMeaning } from './offline-dictionary';

export const EXAM_TAGS = ['词义辨析', '固定搭配', '短语动词', '语法结构', '听力理解', '写作表达', '四级', '六级', '考研', '雅思', '托福'];
const exams = { '四级': 'cet4', '六级': 'cet6', '考研': 'ky', '雅思': 'ielts', '托福': 'toefl' } as const;
export const TARGET_EXAMS = Object.keys(exams);
const preferenceKey = 'flowword.studyTags.v1';

const PARTICLES = new Set(['away', 'back', 'down', 'in', 'into', 'off', 'on', 'out', 'over', 'through', 'up', 'about', 'around', 'apart', 'aside']);
const COMMON_PHRASAL_VERBS = new Set([
  'break', 'bring', 'call', 'carry', 'catch', 'check', 'clear', 'close', 'come', 'count', 'cut', 'deal', 'die', 'do', 'draw', 'drop',
  'end', 'fall', 'figure', 'fill', 'find', 'follow', 'get', 'give', 'go', 'grow', 'hand', 'hang', 'head', 'hold', 'keep', 'lay', 'leave',
  'let', 'line', 'live', 'look', 'make', 'move', 'pass', 'pay', 'pick', 'play', 'point', 'pull', 'push', 'put', 'reach', 'roll', 'rule',
  'run', 'send', 'set', 'settle', 'show', 'shut', 'sign', 'sit', 'sort', 'speak', 'split', 'stand', 'start', 'stay', 'step', 'stick',
  'switch', 'take', 'talk', 'tear', 'think', 'throw', 'tie', 'track', 'try', 'turn', 'use', 'wait', 'wake', 'walk', 'watch', 'wear', 'wind', 'wipe', 'work', 'write',
]);

// 常见易混词表（用于词义辨析本地即时推荐）
const CONFUSABLE_PAIRS: Record<string, string> = {
  affect: 'affect / effect', effect: 'affect / effect',
  adapt: 'adapt / adopt', adopt: 'adapt / adopt',
  compliment: 'compliment / complement', complement: 'compliment / complement',
  principal: 'principal / principle', principle: 'principal / principle',
  stationary: 'stationary / stationery', stationery: 'stationary / stationery',
  council: 'council / counsel', counsel: 'council / counsel',
  ensure: 'ensure / insure / assure', insure: 'ensure / insure / assure', assure: 'ensure / insure / assure',
  elicit: 'elicit / illicit', illicit: 'elicit / illicit',
  eminent: 'eminent / imminent', imminent: 'eminent / imminent',
  proceed: 'proceed / precede', precede: 'proceed / precede',
  prescribe: 'prescribe / proscribe', proscribe: 'prescribe / proscribe',
  discreet: 'discreet / discrete', discrete: 'discreet / discrete',
  allusion: 'allusion / illusion', illusion: 'allusion / illusion',
  emigrate: 'emigrate / immigrate', immigrate: 'emigrate / immigrate',
  economic: 'economic / economical', economical: 'economic / economical',
  historic: 'historic / historical', historical: 'historic / historical',
  sensible: 'sensible / sensitive', sensitive: 'sensible / sensitive',
  cite: 'cite / site / sight', site: 'cite / site / sight', sight: 'cite / site / sight',
  desert: 'desert / dessert', dessert: 'desert / dessert',
  loose: 'loose / lose', lose: 'loose / lose',
  quiet: 'quiet / quite', quite: 'quiet / quite',
};

const GRAMMAR_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: '强调句', pattern: /\bit\s+(?:is|was)\s+[^.!?]{1,80}?\b(?:that|who)\b/i },
  { name: '倒装句', pattern: /^(?:not\s+only|never|hardly|scarcely|rarely|seldom|little|only\s+(?:then|when|after|by|if))\b/i },
  { name: '虚拟语气', pattern: /\b(?:were\s+to\b|had\s+\w+\s+not\b|would\s+have\s+\w+(?:ed|en)\b|if\s+i\s+were\b)/i },
  { name: '定语从句', pattern: /\b(?:which|whom|whose)\b/i },
  { name: '让步或目的状语', pattern: /\b(?:even\s+though|although|despite\s+the\s+fact\s+that|in\s+order\s+to|so\s+that)\b/i },
];

const WRITING_PATTERN = /\b(?:on the other hand|as a result|in contrast|it is worth noting|in conclusion|furthermore|moreover|nevertheless|consequently|in terms of|take advantage of|play a (?:key|vital|crucial) role|give rise to|shed light on)\b/i;

export interface StudyTagSettings {
  enabled: boolean;
  target: string;
  targets: string[];
  dismissed: Record<string, number>;
}

let writes = Promise.resolve();

function normalizeTargets(rawTargets: unknown, rawTarget?: unknown): string[] {
  const list = Array.isArray(rawTargets)
    ? rawTargets.filter((item): item is string => typeof item === 'string' && TARGET_EXAMS.includes(item))
    : typeof rawTarget === 'string' && TARGET_EXAMS.includes(rawTarget)
      ? [rawTarget]
      : [];
  return [...new Set(list)];
}

export async function studyTagSettings(): Promise<StudyTagSettings> {
  const stored = (await browser.storage.local.get(preferenceKey))[preferenceKey] as {
    enabled?: boolean;
    target?: string;
    targets?: string[];
    dismissed?: Record<string, number>;
  } | undefined;
  const targets = normalizeTargets(stored?.targets, stored?.target);
  return {
    enabled: stored?.enabled !== false,
    target: targets[0] ?? '',
    targets,
    dismissed: { ...(stored?.dismissed ?? {}) },
  };
}

export async function updateStudyTags(
  target?: unknown,
  dismissed: unknown[] = [],
  options?: { enabled?: unknown; targets?: unknown; resetDismissed?: boolean },
): Promise<StudyTagSettings> {
  const task = writes.then(async () => {
    const current = await studyTagSettings();
    if (typeof options?.enabled === 'boolean') current.enabled = options.enabled;
    if (Array.isArray(options?.targets)) {
      current.targets = normalizeTargets(options.targets);
      current.target = current.targets[0] ?? '';
    } else if (typeof target === 'string' && (!target || TARGET_EXAMS.includes(target))) {
      current.target = target;
      current.targets = target ? [target] : [];
    }
    if (options?.resetDismissed) {
      current.dismissed = {};
    }
    for (const tag of new Set(dismissed)) {
      if (typeof tag === 'string' && EXAM_TAGS.includes(tag)) {
        current.dismissed[tag] = Math.min(3, (current.dismissed[tag] ?? 0) + 1);
      }
    }
    await browser.storage.local.set({ [preferenceKey]: current });
    return current;
  });
  writes = task.then(() => {}, () => {});
  return task;
}

// inferTargetExams 没设目标考试时，统计已收藏词条中最常勾的考试标签；没有任何考试记录时返回空数组
async function inferTargetExams(): Promise<string[]> {
  try {
    const entries = await allEntries();
    const counts = new Map<string, number>();
    for (const item of entries) {
      if ((item.language ?? 'en') !== 'en') continue;
      for (const tag of item.examTags ?? []) {
        if (TARGET_EXAMS.includes(tag)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    if (!counts.size) return [];
    const max = Math.max(...counts.values());
    return [...counts.entries()].filter(([, count]) => count === max).map(([tag]) => tag).slice(0, 2);
  } catch {
    return [];
  }
}

async function isPhrasalVerb(text: string): Promise<boolean> {
  const parts = text.toLowerCase().replace(/[^a-z\s'-]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2 || parts.length > 3) return false;
  const first = parts[0]!;
  const second = parts[1]!;
  if (!PARTICLES.has(second) && !(parts.length === 3 && PARTICLES.has(parts[2]!))) return false;
  if (COMMON_PHRASAL_VERBS.has(first)) return true;
  const lookup = await offlineMeaning(first);
  return Boolean(lookup?.translation && /\b(?:v|vt|vi)\./i.test(lookup.translation));
}

// recommendStudyTags 按词条结构、来源与 ECDICT 考试词表即时推荐考点并附理由；完全本机运行
export async function recommendStudyTags(entry: Partial<WordbookEntry>): Promise<Record<string, string>> {
  if ((entry.language ?? 'en') !== 'en') return {};
  const settings = await studyTagSettings();
  if (!settings.enabled) return {};
  const text = typeof entry.text === 'string' ? entry.text.trim().slice(0, 2000) : '';
  if (!text) return {};
  const lemma = (typeof entry.lemma === 'string' && entry.lemma.trim() ? entry.lemma.trim() : text).toLowerCase();
  const context = Array.isArray(entry.contexts) ? entry.contexts.at(-1) : undefined;
  const result: Record<string, string> = {};

  // 1. 短语动词 / 固定搭配
  if (entry.kind === 'phrase') {
    if (await isPhrasalVerb(text)) result['短语动词'] = `动词 + 小品词（${text}）`;
    else result['固定搭配'] = (await offlineMeaning(text)) ? '词典收录的固定搭配' : '多词固定表达';
  }

  // 2. 语法结构（命中的句型名写进理由）
  if (entry.kind === 'sentence') {
    const matched = GRAMMAR_PATTERNS.filter((item) => item.pattern.test(text)).map((item) => item.name);
    if (matched.length) result['语法结构'] = matched.slice(0, 2).join('、');
  }

  // 3. 写作表达
  if (entry.kind !== 'word' && WRITING_PATTERN.test(text)) {
    result['写作表达'] = '地道连接或写作常用表达';
  }

  // 4. 听力理解（来自视频字幕或实时辅助字幕）
  if (context && (
    context.source?.kind === 'video'
    || (!context.source && typeof context.time === 'number')
    || ['subtitle', 'live-captions'].includes(context.source?.desktop?.method ?? '')
  )) {
    result['听力理解'] = '来自视频字幕或实时听写';
  }

  // 5. 词义辨析（常见易混词，或一词多义且带语境句）
  if (entry.kind === 'word') {
    const confusable = CONFUSABLE_PAIRS[lemma];
    if (confusable) {
      result['词义辨析'] = `常见易混词（${confusable}）`;
    } else if (typeof entry.translation === 'string' && context?.sentence) {
      const meanings = (await offlineMeaning(lemma))?.translation;
      if (meanings && new Set(meanings.split(/\n|[；;]/).filter(Boolean)).size >= 3) {
        result['词义辨析'] = '多义词，建议结合原句区分语境义';
      }
    }
  }

  // 6. 考试级别（仅推荐目标考试；未设目标时从历史收藏推断，无历史则不推荐）
  if (entry.kind !== 'sentence') {
    const activeTargets = settings.targets.length ? settings.targets : await inferTargetExams();
    if (activeTargets.length) {
      const dict = await offlineMeaning(lemma);
      if (dict?.exams?.length) {
        for (const examName of activeTargets) {
          const code = exams[examName as keyof typeof exams];
          if (code && dict.exams.includes(code)) {
            result[examName] = settings.targets.length ? `${examName}词表` : `按历史收藏推断 · ${examName}词表`;
          }
        }
      }
    }
  }

  return Object.fromEntries(Object.entries(result).filter(([tag]) => Number(settings.dismissed[tag] ?? 0) < 3));
}
