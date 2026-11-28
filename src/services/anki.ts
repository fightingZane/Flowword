import type { WordbookEntry } from '../core/types';

export const ANKI_FIELDS = ['词语', '原句', '译文', '语境释义', '来源', '图片', '备注'] as const;
export type AnkiField = typeof ANKI_FIELDS[number];
export type AnkiRequest = (action: string, params?: object) => Promise<unknown>;
export interface AnkiConfig { deck: string; model: string; fields?: Partial<Record<AnkiField, string>> }
interface AnkiRow { entry: WordbookEntry; picture?: string }
type NoteFields = Record<AnkiField, string>;

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!).replace(/\r?\n/g, '<br>');
const clip = (value: unknown) => typeof value === 'string' ? value : '';

// ankiFields 准备可安全渲染的 Anki HTML，按文本位置给原句词语加粗
export function ankiFields(entry: WordbookEntry, image = ''): NoteFields {
  const context = entry.contexts?.at(-1);
  const term = clip(entry.text);
  const sentence = clip(context?.sentence) || term;
  const index = term.length > 0 ? sentence.toLowerCase().indexOf(term.toLowerCase()) : -1;
  const highlighted = index < 0 ? escape(sentence) : escape(sentence.slice(0, index)) + '<b>' + escape(sentence.slice(index, index + term.length)) + '</b>' + escape(sentence.slice(index + term.length));
  const source = context?.source?.kind === 'desktop' ? ['桌面', context.source.desktop?.process, context.title].filter(Boolean).join(' · ') : [context?.title, context?.url].filter(Boolean).join(' · ');
  return { 词语: escape(term), 原句: highlighted, 译文: escape(clip(context?.translation) || (entry.kind === 'sentence' ? clip(entry.translation) : '')),
    语境释义: escape(clip(entry.translation)), 来源: escape(source), 图片: image ? '<img src="' + escape(image) + '">' : '',
    备注: escape([entry.partOfSpeech, ...(entry.tags ?? [])].filter(Boolean).join(' · ')) };
}

// ankiCsv 生成 Anki 文本导入文件，声明分隔符及 HTML 字段
export function ankiCsv(entries: WordbookEntry[]): string {
  return '#separator:Comma\r\n#html:true\r\n#columns:' + ANKI_FIELDS.join(',') + '\r\n' +
    entries.map((entry) => {
      const fields = ankiFields(entry);
      return ANKI_FIELDS.map((field) => '"' + fields[field].replace(/"/g, '""') + '"').join(',');
    }).join('\r\n') + '\r\n';
}

async function entryTag(id: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
  return 'flowword_' + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// exportAnki 创建或更新所选词条的卡片，以稳定标签查重，不依赖词语或牌组名称
export async function exportAnki(request: AnkiRequest, rows: AnkiRow[], config: AnkiConfig) {
  const models = await request('modelNames') as string[];
  if (!models.includes(config.model)) {
    if (config.model !== 'FlowWord') throw new Error('Anki 中没有这个笔记类型，请在设置中重新选择');
    await request('createModel', {
      modelName: 'FlowWord', inOrderFields: ANKI_FIELDS, isCloze: false,
      cardTemplates: [{ Name: 'FlowWord', Front: '{{原句}}', Back: '{{FrontSide}}<hr id=answer>{{译文}}<p>{{语境释义}}</p>{{图片}}<p>{{来源}}</p>' }],
    });
  }
  const available = await request('modelFieldNames', { modelName: config.model }) as string[];
  const mapping = ANKI_FIELDS.flatMap((field) => {
    const target = config.model === 'FlowWord' ? field : config.fields?.[field];
    return target ? [[field, target] as const] : [];
  });
  const names = mapping.map(([, target]) => target);
  if (names.length === 0 || !names.includes(available[0]!) || new Set(names).size !== names.length || names.some((label) => !available.includes(label)))
    throw new Error('Anki 字段映射无效，请确认目标字段唯一并映射笔记类型的第一个字段');
  const decks = await request('deckNames') as string[];
  if (!decks.includes(config.deck)) {
    if (config.deck !== 'FlowWord') throw new Error('Anki 中没有这个牌组，请在设置中重新选择');
    await request('createDeck', { deck: config.deck });
  }
  let added = 0;
  let updated = 0;
  const failed: { text: string; error: string }[] = [];
  for (const { entry, picture } of rows) {
    try {
      const tag = await entryTag(entry.id);
      const ids = await request('findNotes', { query: 'tag:' + tag }) as number[];
      if (ids.length > 1) throw new Error('Anki 中有多个相同编号的笔记，请先处理重复笔记');
      if (ids.length > 0) {
        const notes = await request('notesInfo', { notes: ids }) as { modelName: string }[];
        if (notes[0]?.modelName !== config.model) throw new Error('已同步的笔记属于其他笔记类型，请先在 Anki 中转换笔记类型');
      }
      const image = picture && mapping.some(([field]) => field === '图片')
        ? clip(await request('storeMediaFile', { filename: tag + '.jpg', data: picture })) : '';
      const values = ankiFields(entry, image);
      const fields = Object.fromEntries(mapping.filter(([field]) => field !== '图片' || image || ids.length === 0).map(([field, target]) => [target, values[field]]));
      if (ids.length > 0) {
        await request('updateNoteFields', { note: { id: ids[0], fields } });
        updated++;
      } else {
        await request('addNote', { note: { deckName: config.deck, modelName: config.model, fields, tags: ['FlowWord', tag], options: { allowDuplicate: true } } });
        added++;
      }
    } catch (error) { failed.push({ text: entry.text, error: error instanceof Error ? error.message : '导出失败' }); }
  }
  return { added, updated, failed };
}
