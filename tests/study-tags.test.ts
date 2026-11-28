import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageData: Record<string, unknown> = {};
const dictionaryData: Record<string, { translation: string; phonetic: string; exams?: string[] }> = {
  abandon: { translation: 'vt. 放弃, 抛弃\nn. 放任', phonetic: 'əˈbændən', exams: ['cet4', 'cet6', 'ky', 'ielts', 'toefl'] },
  carry: { translation: 'vt. 携带, 搬运', phonetic: 'ˈkæri', exams: ['cet4'] },
  affect: { translation: 'vt. 影响', phonetic: 'əˈfekt', exams: ['cet4', 'cet6'] },
  'take advantage of': { translation: '利用', phonetic: '' },
};
let savedEntriesMock: Array<{ examTags?: string[] }> = [];

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: storageData[key] }),
        set: async (patch: Record<string, unknown>) => { Object.assign(storageData, patch); },
      },
    },
  },
}));

vi.mock('../src/services/offline-dictionary', () => ({
  offlineMeaning: async (text: string) => dictionaryData[String(text).toLowerCase()],
}));

vi.mock('../src/storage/wordbook', () => ({
  allEntries: async () => savedEntriesMock,
}));

import { recommendStudyTags, studyTagSettings, updateStudyTags } from '../src/services/study-tags';

describe('study-tags 自动推荐考点分类', () => {
  beforeEach(() => {
    for (const key of Object.keys(storageData)) delete storageData[key];
    savedEntriesMock = [];
  });

  it('视频字幕收藏 carry out 推荐短语动词和听力理解', async () => {
    const rec = await recommendStudyTags({
      kind: 'phrase',
      text: 'carry out',
      lemma: 'carry out',
      contexts: [{ source: { kind: 'video' }, sentence: 'We need to carry out the plan.' }],
    });
    expect(rec['短语动词']).toBeTruthy();
    expect(rec['听力理解']).toBeTruthy();
  });

  it('强调句推荐语法结构并注明句型', async () => {
    const rec = await recommendStudyTags({
      kind: 'sentence',
      text: 'It is the details that matter.',
    });
    expect(rec['语法结构']).toContain('强调句');
  });

  it('易混词推荐词义辨析', async () => {
    const rec = await recommendStudyTags({
      kind: 'word',
      text: 'affect',
      lemma: 'affect',
    });
    expect(rec['词义辨析']).toContain('affect / effect');
  });

  it('考试级别按目标考试多选推荐；未设目标时从历史收藏推断，无历史不推荐', async () => {
    const none = await recommendStudyTags({ kind: 'word', text: 'abandon', lemma: 'abandon' });
    expect(none['六级']).toBeUndefined();
    expect(none['雅思']).toBeUndefined();

    savedEntriesMock = [{ examTags: ['雅思'] }, { examTags: ['雅思'] }, { examTags: ['六级'] }];
    const inferred = await recommendStudyTags({ kind: 'word', text: 'abandon', lemma: 'abandon' });
    expect(inferred['雅思']).toContain('历史收藏');
    expect(inferred['六级']).toBeUndefined();

    await updateStudyTags(undefined, [], { targets: ['六级', '托福'] });
    const targeted = await recommendStudyTags({ kind: 'word', text: 'abandon', lemma: 'abandon' });
    expect(targeted['六级']).toBeTruthy();
    expect(targeted['托福']).toBeTruthy();
    expect(targeted['雅思']).toBeUndefined();
  });

  it('连续取消 3 次后不再推荐，可重置恢复，关闭总开关后不推荐', async () => {
    await updateStudyTags(undefined, ['固定搭配']);
    await updateStudyTags(undefined, ['固定搭配']);
    await updateStudyTags(undefined, ['固定搭配']);
    const suppressed = await recommendStudyTags({ kind: 'phrase', text: 'take advantage of', lemma: 'take advantage of' });
    expect(suppressed['固定搭配']).toBeUndefined();

    await updateStudyTags(undefined, [], { resetDismissed: true });
    const restored = await recommendStudyTags({ kind: 'phrase', text: 'take advantage of', lemma: 'take advantage of' });
    expect(restored['固定搭配']).toBeTruthy();

    await updateStudyTags(undefined, [], { enabled: false });
    expect((await studyTagSettings()).enabled).toBe(false);
    expect(await recommendStudyTags({ kind: 'phrase', text: 'carry out' })).toEqual({});
  });
});
