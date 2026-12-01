import { expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { detectLanguage, sanitizeLanguageSettings, type LanguageCode } from '../src/core/languages';
import { requestCloud, requestCloudBlocks } from '../src/services/cloud';
import { requestTranslation } from '../src/services/translation';
import { requestLookup } from '../src/services/lookup';
import { learningRequest } from '../src/services/learning-background';
import { gradeReview, importBackup, exportBackup, saveEntry, entryOccurrences, batchEntries, bookSummary, queryEntries, validateEntry } from '../src/storage/wordbook';

const values = vi.hoisted(() => ({ language: undefined as unknown }));
vi.mock('wxt/browser', () => ({ browser: {
  storage: { local: { get: async () => ({ 'flowword.language.v1': values.language, 'flowword.onlineTranslation.v1': true }) } },
  permissions: { contains: async () => true },
} }));
import { saveProvider } from '../src/storage/provider';
const config = { mode: 'cloud' as const, endpoint: 'https://fixture.test/chat', model: 'test', apiKey: 'fixture-only', prefetch: false };
const cloudReply = (payload: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }));

it('归一配置，按文字体系和范围内提示词识别，歧义使用主学语言', () => {
  const settings = sanitizeLanguageSettings({ enabled: ['ko', 'none', 'en', 'en', 'fr', 'es', 'de', 'ru', 'ja'], primary: 'fr', target: 'zh-TW' });
  expect(settings.enabled).toEqual(['en', 'fr', 'de', 'es', 'ru', 'ja', 'ko']);
  expect(sanitizeLanguageSettings({ enabled: ['none'], primary: 'fr' })).toEqual({ enabled: ['en'], primary: 'en', detect: 'auto', target: 'zh-CN' });
  const cases: Array<[string, LanguageCode | null]> = [['東京都へ行きます', 'ja'], ['한국어를 공부합니다', 'ko'], ['Это очень интересный текст', 'ru'],
    ['纯中文 不处理', null], ['The word is in the text', 'en'], ['Le café est très près', 'fr'], ['Das ist ein schöner Tag', 'de'],
    ['¿Dónde está el niño?', 'es'], ['die', 'fr'], ['lorem ipsum', 'fr'], ['123', null]];
  for (const [text, expected] of cases) expect(detectLanguage(text, settings), text).toBe(expected);
  expect(detectLanguage('Это по-русски', sanitizeLanguageSettings({ enabled: ['en', 'fr'] }))).toBeNull();
  expect(detectLanguage('just a word', sanitizeLanguageSettings({ enabled: ['ja', 'ko'] }))).toBeNull();
  expect(detectLanguage('the word is in English', { ...settings, detect: 'primary' })).toBe('fr');
  expect(detectLanguage('これは日本語', { ...settings, detect: 'primary' })).toBeNull();
  expect(detectLanguage('que', { ...settings, primary: 'ja' })).toBe('en');
});

it('校验词条 ID，保留旧备份、排序分页与改语言合并时的进度和出处', async () => {
  const word = (text: string, translation: string, language?: LanguageCode) => ({ kind: 'word', text, language, translation });
  expect(validateEntry(word('Die', '停止生命')).id).toBe('word:die');
  expect(validateEntry(word('Die', '冠词', 'de')).id).toBe('word:de:die');
  expect(validateEntry({ ...word('Die', ''), language: 'invalid' }).language).toBe('en');
  expect((await bookSummary()).languages).toEqual([]);
  await importBackup({ version: 5, entries: [word('alpha', '甲')], archive: { sources: [], captures: [], occurrences: [] } });
  const old = await saveEntry({ ...word('die', '死亡'), contexts: [{ sentence: 'Plants die without water.', url: 'https://example.test/one', time: 1 }] });
  const german = await saveEntry({ ...word('die', '冠词', 'de'), contexts: [{ sentence: 'Das ist die Stadt.', url: 'https://example.test/two', time: 2 }] });
  const progress = await gradeReview(old.id, 'good');
  await saveEntry(word('café', '咖啡', 'fr'));
  await saveEntry(word('りんご', '苹果', 'ja'));
  expect((await bookSummary()).languages).toEqual([{ code: 'en', count: 2 }, { code: 'fr', count: 1 }, { code: 'de', count: 1 }, { code: 'ja', count: 1 }]);
  expect((await queryEntries({ groupByLanguage: true, sort: 'alphabet', offset: 1, limit: 3 })).entries.map(item => item.id))
    .toEqual(['word:die', 'word:fr:café', 'word:de:die']);
  expect((await queryEntries({ language: 'en' })).entries.map(item => item.language)).toEqual(['en', 'en']);
  await batchEntries([old.id, german.id], { language: 'de' });
  const de = await queryEntries({ language: 'de' });
  expect(de.entries).toHaveLength(1);
  expect(de.entries[0]).toMatchObject({ id: german.id, language: 'de', review: progress });
  expect((await entryOccurrences(german.id)).map(row => row.capture.sentence).sort()).toEqual(['Das ist die Stadt.', 'Plants die without water.']);
  expect(await entryOccurrences(old.id)).toEqual([]);
  const exported = await exportBackup();
  expect(exported.version).toBe(5);
  expect(exported.entries.find(entry => entry.id === german.id)?.language).toBe('de');
  await importBackup(exported);
  expect(await entryOccurrences(german.id)).toHaveLength(2);
});

it('调整模型及 MyMemory 的源语言和译文语言，支持日语的无空格表达及查词', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockImplementationOnce(async () => cloudReply({ expressions: [{ text: '図書館', meaning: '圖書館', reason: '閱讀場所' }] }))
    .mockImplementationOnce(async () => cloudReply({ translations: [{ id: '1', translation: '圖書館' }] }))
    .mockImplementationOnce(async () => cloudReply({ translation: '圖書館', examples: [{ sentence: '図書館へ行く。', translation: '前往圖書館。' }] }))
    .mockImplementationOnce(async () => new Response(JSON.stringify({ responseStatus: 200, responseData: { translatedText: '圖書館へ前進' } })));
  const pair = { source: 'ja', target: 'zh-TW' } as const;
  expect(await requestCloud(config, '図書館へ行く。', [], 'context', fetcher, undefined, undefined, pair)).toMatchObject({ expressions: [{ text: '図書館' }] });
  expect(await requestCloudBlocks(config, [{ id: '1', text: '図書館へ行く。' }], fetcher, undefined, pair)).toEqual({ '1': '圖書館' });
  expect(await requestLookup(config, '図書館', undefined, fetcher, pair)).toMatchObject({ translation: '圖書館' });
  for (const [, init] of fetcher.mock.calls.slice(0, 3)) {
    expect(init?.body).toEqual(expect.stringContaining('Japanese'));
    expect(init?.body).toEqual(expect.stringContaining('Traditional Chinese'));
    expect(init?.body).not.toEqual(expect.stringContaining('vapor chamber'));
  }
  expect(await requestTranslation('図書館へ行く。', fetcher, undefined, pair)).toBe('圖書館へ前進');
  expect((fetcher.mock.calls[3]![0] as URL).searchParams.get('langpair')).toBe('ja|zh-TW');
});

it('翻译缓存按源和目标区分，命中时也返回语言代码', async () => {
  await saveProvider(config);
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => cloudReply({
    translation: String(init?.body).includes('Traditional Chinese') ? '繁體譯文' : '简体译文',
  }));
  vi.stubGlobal('fetch', fetcher);
  try {
    const text = 'die';
    values.language = { enabled: ['en', 'de'], primary: 'en' };
    expect(await learningRequest(text, [], 'translate')).toMatchObject({ language: 'en', cached: false, translation: '简体译文' });
    values.language = { enabled: ['en', 'de'], primary: 'de' };
    expect(await learningRequest(text, [], 'translate')).toMatchObject({ language: 'de', cached: false });
    values.language = { enabled: ['en', 'de'], primary: 'de', target: 'zh-TW' };
    expect(await learningRequest(text, [], 'translate')).toMatchObject({ language: 'de', cached: false, translation: '繁體譯文' });
    expect(await learningRequest(text, [], 'translate')).toMatchObject({ language: 'de', cached: true, translation: '繁體譯文' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally { values.language = undefined; vi.unstubAllGlobals(); }
});
