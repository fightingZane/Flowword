import { createEmptyCard, fsrs, Rating } from 'ts-fsrs';
import type { ReviewGrade, ReviewState } from './types';

const scheduler = fsrs();
const ratings = { forgot: Rating.Again, uncertain: Rating.Hard, remember: Rating.Good,
  again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy } as const;

export function isReviewGrade(value: unknown): value is ReviewGrade {
  return typeof value === 'string' && Object.hasOwn(ratings, value);
}

// scheduleReview 保留旧卡原有到期日，用户用新评分后再建立 FSRS 记忆状态
export function scheduleReview(previous: ReviewState | undefined, grade: ReviewGrade, now: number): ReviewState {
  if (!previous?.fsrs && (grade === 'forgot' || grade === 'uncertain' || grade === 'remember')) {
    const repetitions = grade === 'remember' ? (previous?.repetitions ?? 0) + 1 : 0;
    const intervalDays = grade === 'remember' ? [1, 3, 7, 14, 30][Math.min(repetitions - 1, 4)]! : 1;
    return { dueAt: now + intervalDays * 86400000, lastReviewedAt: now, intervalDays, repetitions,
      lapses: (previous?.lapses ?? 0) + Number(grade === 'forgot'), lastGrade: grade };
  }
  const memory = previous?.fsrs;
  const card = previous && memory ? {
    due: new Date(previous.dueAt), last_review: previous.lastReviewedAt ? new Date(previous.lastReviewedAt) : undefined,
    reps: previous.repetitions, lapses: previous.lapses, state: memory.state, stability: memory.stability,
    difficulty: memory.difficulty, learning_steps: memory.learningSteps, scheduled_days: memory.scheduledDays,
  } : { ...createEmptyCard(now), lapses: previous?.lapses ?? 0, reps: previous?.repetitions ?? 0 };
  const next = scheduler.next(card, now, ratings[grade]).card;
  const dueAt = next.due.getTime();
  const legacyGrade = grade === 'again' ? 'forgot' : grade === 'hard' ? 'uncertain' : grade === 'good' || grade === 'easy' ? 'remember' : grade;
  return {
    dueAt, lastReviewedAt: now, intervalDays: (dueAt - now) / 86400000, repetitions: next.reps, lapses: next.lapses, lastGrade: legacyGrade,
    fsrs: { stability: next.stability, difficulty: next.difficulty, state: next.state, learningSteps: next.learning_steps, scheduledDays: next.scheduled_days },
  };
}
