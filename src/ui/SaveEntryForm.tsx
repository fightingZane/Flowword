import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import type { WordbookEntry } from '../core/types';
import { EXAM_TAGS } from '../services/study-tags';
import { updateStudyTags } from '../services/study-tags';

export { EXAM_TAGS };
export const PARTS = ['未分类', '名词', '动词', '形容词', '副词', '介词', '连词', '代词', '短语', '句子', '其他'];

// SaveEntryForm 编辑一条收藏，draft 为草稿，editing 区分修改已有条目，cancelLabel 说明返回到哪里
// onSave 失败时保留输入并就地提示，onCancel 不保存任何修改
export function SaveEntryForm({ draft, onSave, onCancel, editing = false, cancelLabel = '返回翻译' }: { draft: WordbookEntry; onSave(value: WordbookEntry): Promise<void>; onCancel(): void; editing?: boolean; cancelLabel?: string }) {
  const [entry, setEntry] = useState(draft);
  const [tags, setTags] = useState(draft.tags.join('，'));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [recommended, setRecommended] = useState<Record<string, string>>({});
  const recommendations = useRef<Record<string, string>>({});
  const touched = useRef(new Set<string>());
  useEffect(() => {
    if (editing) return;
    let active = true;
    void browser.runtime.sendMessage({ type: 'FLOWWORD_STUDY_TAGS', entry: { kind: entry.kind, text: entry.text, lemma: entry.lemma, translation: entry.translation, contexts: entry.contexts.slice(-1) } })
      .then(result => {
        if (!active || !result?.ok || !result.recommendations) return;
        const previous = recommendations.current;
        const next = result.recommendations as Record<string, string>;
        recommendations.current = next;
        setRecommended(next);
        setEntry(current => ({ ...current, examTags: [...new Set([
          ...current.examTags.filter(tag => !previous[tag] || touched.current.has(tag) || draft.examTags.includes(tag)),
          ...Object.keys(next).filter(tag => !touched.current.has(tag)),
        ])] }));
      }).catch(() => {});
    return () => { active = false; };
  }, [editing, draft, entry.kind, entry.text, entry.lemma, entry.translation, entry.contexts]);
  return <form className="fw-save-form" onSubmit={(event) => {
    event.preventDefault(); setSaving(true); setError('');
    const ignored = Object.keys(recommended).filter(tag => touched.current.has(tag) && !entry.examTags.includes(tag));
    void onSave({ ...entry, tags: tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean) })
      .then(() => { if (ignored.length) void updateStudyTags(undefined, ignored).catch(() => {}); })
      .catch((error) => setError(error instanceof Error ? error.message : '保存失败')).finally(() => setSaving(false));
  }}>
    <h2>{editing ? '编辑收藏' : '加入单词本'}</h2>
    <p className="fw-settings-intro">{Object.keys(recommended).length > 0 ? '已按词表和句型推荐考点，可修改，可同时属于多个分类' : '词汇类型与考点由你选择，可同时属于多个分类'}</p>
    <label>原文<textarea aria-label="原文" lang="en" rows={draft.text.length > 60 ? 3 : 1} required value={entry.text} maxLength={2000} onChange={(event) => setEntry({ ...entry, text: event.target.value, lemma: event.target.value })} /></label>
    <label>中文释义 / 译文<textarea aria-label="中文释义 / 译文" rows={2} value={entry.translation} maxLength={6000} placeholder="可填写自己的理解" onChange={(event) => setEntry({ ...entry, translation: event.target.value })} /></label>
    <div className="fw-form-row"><label>条目类型<select aria-label="条目类型" value={entry.kind} onChange={(event) => setEntry({ ...entry, kind: event.target.value as WordbookEntry['kind'] })}><option value="word">单词</option><option value="phrase">短语</option><option value="sentence">语句</option></select></label>
      <label>词汇类型<select aria-label="词汇类型" value={entry.partOfSpeech} onChange={(event) => setEntry({ ...entry, partOfSpeech: event.target.value })}>{[...new Set([...PARTS, entry.partOfSpeech])].map((part) => <option key={part}>{part}</option>)}</select></label></div>
    <fieldset><legend>考点 / 考试分类 · 多选</legend><div className="fw-tag-options">{EXAM_TAGS.map((tag) => <label key={tag} title={recommended[tag]}><input aria-label={tag} type="checkbox" checked={entry.examTags.includes(tag)} onChange={(event) => { touched.current.add(tag); setEntry({ ...entry, examTags: event.target.checked ? [...entry.examTags, tag] : entry.examTags.filter((value) => value !== tag) }); }} />{tag}{recommended[tag] && <small aria-hidden="true"> 荐</small>}</label>)}</div>{Object.keys(recommended).length > 0 && <p className="fw-selection-muted">推荐：{Object.entries(recommended).map(([tag, reason]) => `${tag}（${reason}）`).join(' · ')}</p>}</fieldset>
    <label>自定义标签<input aria-label="自定义标签" value={tags} placeholder="用逗号分隔，例如：SQL，工作表达" onChange={(event) => setTags(event.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <div className="fw-save-actions"><button type="button" className="fw-retry" onClick={onCancel}>{cancelLabel}</button><button type="submit" className="fw-primary" disabled={saving}>{saving ? '正在保存' : '保存到单词本'}</button></div>
  </form>;
}
