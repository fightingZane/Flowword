import { useEffect, useRef, useState } from 'react';
import { browser } from './browser';
import { FlowMark, Icon } from '../../src/ui/Icons';
import { SaveEntryForm } from '../../src/ui/SaveEntryForm';
import { SpeechButton } from '../../src/ui/SpeechButton';
import { SentenceAnalysis } from '../../src/ui/SentenceAnalysis';
import type { WordbookEntry } from '../../src/core/types';
import '../../src/ui/floating.css';

const bridge = (window as any).flowwordDesktop;

interface DictionaryResult {
  word: string;
  phonetic: string;
  translation: string;
  found: boolean;
}

interface AiLookupResult {
  translation: string;
  examples: { sentence: string; translation: string }[];
}

interface OpenSite {
  id: number;
  origin: string;
  url: string;
  title: string;
}

interface ProviderInfo {
  mode?: string;
  model?: string;
  configured?: boolean;
}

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

function formatKeyBadge(shortcut: string): string[] {
  return shortcut.split('+').map((part) => (part === 'Control' ? 'Ctrl' : part === 'CommandOrControl' ? 'Ctrl' : part));
}

// DesktopHome 桌面学习主工作室，集中提供离线查词、截图/文本翻译、学习浏览器和PDF入口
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

  function showNotice(message: string, kind: 'info' | 'error' = 'info') {
    setNotice(message);
    setNoticeKind(kind);
  }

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

  async function translateText(input: string) {
    const clean = input.trim();
    if (!clean) return;
    const seq = ++translateSeq.current;
    setTranslating(true);
    setTranslationError('');
    try {
      const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_TRANSLATE', sentence: clean, context: [] });
      if (seq !== translateSeq.current) return;
      if (result?.ok && result.translation) {
        setTranslation(result.translation);
      } else {
        setTranslation('');
        setTranslationError(result?.error || '翻译失败，请检查模型配置');
      }
    } catch (error) {
      if (seq === translateSeq.current) {
        setTranslation('');
        setTranslationError(error instanceof Error ? error.message : '翻译失败，请重试');
      }
    } finally {
      if (seq === translateSeq.current) setTranslating(false);
    }
  }

  useEffect(() => {
    let mounted = true;
    async function consumeRecognition() {
      try {
        const result = await bridge.invoke('capture:consume');
        if (!mounted) return;
        if (result.text) setText(result.text);
        const config = await bridge.invoke('storage:get');
        if (mounted && result.fresh && result.text && config['flowword.image.settings.v1']?.autoTranslate !== false && config['flowword.onlineTranslation.v1'] === true) {
          void translateText(result.text);
        }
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
      if (event.sitesChanged || event.storage || event.message?.type === 'FLOWWORD_BOOK_CHANGED' || event.message?.type === 'FLOWWORD_PROVIDER_CHANGED') {
        void refreshMeta();
      }
    });
    return () => {
      mounted = false;
      window.removeEventListener('focus', onFocus);
      unsubscribe();
    };
  }, []);

  async function submitLookup(query = word) {
    const clean = query.trim();
    if (!clean) return;
    const seq = ++lookupSeq.current;
    setAiResult(null);
    setAiError('');
    try {
      const entry = await bridge.invoke('dictionary', clean);
      if (seq !== lookupSeq.current) return;
      if (entry) {
        setDictResult({ word: clean, phonetic: entry.phonetic || '', translation: entry.translation || '', found: true });
      } else {
        setDictResult({ word: clean, phonetic: '', translation: '离线词典暂未收录', found: false });
      }
    } catch (error) {
      if (seq === lookupSeq.current) showNotice(error instanceof Error ? error.message : '本地词典查询失败', 'error');
    }
  }

  async function requestAiLookup() {
    const target = dictResult?.word || word.trim();
    if (!target || aiBusy) return;
    setAiBusy(true);
    setAiError('');
    try {
      const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_LOOKUP', text: target });
      if (!response?.ok) throw new Error(response?.error || 'AI 详解暂不可用，请检查模型配置');
      setAiResult({ translation: response.translation || '', examples: Array.isArray(response.examples) ? response.examples : [] });
    } catch (error) {
      setAiError(error instanceof Error ? error.message : 'AI 详解请求失败');
    } finally {
      setAiBusy(false);
    }
  }

  async function openUrl(targetUrl: string) {
    const clean = targetUrl.trim();
    if (!clean) {
      showNotice('请输入要学习的网页地址', 'error');
      return;
    }
    try {
      const res = await bridge.invoke('browse', clean);
      if (res?.url) setUrl(res.url);
      void refreshMeta();
    } catch (error) {
      showNotice(error instanceof Error ? error.message : '网页地址无效', 'error');
    }
  }

  async function copyText(content: string, label: string) {
    try {
      await navigator.clipboard.writeText(content);
      showNotice(`已复制${label}`);
    } catch {
      showNotice('复制失败，请手动选中复制', 'error');
    }
  }

  async function pasteClipboard() {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        showNotice('剪贴板暂无文字内容');
        return;
      }
      setText(clip);
      setTranslation('');
      setTranslationError('');
    } catch {
      showNotice('无法读取剪贴板，请直接按 Ctrl+V 粘贴', 'error');
    }
  }

  const serviceActive = provider.mode === 'cloud' || provider.mode === 'codex-cli' || provider.mode === 'mymemory';
  const serviceLabel = provider.mode === 'cloud'
    ? `云端模型 · ${provider.model || '已配置'}`
    : provider.mode === 'codex-cli'
      ? `Codex CLI · ${provider.model || '默认模型'}`
      : provider.mode === 'mymemory'
        ? 'MyMemory 参考机译'
        : '仅离线词典 · 点击配置模型';

  return (
    <div className="dk-shell dk-home-shell">
      <header className="dk-topbar">
        <div className="dk-brand">
          <span className="dk-logo"><FlowMark size={20} /></span>
          <div className="dk-brand-copy">
            <strong>FlowWord</strong>
            <span>桌面学习</span>
          </div>
        </div>

        <div className="dk-status-group">
          <button
            type="button"
            className={`dk-pill-btn ${serviceActive ? 'is-live' : ''}`}
            onClick={() => void bridge.invoke('open', 'settings')}
            title="点击打开模型与服务设置"
          >
            <span className="dk-dot" aria-hidden="true" />
            <span>{serviceLabel}</span>
          </button>
          {dueSummary && dueSummary.count > 0 && (
            <button
              type="button"
              className="dk-pill-btn is-accent"
              onClick={() => void bridge.invoke('open', { mode: 'wordbook', review: true })}
              title="打开单词本进入今日复习"
            >
              今日待复习 {dueSummary.capped ? '100+' : dueSummary.count}
            </button>
          )}
        </div>

        <nav className="dk-top-actions" aria-label="主要功能">
          <button
            type="button"
            className="dk-btn dk-btn-primary"
            onClick={() => void bridge.invoke('capture').catch((error: Error) => showNotice(error.message, 'error'))}
          >
            框选识别
          </button>
          <button
            type="button"
            className="dk-btn dk-btn-secondary"
            onClick={() => void bridge.invoke('open', 'wordbook')}
          >
            <Icon name="bookmark" size={16} />
            <span>单词本与复习</span>
          </button>
          <button
            type="button"
            className="dk-btn dk-btn-secondary"
            onClick={() => void bridge.invoke('open', 'settings')}
          >
            <Icon name="settings" size={16} />
            <span>配置</span>
          </button>
        </nav>
      </header>

      {notice && (
        <div className={`dk-toast ${noticeKind === 'error' ? 'is-error' : ''}`} role="status">
          <span>{notice}</span>
          <button type="button" className="dk-icon-close" aria-label="关闭提示" onClick={() => setNotice('')}>×</button>
        </div>
      )}

      <div className="dk-home-grid">
        <div className="dk-col dk-col-main">
          <section className="dk-card" aria-label="快速查词">
            <div className="dk-card-head">
              <div>
                <h2>快速查词</h2>
                <p>随包 57,806 条离线词典秒查，支持美英发音、收藏与按需 AI 例句</p>
              </div>
            </div>

            <form
              className="dk-search-row"
              onSubmit={(event) => {
                event.preventDefault();
                void submitLookup();
              }}
            >
              <input
                className="dk-input"
                value={word}
                onChange={(event) => setWord(event.target.value)}
                placeholder="查找单词或词组"
              />
              {word && (
                <button
                  type="button"
                  className="dk-btn dk-btn-ghost"
                  onClick={() => {
                    setWord('');
                    setDictResult(null);
                    setAiResult(null);
                    setAiError('');
                  }}
                >
                  清空
                </button>
              )}
              <button type="submit" className="dk-btn dk-btn-primary">查词</button>
            </form>

            {dictResult ? (
              <div className="dk-meaning-box">
                <div className="dk-meaning-head">
                  <div className="dk-meaning-title">
                    <h3 lang="en">{dictResult.word}</h3>
                    {dictResult.phonetic && <span className="dk-phonetic">/{dictResult.phonetic}/</span>}
                  </div>
                  <div className="dk-speech-wrap">
                    <SpeechButton text={dictResult.word} />
                  </div>
                </div>

                <p className="meaning dk-meaning-body">{dictResult.translation}</p>

                <div className="dk-inline-actions">
                  <button
                    type="button"
                    className="dk-btn dk-btn-secondary"
                    onClick={() =>
                      setDraft({
                        id: '',
                        kind: dictResult.word.includes(' ') ? 'phrase' : 'word',
                        text: dictResult.word,
                        lemma: dictResult.word,
                        translation: aiResult?.translation || dictResult.translation,
                        partOfSpeech: '未分类',
                        tags: [],
                        examTags: [],
                        contexts: [],
                        createdAt: Date.now(),
                        updatedAt: Date.now(),
                      })
                    }
                  >
                    收藏查词结果
                  </button>
                  <button
                    type="button"
                    className="dk-btn dk-btn-ghost"
                    disabled={aiBusy}
                    onClick={() => void requestAiLookup()}
                  >
                    {aiBusy ? '正在生成 AI 例句…' : 'AI 例句与详解'}
                  </button>
                </div>

                {aiError && <p className="dk-inline-error" role="alert">{aiError}</p>}

                {aiResult && (
                  <div className="dk-ai-block">
                    <div className="dk-ai-head">
                      <span>AI 详细释义与例句</span>
                      <button
                        type="button"
                        className="dk-btn dk-btn-ghost dk-btn-xs"
                        onClick={() =>
                          void copyText(
                            [dictResult.word, aiResult.translation, ...aiResult.examples.map((item) => `${item.sentence}\n${item.translation}`)].join('\n\n'),
                            'AI 释义与例句',
                          )
                        }
                      >
                        复制
                      </button>
                    </div>
                    <p className="dk-ai-translation">{aiResult.translation}</p>
                    {aiResult.examples.map((example, idx) => (
                      <blockquote key={idx} className="dk-ai-example">
                        <p lang="en">{example.sentence}</p>
                        <p className="dk-ai-example-zh">{example.translation}</p>
                      </blockquote>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="dk-empty-hint">
                输入英文单词或短语按回车查询；完全离线运行，不消耗模型额度。
              </div>
            )}
          </section>

          <section className="dk-card" aria-label="截图识别与文本翻译">
            <div className="dk-card-head">
              <div>
                <h2>截图识别与文本翻译</h2>
                <p>框选屏幕文字会自动回填，也可直接粘贴英文段落翻译与解析语法</p>
              </div>
              <div className="dk-card-tools">
                <button type="button" className="dk-btn dk-btn-ghost dk-btn-xs" onClick={() => void pasteClipboard()}>粘贴</button>
                {text && (
                  <button
                    type="button"
                    className="dk-btn dk-btn-ghost dk-btn-xs"
                    onClick={() => {
                      setText('');
                      setTranslation('');
                      setTranslationError('');
                    }}
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            <textarea
              className="dk-textarea"
              aria-label="识别文字"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                if (translationError) setTranslationError('');
              }}
              placeholder="按全局快捷键框选屏幕英文，或直接在此输入 / 粘贴英文句子…"
            />

            <div className="dk-translate-bar">
              <div className="dk-translate-actions">
                <button
                  type="button"
                  className="dk-btn dk-btn-primary"
                  disabled={!text.trim() || translating}
                  onClick={() => void translateText(text)}
                >
                  {translating ? '正在翻译…' : '翻译文字'}
                </button>
                {text.trim() && (
                  <button
                    type="button"
                    className="dk-btn dk-btn-secondary"
                    onClick={() =>
                      setDraft({
                        id: '',
                        kind: text.trim().includes(' ') ? 'sentence' : 'word',
                        text: text.trim().slice(0, 2000),
                        lemma: text.trim().slice(0, 2000),
                        translation: translation || '',
                        partOfSpeech: '句子',
                        tags: ['桌面学习'],
                        examTags: [],
                        contexts: [],
                        createdAt: Date.now(),
                        updatedAt: Date.now(),
                      })
                    }
                  >
                    收藏文本
                  </button>
                )}
                {text.trim() && (
                  <div className="dk-speech-wrap">
                    <SpeechButton text={text.trim()} />
                  </div>
                )}
              </div>
              <span className="dk-char-count">{text.length} 字</span>
            </div>

            {translation && (
              <div className="dk-translation-card" role="status">
                <div className="dk-translation-head">
                  <span>中文译文</span>
                  <button type="button" className="dk-btn dk-btn-ghost dk-btn-xs" onClick={() => void copyText(translation, '译文')}>
                    复制译文
                  </button>
                </div>
                <p className="dk-translation-text">{translation}</p>
              </div>
            )}

            {translationError && (
              <div className="dk-error-card" role="alert">
                <span>{translationError}</span>
                <button type="button" className="dk-btn dk-btn-ghost dk-btn-xs" onClick={() => void bridge.invoke('open', 'settings')}>
                  前往配置模型
                </button>
              </div>
            )}

            {text.trim() && (
              <div className="dk-analysis-wrap fw-app" data-theme="dark">
                <SentenceAnalysis text={text.trim()} />
              </div>
            )}
          </section>
        </div>

        <div className="dk-col dk-col-side">
          <section className="dk-card" aria-label="内置学习浏览器">
            <div className="dk-card-head">
              <div>
                <h2>内置学习浏览器</h2>
                <p>在独立窗口观看英文视频或读文章，自动启用字幕精听、划词与悬浮查词</p>
              </div>
            </div>

            <form
              className="dk-search-row"
              onSubmit={(event) => {
                event.preventDefault();
                void openUrl(url);
              }}
            >
              <input
                className="dk-input"
                aria-label="学习网页"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="输入网址，如 youtube.com"
              />
              <button type="submit" className="dk-btn dk-btn-primary">打开学习网页</button>
            </form>

            <div className="dk-chip-row" aria-label="常用学习网站">
              <span className="dk-chip-label">快捷入口</span>
              {QUICK_SITES.map((site) => (
                <button
                  key={site.url}
                  type="button"
                  className="dk-chip"
                  onClick={() => {
                    setUrl(site.url);
                    void openUrl(site.url);
                  }}
                >
                  {site.label} ↗
                </button>
              ))}
            </div>

            <div className="dk-sites-section">
              <h3>当前已打开的学习窗口 {sites.length > 0 ? `(${sites.length})` : ''}</h3>
              {sites.length > 0 ? (
                <ul className="dk-site-list">
                  {sites.map((site) => (
                    <li key={site.id} className="dk-site-item">
                      <div className="dk-site-meta">
                        <strong title={site.title || site.origin}>{site.title || site.origin}</strong>
                        <span>{site.origin}</span>
                      </div>
                      <button
                        type="button"
                        className="dk-btn dk-btn-ghost dk-btn-xs"
                        onClick={() => void bridge.invoke('sites:focus', site.id)}
                      >
                        切换
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="dk-muted-note">暂未打开学习窗口；点击上方快捷入口或输入任意英文网站开始。</p>
              )}
            </div>
          </section>

          <section className="dk-card" aria-label="本地文档与快捷热键">
            <div className="dk-card-head">
              <div>
                <h2>本地 PDF 与快捷热键</h2>
                <p>本地提取英文 PDF 文字并支持选文翻译、朗读和句子解析，不上传原文件</p>
              </div>
            </div>

            <div className="dk-pdf-banner">
              <div className="dk-pdf-copy">
                <strong>PDF 文字阅读器</strong>
                <span>离线解析 · 支持 20 MiB 以内文档</span>
              </div>
              <button
                type="button"
                className="dk-btn dk-btn-secondary"
                onClick={() => void bridge.invoke('open', 'pdf')}
              >
                本地PDF阅读
              </button>
            </div>

            <div className="dk-shortcut-overview">
              <div className="dk-shortcut-overview-head">
                <span>全局快捷键</span>
                <button
                  type="button"
                  className="dk-link-btn"
                  onClick={() => void bridge.invoke('open', 'settings')}
                >
                  修改热键 ↗
                </button>
              </div>
              <dl className="dk-shortcut-list">
                {SHORTCUT_ITEMS.map((item) => (
                  <div key={item.key} className="dk-shortcut-row">
                    <dt>{item.label}</dt>
                    <dd>
                      {formatKeyBadge(shortcuts[item.key] || item.fallback).map((part, idx) => (
                        <kbd key={idx} className="dk-kbd">{part}</kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        </div>
      </div>

      {draft && (
        <div className="dk-modal-backdrop" role="dialog" aria-modal="true" aria-label="加入单词本">
          <div className="dk-modal-sheet fw-app" data-theme="dark">
            <SaveEntryForm
              draft={draft}
              onCancel={() => setDraft(undefined)}
              onSave={async (entry) => {
                const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_BOOK_SAVE', entry });
                if (!result?.ok) throw new Error(result?.error || '保存失败');
                setDraft(undefined);
                showNotice('已加入单词本');
                void refreshMeta();
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
