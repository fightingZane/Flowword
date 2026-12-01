import { expect, it } from 'vitest';
import { cropQuizSentence, makeReviewQuiz, quizRange, scoreReviewQuiz, selectQuizContext, type QuizContext } from '../src/core/review-quiz';
import type { WordbookEntry } from '../src/core/types';

const entry: WordbookEntry = { id: 'word:rookie', kind: 'word', text: 'rookie', lemma: 'rookie', translation: '新手；菜鸟',
  partOfSpeech: 'noun', examTags: [], tags: [], createdAt: 1, updatedAt: 1, contexts: [] };
const contexts: QuizContext[] = [
  { id: 'first', translation: '初学者；菜鸟', capture: { sentence: 'The rookies went home.', translation: '新人们回家了。' } },
  { id: 'second', translation: '新人', capture: { sentence: 'She is a rookie.' } },
  { id: 'third', translation: '新兵', capture: { sentence: 'Every rookie practices.' } },
];
const distractors = [
  { text: 'rocky', translation: '岩石多的' },
  { text: 'rookery', translation: '鸟类繁殖地' },
  { text: 'rook', translation: '白嘴鸦' },
  { text: 'cookie', translation: '饼干' },
  { text: 'bookie', translation: '赌注经纪人' },
];
const reviewed = (repetitions: number) => ({ ...entry, review: { dueAt: 1, intervalDays: 7, repetitions, lapses: 0,
  fsrs: { stability: 8, difficulty: 4, state: 2 as const, learningSteps: 0, scheduledDays: 7 } } });

it('完整词边界、复数、不规则词形和短语第一个词的原形', () => {
  for (const [sentence, word, expected] of [['The rookies went.', 'rookie', 'rookies'], ['She went.', 'go', 'went'], ['We gave up.', 'give up', 'gave up'], ['They kept giving up.', 'give up', 'giving up']] as const) {
    const range = quizRange(sentence, word);
    expect(range && sentence.slice(range.start, range.end)).toBe(expected);
  }
  expect(quizRange('I understand it.', 'stand')).toBeNull();
  expect(quizRange('休みの日に図書館へ行く。', '図書館', 'ja')).toMatchObject({ start: 5, end: 8 });
});

it('按次数轮换原句，答错重考时避开上一条，无原句或没匹配位置仍可选义', () => {
  expect([0, 1, 2].map(repetitions => selectQuizContext(contexts, repetitions)?.id)).toEqual(['first', 'second', 'third']);
  expect(selectQuizContext(contexts, 0, 'first')?.id).toBe('second');
  expect(selectQuizContext(contexts.slice(0, 1), 0, 'first')?.id).toBe('first');
  expect(makeReviewQuiz(entry, [{ capture: { sentence: 'They practiced.' } }], distractors)).toMatchObject({ type: 'meaning', range: null });
  expect(makeReviewQuiz(entry, [], distractors)).toMatchObject({ type: 'meaning', sentence: '', range: null });
  expect(makeReviewQuiz({ ...entry, kind: 'sentence' }, contexts, distractors)).toMatchObject({ type: 'flashcard' });
});

it('取这句的义项，排除词条自身、其他义项、近义和重复选项', () => {
  const candidates = [
    { id: entry.id, text: 'another spelling', translation: '译本' },
    { text: 'novice', translation: '学徒' },
    { text: 'freshman', translation: '新生' },
    { text: 'fledgling', translation: '菜鸟' },
    { text: 'clinic', translation: 'n. （医疗）诊所；诊室' },
    { text: 'department', translation: '诊所' },
    ...distractors,
  ];
  const quiz = makeReviewQuiz(entry, contexts, candidates);
  expect(quiz.type).toBe('meaning');
  expect(quiz.options[quiz.correctIndex!]).toBe('初学者');
  expect(quiz.options).toContain('诊所');
  expect(quiz.options).toHaveLength(4);
  expect(new Set(quiz.options).size).toBe(4);
  expect(quiz.options).not.toEqual(expect.arrayContaining(['译本', '学徒', '新生', '菜鸟']));
  for (const wrong of ['译本', '学徒', '新生', '菜鸟']) expect(quiz.options).not.toContain(wrong);
});

it('从词本和词典凑选项，并根据熟练度与开关降级', () => {
  expect(makeReviewQuiz(entry, contexts, [], distractors).type).toBe('meaning');
  expect(makeReviewQuiz(entry, contexts, [], []).type).toBe('flashcard');
  expect(makeReviewQuiz(reviewed(2), contexts, distractors).type).toBe('cloze');
  expect(makeReviewQuiz(reviewed(4), contexts, distractors).type).toBe('listen');
  expect(makeReviewQuiz(reviewed(4), contexts, distractors, [], { types: ['meaning', 'cloze', 'spell'] }).type).toBe('spell');
  expect(makeReviewQuiz(reviewed(5), contexts, distractors).type).toBe('spell');
  expect(makeReviewQuiz({ ...reviewed(5), kind: 'phrase' }, contexts, distractors).type).toBe('listen');
  expect(makeReviewQuiz(reviewed(5), contexts, distractors, [], { types: ['meaning', 'cloze'] }).type).toBe('cloze');
  expect(makeReviewQuiz(reviewed(5), contexts, distractors, [], { retry: true }).type).toBe('meaning');
  expect(makeReviewQuiz(reviewed(5), contexts, distractors, [], { types: [] }).type).toBe('flashcard');
});

it('长句截取后保留可用的 UTF-16 位置和目标词', () => {
  const original = '😀 ' + 'before '.repeat(22) + 'rookies ' + 'after '.repeat(22);
  const result = cropQuizSentence(original, quizRange(original, 'rookie'));
  expect(result.sentence.startsWith('…')).toBe(true);
  expect(result.sentence.endsWith('…')).toBe(true);
  expect(result.sentence.slice(result.range?.start, result.range?.end)).toBe('rookies');
  expect(result.sentence.split(' ')).toHaveLength(31);
});

it('自动评分覆盖 15 秒边界、提示、错一个字母和放弃', () => {
  expect(scoreReviewQuiz({ correct: true, elapsedMs: 15_000 })).toBe('good');
  expect(scoreReviewQuiz({ correct: true, elapsedMs: 15_001 })).toBe('hard');
  expect(scoreReviewQuiz({ correct: true, elapsedMs: 1, hinted: true })).toBe('hard');
  expect(scoreReviewQuiz({ typed: 'ROOKIE', answer: 'rookie', elapsedMs: 1 })).toBe('good');
  expect(scoreReviewQuiz({ typed: 'don’t', answer: "don't", elapsedMs: 1 })).toBe('good');
  expect(scoreReviewQuiz({ typed: 'rookies', answer: 'rookie', accepted: ['rookies'], elapsedMs: 1 })).toBe('good');
  expect(scoreReviewQuiz({ typed: 'RookieS', answer: 'rookie', elapsedMs: 1 })).toBe('hard');
  expect(scoreReviewQuiz({ typed: 'ro', answer: 'rookie', elapsedMs: 1 })).toBe('again');
  expect(scoreReviewQuiz({ typed: '', answer: 'rookie', elapsedMs: 1 })).toBe('again');
});
