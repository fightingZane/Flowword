import { describe, expect, it } from 'vitest';
import type { WordbookEntry } from '../src/core/types';
import { ANKI_FIELDS, ankiCsv, ankiFields, exportAnki, type AnkiRequest } from '../src/services/anki';

const entry: WordbookEntry = { id: 'word:learn', text: 'learn', lemma: 'learn', kind: 'word', translation: '学习', partOfSpeech: 'v.', tags: [], examTags: [],
  createdAt: 1, updatedAt: 1, contexts: [{ sentence: 'Learn <fast>, please.', source: { kind: 'desktop', desktop: { method: 'subtitle', process: 'msedge' } }, title: 'Test', translation: '请快速学习。' }] };

describe('Anki 导出', () => {
  it('原句加粗而 HTML 转义，CSV 可直接识别字段', () => {
    expect(ankiFields(entry, 'card.jpg')).toMatchObject({ 原句: '<b>Learn</b> &lt;fast&gt;, please.', 图片: '<img src="card.jpg">', 来源: '桌面 · msedge · Test' });
    expect(ankiCsv([entry])).toContain('#html:true\r\n#columns:' + ANKI_FIELDS.join(','));
    expect(ankiCsv([entry])).toContain('"<b>Learn</b> &lt;fast&gt;, please."');
  });
  it('首次创建笔记类型、上传两张图片，三卡重复导出只更新', async () => {
    let model = false;
    let deck = false;
    const notes = new Map<string, number>();
    const images = new Set<string>();
    const request: AnkiRequest = async (action, value) => {
      const args = value as any;
      switch (action) {
        case 'modelNames': return model ? ['FlowWord'] : [];
        case 'createModel': model = true; expect(args.inOrderFields).toEqual(ANKI_FIELDS); return {};
        case 'modelFieldNames': return ANKI_FIELDS;
        case 'deckNames': return deck ? ['FlowWord'] : [];
        case 'createDeck': deck = true; return 1;
        case 'findNotes': { const id = notes.get(args.query); return id ? [id] : []; }
        case 'notesInfo': return [{ modelName: 'FlowWord' }];
        case 'storeMediaFile': images.add(args.filename); return args.filename;
        case 'addNote': { const key = 'tag:' + args.note.tags[1]; expect(notes.has(key)).toBe(false); notes.set(key, notes.size + 1); return notes.size; }
        case 'updateNoteFields': expect(args.note.id).toBeGreaterThan(0); return null;
        default: throw new Error(action);
      }
    };
    const rows = [entry, { ...entry, text: 'caption', id: 'word:caption' }, { ...entry, text: 'screen', id: 'word:screen' }].map((value, index) => ({ entry: value, ...(index ? { picture: 'YWJj' } : {}) }));
    const config = { deck: 'FlowWord', model: 'FlowWord' };
    expect(await exportAnki(request, rows, config)).toEqual({ added: 3, updated: 0, failed: [] });
    expect(await exportAnki(request, rows, config)).toEqual({ added: 0, updated: 3, failed: [] });
    expect(notes.size).toBe(3);
    expect(images.size).toBe(2);
  });
});
