import { useEffect, useRef, useState } from 'react';
import { browser } from './browser';
import { FlowMark, Icon } from '../../src/ui/Icons';
import { Headword } from '../../src/ui/Headword';
import { SaveEntryForm } from '../../src/ui/SaveEntryForm';
import { SpeechButton } from '../../src/ui/SpeechButton';
import { SentenceAnalysis } from '../../src/ui/SentenceAnalysis';
import { ExitMotion, pickerOpen, useEntrance } from '../../src/ui/motion';
import type { WordbookEntry } from '../../src/core/types';
import '../../src/ui/floating.css';

const bridge = (window as any).flowwordDesktop;

interface DictionaryResult { word: string; phonetic: string; translation: string; found: boolean }
interface AiLookupResult { translation: string; examples: { sentence: string; translation: string }[] }
interface OpenSite { id: number; origin: string; url: string; title: string }
interface ProviderInfo { mode?: string; model?: string; configured?: boolean }

const QUICK_SITES = [
  { label: 'YouTube', url: 'https://www.youtube.com' },
  { label: 'BBC Learning', url: 'https://www.bbc.co.uk/learningenglish' },
  { label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Main_Page' },
  { label: 'TED Talks', url: 'https://www.ted.com/talks' },
];

const SHORTCUT_ITEMS: { key: string; label: string; fallback: string }[] = [
  { key: 'capture', label: '屏幕框选 OCR', fallback: 'Control+Alt+F9' },
  { key: 'toggle-playback', label: '视频暂停 / 继续', fallback: 'Control+Alt+F8' },
  { key: 'repeat-sentence', label: '重听当前字幕句', fallback: 'Control+Alt+F7' },
];

// formatKeyBadge 把 Electron 组合键拆成按键文字，shortcut 为已注册组合，只用于显示
function formatKeyBadge(shortcut: string): string[] {
  return shortcut.split('+').map((part) => (part === 'Control' || part === 'CommandOrControl' ? 'Ctrl' : part));
}

// newEntry 创建桌面收藏草稿，kind 与 text 来自当前结果，没有真实来源时不伪造语境
function newEntry(kind: WordbookEntry['kind'], text: string, translation: string, partOfSpeech: string, tags: string[]): WordbookEntry {
  const now = Date.now();
  return { id: '', kind, text, lemma: text, translation, partOfSpeech, tags, examTags: [], contexts: [], createdAt: now, updatedAt: now };
}

// DesktopHome 桌面学习主面板，集中提供离线查词、截图与文本翻译、学习浏览器和 PDF 入口
export function DesktopHome() {
  const [word, setWord] = useState('');
  const [dictResult, setDictResult] = useState<DictionaryResult | null>(null);
  const [aiResult, setAiResult] = useState<AiLookupResult | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const [text, setText] = useState('');
  const [translation, setTranslation] = useState('');
  const [translationError, setTranslationError] = useState('');
  const [translating, setTranslating] = useState(false);
  const [notice, setNotice] = useState('');
  const [noticeKind, setNoticeKind] = useState<'info' | 'error'>('info');
  const [draft, setDraft] = useState<WordbookEntry>();
  const [url, setUrl] = useState('https://www.youtube.com');
  const [sites, setSites] = useState<OpenSite[]>([]);
  const [provider, setProvider] = useState<ProviderInfo>({});
  const [dueSummary, setDueSummary] = useState<{ count: number; capped: boolean } | null>(null);
  const [shortcuts, setShortcuts] = useState<Record<string, string>>({});
  const lookupSeq = useRef(0);
  const translateSeq = useRef(0);
  const dialog = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLElement>(null);
  useEntrance(page, 'home', { y: 28 }, { stagger: 50, select: '.dk-page-head, .dk-card' });

  function showNotice(message: string, kind: 'info' | 'error' = 'info') { setNotice(message); setNoticeKind(kind); }

  async function refreshMeta() {
    const [config, providerRes, dueRes, openSites] = await Promise.all([
      bridge.invoke('storage:get').catch(() => ({})),
      browser.runtime.sendMessage({ type: 'FLOWWORD_PROVIDER_PUBLIC' }).catch(() => null),
      browser.runtime.sendMessage({ type: 'FLOWWORD_REVIEW_SUMMARY' }).catch(() => null),
      bridge.invoke('sites').catch(() => []),
    ]);
    if (config) {
      setShortcuts({
        capture: config.desktopShortcuts?.capture || config.shortcut || 'Control+Alt+F9',
        'toggle-playback': config.desktopShortcuts?.['toggle-playback'] || 'Control+Alt+F8',
        'repeat-sentence': config.desktopShortcuts?.['repeat-sentence'] || 'Control+Alt+F7',
      });
    }
    if (providerRes?.ok) setProvider(providerRes);
    if (dueRes?.ok) setDueSummary({ count: dueRes.count, capped: dueRes.capped });
    if (Array.isArray(openSites)) setSites(openSites);
  }

  // replaceText 更换待译原文，value 为新文字，旧译文与在途请求一并作废，避免旧译文配给新原文
  function replaceText(value: string) {
    translateSeq.current++;
    setText(value); setTranslation(''); setTranslationError(''); setTranslating(false);
  }

  async function translateText(input: string) {
    const clean = input.trim();
    if (!clean) return;
    const seq = ++translateSeq.current;
    setTranslating(true);
    setTranslationError('');
    try {
      const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_TRANSLATE', sentence: clean, context: [] });
      if (seq !== translateSeq.current) return;
      if (result?.ok && result.translation) setTranslation(result.translation);
      else { setTranslation(''); setTranslationError(result?.error || '翻译失败，请检查模型配置'); }
    } catch (error) {
      if (seq === translateSeq.current) { setTranslation(''); setTranslationError(error instanceof Error ? error.message : '翻译失败，请重试'); }
    } finally {
      if (seq === translateSeq.current) setTranslating(false);
    }
  }

  useEffect(() => {
    let mounted = true;
    let lastText = '';
    async function consumeRecognition() {
      try {
        const result = await bridge.invoke('capture:consume');
        if (!mounted) return;
        if (result.text && (result.fresh || result.text !== lastText)) { lastText = result.text; replaceText(result.text); }
        const config = await bridge.invoke('storage:get');
        if (mounted && result.fresh && result.text && config['flowword.image.settings.v1']?.autoTranslate !== false && config['flowword.onlineTranslation.v1'] === true) void translateText(result.text);
      } catch (error) {
        if (mounted) showNotice(error instanceof Error ? error.message : '识别结果读取失败', 'error');
      }
    }
    void refreshMeta();
    void consumeRecognition();
    const onFocus = () => void refreshMeta();
    window.addEventListener('focus', onFocus);
    const unsubscribe = bridge.subscribe((event: any) => {
      if (event.recognizedText) void consumeRecognition();
      if (event.error) showNotice(event.error, 'error');
      if (event.sitesChanged || event.storage || event.message?.type === 'FLOWWORD_BOOK_CHANGED' || event.message?.type === 'FLOWWORD_PROVIDER_CHANGED') void refreshMeta();
    });
    return () => { mounted = false; window.removeEventListener('focus', onFocus); unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!notice || noticeKind === 'error') return;
    const timer = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer);
  }, [notice, noticeKind]);

  useEffect(() => {
    if (!draft) return;
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLElement>('textarea')?.focus({ preventScroll: true });
    // keyboard 处理对话框的 Esc 与焦点循环，event 为真实按键，Esc 不保存草稿
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pickerOpen(event.target)) return;
      if (event.key === 'Escape') { event.preventDefault(); setDraft(undefined); return; }
      if (event.key !== 'Tab' || !dialog.current) return;
      const items = [...dialog.current.querySelectorAll<HTMLElement>('button,input,select,textarea')].filter((item) => !item.hasAttribute('disabled'));
      const first = items[0]; const last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', keyboard);
    return () => { document.removeEventListener('keydown', keyboard); opener?.focus?.({ preventScroll: true }); };
  }, [Boolean(draft)]);

  async function submitLookup(query = word) {
    const clean = query.trim();
    if (!clean) return;
    const seq = ++lookupSeq.current;
    setAiResult(null); setAiError(''); setAiBusy(false);
    try {
      const entry = await bridge.invoke('dictionary', clean);
      if (seq !== lookupSeq.current) return;
      setDictResult(entry ? { word: clean, phonetic: entry.phonetic || '', translation: entry.translation || '', found: true } : { word: clean, phonetic: '', translation: '离线词典暂未收录', found: false });
    } catch (error) {
      if (seq === lookupSeq.current) showNotice(error instanceof Error ? error.message : '本地词典查询失败', 'error');
    }
  }

  async function requestAiLookup() {
    const target = dictResult?.word || word.trim();
    if (!target || aiBusy) return;
    const seq = lookupSeq.current;   // 换词后旧结果作废，不能把上一个词的例句显示或收藏到新词
    setAiBusy(true); setAiError('');
    try {
      const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_LOOKUP', text: target });
      if (seq !== lookupSeq.current) return;
      if (!response?.ok) throw new Error(response?.error || 'AI 详解暂不可用，请检查模型配置');
      setAiResult({ translation: response.translation || '', examples: Array.isArray(response.examples) ? response.examples : [] });
    } catch (error) {
      if (seq === lookupSeq.current) setAiError(error instanceof Error ? error.message : 'AI 详解请求失败');
    } finally {
      if (seq === lookupSeq.current) setAiBusy(false);
    }
  }

  async function openUrl(targetUrl: string) {
    const clean = targetUrl.trim();
    if (!clean) { showNotice('请输入要学习的网页地址', 'error'); return; }
    try {
      const res = await bridge.invoke('browse', clean);
      if (res?.url) setUrl(res.url);
      void refreshMeta();
    } catch (error) { showNotice(error instanceof Error ? error.message : '网页地址无效', 'error'); }
  }

  async function copyText(content: string, label: string) {
    try { await navigator.clipboard.writeText(content); showNotice(`已复制${label}`); }
    catch { showNotice('复制失败，请手动选中复制', 'error'); }
  }

  async function pasteClipboard() {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) { showNotice('剪贴板暂无文字内容'); return; }
      replaceText(clip);
    } catch { showNotice('无法读取剪贴板，请直接按 Ctrl+V 粘贴', 'error'); }
  }

  const serviceActive = provider.mode === 'cloud' || provider.mode === 'codex-cli' || provider.mode === 'mymemory';
  const serviceLabel = provider.mode === 'cloud' ? `云端模型 · ${provider.model || '已配置'}`
    : provider.mode === 'codex-cli' ? `Codex CLI · ${provider.model || '默认模型'}`
      : provider.mode === 'mymemory' ? 'MyMemory 参考机译' : '仅离线词典 · 点击配置模型';
  const open = (mode: string) => void bridge.invoke('open', mode);
  const clean = text.trim();

  return (
    <div className="dk-app fw-app" data-theme="auto">
      <header className="dk-titlebar"><span className="fw-mini-mark"><FlowMark size={17} /></span><span>FlowWord</span></header>
      <nav className="dk-nav" aria-label="主要功能">
        <button type="button" aria-current="page"><Icon name="home" /><span>主页</span></button>
        <button type="button" onClick={() => open('wordbook')}><Icon name="book" /><span>单词本与复习</span></button>
        <button type="button" onClick={() => open('pdf')}><Icon name="pdf" /><span>本地PDF阅读</span></button>
        <button type="button" className="dk-nav-foot" onClick={() => open('settings')}><Icon name="settings" /><span>配置</span></button>
      </nav>

      <main ref={page} className="dk-page">
        <div className="dk-page-head">
          <h1>主页</h1>
          <button type="button" className="dk-state" data-live={serviceActive} title="打开模型与服务设置" onClick={() => open('settings')}><span className="dk-dot" aria-hidden="true" />{serviceLabel}</button>
          {dueSummary && dueSummary.count > 0 && <button type="button" className="fw-standard" title="打开单词本进入今日复习" onClick={() => void bridge.invoke('open', { mode: 'wordbook', review: true })}><Icon name="review" />今日待复习 {dueSummary.capped ? '100+' : dueSummary.count}</button>}
          <button type="button" className="fw-primary" aria-label="框选识别" title={formatKeyBadge(shortcuts.capture || SHORTCUT_ITEMS[0]!.fallback).join(' + ')} onClick={() => void bridge.invoke('capture').catch((error: Error) => showNotice(error.message, 'error'))}><Icon name="crop" />框选识别</button>
        </div>

        {notice && <div className="fw-infobar dk-infobar" data-severity={noticeKind === 'error' ? 'error' : 'success'} role="status"><Icon name={noticeKind === 'error' ? 'warning' : 'check'} /><span>{notice}</span><button type="button" className="fw-icon-button" aria-label="关闭提示" onClick={() => setNotice('')}><Icon name="close" size={12} /></button></div>}

        <div className="dk-home-grid">
          <div className="dk-col">
            <section className="dk-card" aria-label="快速查词">
              <div className="dk-card-head"><h2>快速查词</h2><p>57,806 条离线词典，回车即查，不消耗模型额度</p></div>
              <form className="dk-row" onSubmit={(event) => { event.preventDefault(); void submitLookup(); }}>
                <div className="dk-search"><input lang="en" value={word} onChange={(event) => setWord(event.target.value)} placeholder="查找单词或词组" />
                  {word && <button type="button" className="fw-icon-button" aria-label="清空" onClick={() => { lookupSeq.current++; setWord(''); setDictResult(null); setAiResult(null); setAiError(''); setAiBusy(false); }}><Icon name="close" size={12} /></button>}</div>
                <button type="submit" className="fw-standard">查词</button>
              </form>
              {dictResult && <div className="dk-result">
                <div className="dk-result-head"><Headword text={dictResult.word} />{dictResult.phonetic && <span className="fw-phonetic">/{dictResult.phonetic}/</span>}<SpeechButton key={dictResult.word} text={dictResult.word} /></div>
                <p className="meaning" data-found={dictResult.found}>{dictResult.translation}</p>
                <div className="dk-actions">
                  <button type="button" className="fw-standard" onClick={() => setDraft(newEntry(dictResult.word.includes(' ') ? 'phrase' : 'word', dictResult.word, aiResult?.translation || (dictResult.found ? dictResult.translation : ''), '未分类', []))}><Icon name="bookmark" />收藏查词结果</button>
                  <button type="button" className="fw-standard" disabled={aiBusy} onClick={() => void requestAiLookup()}>{aiBusy ? '正在生成 AI 例句…' : 'AI 例句与详解'}</button>
                </div>
                {aiError && <p className="fw-infobar" data-severity="error" role="alert"><Icon name="warning" />{aiError}</p>}
                {aiResult && <div className="dk-ai">
                  <div className="dk-ai-head"><strong>AI 详细释义与例句</strong><button type="button" onClick={() => void copyText([dictResult.word, aiResult.translation, ...aiResult.examples.map((item) => `${item.sentence}\n${item.translation}`)].join('\n\n'), 'AI 释义与例句')}><Icon name="copy" size={14} />复制</button></div>
                  <p>{aiResult.translation}</p>
                  {aiResult.examples.map((example, index) => <blockquote key={index}><p lang="en">{example.sentence}</p><p>{example.translation}</p></blockquote>)}
                </div>}
              </div>}
            </section>

            <section className="dk-card" aria-label="截图识别与文本翻译">
              <div className="dk-card-head"><h2>截图识别与文本翻译</h2><p>框选屏幕文字会自动回填，也可直接粘贴英文段落</p></div>
              <textarea lang="en" rows={4} aria-label="识别文字" value={text} onChange={(event) => replaceText(event.target.value)} placeholder="按全局快捷键框选屏幕英文，或在此输入、粘贴英文句子" />
              <div className="dk-actions">
                <button type="button" className="fw-primary" disabled={!clean || translating} onClick={() => void translateText(text)}><Icon name="translate" />{translating ? '正在翻译…' : '翻译文字'}</button>
                {clean && <button type="button" className="fw-standard" onClick={() => setDraft(newEntry(clean.includes(' ') ? 'sentence' : 'word', clean.slice(0, 2000), translation, clean.includes(' ') ? '句子' : '未分类', ['桌面学习']))}><Icon name="bookmark" />收藏文本</button>}
                <button type="button" className="fw-standard" onClick={() => void pasteClipboard()}>粘贴</button>
                {text && <button type="button" onClick={() => replaceText('')}>清空</button>}
                {clean && <SpeechButton text={clean} />}
                <span className="dk-count">{text.length} 字</span>
              </div>
              {translation && <div className="dk-result" role="status"><div className="dk-ai-head"><strong>中文译文</strong><button type="button" onClick={() => void copyText(translation, '译文')}><Icon name="copy" size={14} />复制译文</button></div><p className="dk-translation">{translation}</p></div>}
              {translationError && <div className="fw-infobar" data-severity="error" role="alert"><Icon name="warning" /><span>{translationError}</span><button type="button" className="fw-standard" onClick={() => open('settings')}>前往配置模型</button></div>}
              {clean && <SentenceAnalysis text={clean} />}
            </section>
          </div>

          <div className="dk-col">
            <section className="dk-card" aria-label="内置学习浏览器">
              <div className="dk-card-head"><h2>内置学习浏览器</h2><p>看视频、读网页时自带字幕精听、划词与悬浮查词</p></div>
              <form className="dk-row" onSubmit={(event) => { event.preventDefault(); void openUrl(url); }}>
                <div className="dk-search"><input aria-label="学习网页" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="输入网址，如 youtube.com" /></div>
                <button type="submit" className="fw-standard" aria-label="打开学习网页">打开</button>
              </form>
              <div className="dk-links" aria-label="常用学习网站">{QUICK_SITES.map((site) => <button key={site.url} type="button" onClick={() => { setUrl(site.url); void openUrl(site.url); }}>{site.label}</button>)}</div>
              {sites.length > 0 && <><h3>已打开 {sites.length} 个学习窗口</h3><ul className="dk-list">{sites.map((site) => <li key={site.id}><button type="button" title={site.title || site.origin} onClick={() => void bridge.invoke('sites:focus', site.id)}><Icon name="globe" /><span><strong>{site.title || site.origin}</strong><em>{site.origin}</em></span><Icon name="forward" size={12} /></button></li>)}</ul></>}
            </section>

            <section className="dk-card" aria-label="全局快捷键">
              <div className="dk-card-head"><h2>全局快捷键</h2><button type="button" className="fw-link" onClick={() => open('settings')}>修改热键</button></div>
              <dl className="dk-keys">{SHORTCUT_ITEMS.map((item) => <div key={item.key}><dt>{item.label}</dt><dd>{formatKeyBadge(shortcuts[item.key] || item.fallback).map((part, index) => <kbd key={index}>{part}</kbd>)}</dd></div>)}</dl>
            </section>
          </div>
        </div>
      </main>

      {draft && <div className="dk-smoke" onPointerDown={(event) => { if (event.target === event.currentTarget) setDraft(undefined); }}>
        <div ref={dialog} className="dk-dialog" role="dialog" aria-modal="true" aria-label="加入单词本">
          <SaveEntryForm draft={draft} cancelLabel="取消" onCancel={() => setDraft(undefined)} onSave={async (entry) => {
            const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_BOOK_SAVE', entry });
            if (!result?.ok) throw new Error(result?.error || '保存失败');
            setDraft(undefined); showNotice('已加入单词本'); void refreshMeta();
          }} />
        </div>
        <ExitMotion kind="dialog" />
      </div>}
    </div>
  );
}
