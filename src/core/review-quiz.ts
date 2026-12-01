import type { LearningContext, ReviewGrade, WordbookEntry } from './types';
import { normalizeVocabularyWord } from './vocabulary';

export const QUIZ_TYPES = ['meaning', 'cloze', 'listen', 'spell'] as const;
export type QuizType = typeof QUIZ_TYPES[number];
export interface QuizContext { id?: string; translation?: string; capture: LearningContext }
export interface QuizCandidate { text: string; translation: string; partOfSpeech?: string; id?: string }
export interface ReviewQuiz {
  type: QuizType | 'flashcard';
  contextId?: string;
  sentence: string;
  range: { start: number; end: number } | null;
  options: string[];
  correctIndex: number | null;
  answer: string;
  hint: string;
}
export interface QuizSettings { types?: readonly QuizType[]; retry?: boolean; previousContextId?: string }

const tokens = (value: string) => [...value.matchAll(/\p{L}+(?:['’-]\p{L}+)*/gu)];
const canonical = (text: string) => text.normalize('NFKC').replace(/[‘’]/g, "'").trim().replace(/\s+/g, ' ').toLowerCase();

export function selectQuizContext(contexts: QuizContext[], repetitions: number, previousId?: string): QuizContext | undefined {
  if (!contexts.length) return undefined;
  const previous = previousId === undefined ? -1 : contexts.findIndex(context => context.id === previousId);
  return contexts[(previous >= 0 ? previous + 1 : repetitions) % contexts.length];
}

export function quizRange(sentence: string, term: string, language: WordbookEntry['language'] = 'en'): ReviewQuiz['range'] {
  const text = term.trim();
  if (!text) return null;
  const pattern = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const boundary = language === 'en' ? '[A-Za-z]' : '[\\p{L}\\p{N}_]';
  const match = new RegExp(language === 'ja' || language === 'ko' ? pattern : '(?<!' + boundary + ')' + pattern + '(?!' + boundary + ')', 'iu').exec(sentence);
  if (match) return { start: match.index, end: match.index + match[0].length };
  if (language !== 'en') return null;

  const words = tokens(sentence);
  const parts = canonical(text).split(' ');
  for (let start = 0; start + parts.length <= words.length; start++) {
    const span = words.slice(start, start + parts.length);
    if (!span.every((word, index) => (canonical(word[0]) === parts[index] ||
        normalizeVocabularyWord(word[0], parts[index]) === normalizeVocabularyWord(parts[index]!)) &&
      (index === 0 || /^\s+$/.test(sentence.slice(span[index - 1]!.index + span[index - 1]![0].length, word.index))))) continue;
    const last = span.at(-1)!;
    return { start: span[0]!.index, end: last.index + last[0].length };
  }
  return null;
}

export function cropQuizSentence(sentence: string, range: ReviewQuiz['range']): Pick<ReviewQuiz, 'sentence' | 'range'> {
  const words = tokens(sentence);
  if (words.length <= 40) return { sentence, range };
  const first = range ? words.findIndex(word => word.index + word[0].length > range.start) : 0;
  const last = range ? words.findLastIndex(word => word.index < range.end) : 14;
  const left = Math.max(0, first - 15);
  const right = Math.min(words.length - 1, last + 15);
  const start = left ? Math.min(words[left]!.index, range?.start ?? Infinity) : 0;
  const stop = right + 1 < words.length ? Math.max(words[right]!.index + words[right]![0].length, range?.end ?? 0) : sentence.length;
  const prefix = start ? '…' : '';
  return {
    sentence: prefix + sentence.slice(start, stop) + (stop < sentence.length ? '…' : ''),
    range: range ? { start: range.start - start + prefix.length, end: range.end - start + prefix.length } : null,
  };
}

function senses(text: string): string[] {
  return text.replace(/[（(][^）)]*[）)]/g, '').split(/[；;，,、/\n]+/).map(meaning => meaning.trim()
    .replace(/^(?:[a-z]{1,8}\.\s*|(?:名词|动词|形容词|副词|介词|短语|语境义|释义)\s*[：:]?\s*)+/i, '').trim()).filter(Boolean);
}
export function coreMeaning(text: string): string { return Array.from(senses(text)[0] ?? '').slice(0, 10).join(''); }
const FUNCTION_CHARACTERS = new Set('的了和与及地得把被之着而于在');
function relatedMeanings(a: string, b: string): boolean {
  if (canonical(a) === canonical(b)) return true;
  const significant = new Set([...a].filter(ch => /\p{Script=Han}/u.test(ch) && !FUNCTION_CHARACTERS.has(ch)));
  return [...b].some(char => significant.has(char));
}

export function spellingDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) next.push(Math.min(next[j]! + 1, row[j + 1]! + 1, row[j]! + Number(a[i] !== b[j])));
    row = next;
  }
  return row[b.length]!;
}

function shuffle(values: string[], seed: string): string[] {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  const shuffled = values.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const index = state % (i + 1);
    [shuffled[i], shuffled[index]] = [shuffled[index]!, shuffled[i]!];
  }
  return shuffled;
}

export function reviewQuizTypes(entry: WordbookEntry, settings: QuizSettings, hasRange: boolean): QuizType[] {
  const repetitions = entry.review?.repetitions ?? 0;
  const enabled = settings.types ?? QUIZ_TYPES;
  const again = settings.retry || entry.review?.lastGrade === 'again' || entry.review?.lastGrade === 'forgot';
  const term = entry.lemma?.trim() || entry.text;
  const spellEligible = entry.kind === 'word' && /^\p{L}{1,80}$/u.test(term) && (entry.review?.fsrs?.stability ?? 0) >= 7;
  const advanced: QuizType[] = spellEligible ? (repetitions % 2 === 1 ? ['spell', 'listen'] : ['listen', 'spell']) : ['listen'];
  const order: QuizType[] = again || repetitions < 2 ? ['meaning'] : repetitions < 4 ? ['cloze', 'meaning'] : [...advanced, 'cloze', 'meaning'];
  return order.filter(type => enabled.includes(type) && (type === 'meaning' || hasRange));
}

export function makeReviewQuiz(entry: WordbookEntry, contexts: QuizContext[], book: QuizCandidate[], dictionary: QuizCandidate[] = [], settings: QuizSettings = {}): ReviewQuiz {
  const repetitions = entry.review?.repetitions ?? 0;
  const context = selectQuizContext(contexts, repetitions, settings.previousContextId);
  const term = entry.lemma?.trim() || entry.text;
  const original = context?.capture.sentence ?? '';
  const fullRange = quizRange(original, entry.text, entry.language) ?? quizRange(original, term, entry.language);
  const detail = cropQuizSentence(original, fullRange);
  const base = { ...detail, ...(context?.id ? { contextId: context.id } : {}), hint: context?.capture.translation ?? '' };
  const meaning = coreMeaning(context?.translation ?? '') || coreMeaning(entry.translation);
  const flashcard: ReviewQuiz = { ...base, type: 'flashcard', options: [], correctIndex: null, answer: context?.translation || entry.translation };
  if (entry.kind === 'sentence') return flashcard;

  const types = reviewQuizTypes(entry, settings, !!fullRange);
  const allSenses = senses((context?.translation ?? '') + '；' + entry.translation);
  const byPart = (item: QuizCandidate) => Number(item.partOfSpeech === entry.partOfSpeech);
  const bookChoices = book.filter(item => item.id !== entry.id && canonical(item.text) !== canonical(term));
  const choices = [...bookChoices.sort((a, b) => byPart(b) - byPart(a)), ...dictionary];
  for (const type of types) {
    if (type === 'spell') return { ...base, type, answer: term, options: [], correctIndex: null };
    const answer = type === 'meaning' ? meaning : term;
    if (!answer) continue;
    const options = [answer];
    const key = canonical(term);
    const ranked = type === 'listen' ? choices.map(item => ({ item, distance: spellingDistance(key, canonical(item.text)) }))
      .filter(({ item, distance }) => distance <= 2 || canonical(item.text).startsWith(key.slice(0, 2)))
      .sort((a, b) => a.distance - b.distance).map(({ item }) => item) : choices;
    for (const candidate of ranked) {
      const gloss = coreMeaning(candidate.translation);
      if (!gloss || allSenses.some(sense => relatedMeanings(sense, gloss))) continue;
      const option = type === 'meaning' ? gloss : candidate.text;
      if (!option.trim() || options.some(item => canonical(item) === canonical(option))) continue;
      options.push(option);
      if (options.length === 4) break;
    }
    if (options.length < 4) continue;
    const shuffled = shuffle(options, [entry.id, repetitions, context?.id, type].join('|'));
    return { ...base, type, answer, options: shuffled, correctIndex: shuffled.indexOf(answer) };
  }
  return flashcard;
}

export function scoreReviewQuiz(result: { correct?: boolean; typed?: string; answer?: string; accepted?: readonly string[]; hinted?: boolean; elapsedMs: number }): ReviewGrade {
  const typed = canonical(result.typed ?? '');
  const targets = [result.answer, ...(result.accepted ?? [])].map(value => canonical(value ?? '')).filter(Boolean);
  const correct = result.typed === undefined ? result.correct : targets.includes(typed);
  if (correct) return result.hinted || result.elapsedMs > 15_000 ? 'hard' : 'good';
  if (typed && targets.some(target => spellingDistance(typed, target) === 1)) return 'hard';
  return 'again';
}
