import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { englishSelectionText } from '../../src/core/selection';
import { requestLearningMessage } from '../../src/services/learning';
import { SpeechButton } from '../../src/ui/SpeechButton';
import { SentenceAnalysis } from '../../src/ui/SentenceAnalysis';
import { FlowMark, Icon } from '../../src/ui/Icons';
import { readSettings } from '../../src/storage/settings';
import { ExitMotion, useSlide } from '../../src/ui/motion';
import '../../src/ui/floating.css';
import './style.css';
GlobalWorkerOptions.workerSrc = workerUrl;

// PdfReader 本地解析用户主动选择的PDF，每次一页可选文字，不执行PDF脚本或上传文件
// 文字阅读模式不重现原排版，文件不超过20MiB和1000页，点击翻译才发送选文
export function PdfReader() {
  const pdf = useRef<PDFDocumentProxy | null>(null); const revision = useRef(0);
  const [name, setName] = useState(''); const [page, setPage] = useState(1); const [pages, setPages] = useState(0);
  const [text, setText] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState(''); const [translation, setTranslation] = useState(''); const [translating, setTranslating] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const [theme, setTheme] = useState('dark');
  const sheet = useRef<HTMLDivElement>(null);
  useSlide(sheet, page, '.pdf-text');
  useLayoutEffect(() => { document.documentElement.classList.add('fw-app'); document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { void readSettings().then((settings) => setTheme(settings.appearance.panelTheme)).catch(() => {}); }, []);
  useEffect(() => () => { revision.current++; abort.current?.abort(); void pdf.current?.loadingTask.destroy(); }, []);
  // renderPage 提取number页文字，切页取消旧气泡，只有当前version可以更新页面
  async function renderPage(number: number, version: number) {
    if (!pdf.current) return; setBusy(true); abort.current?.abort(); setPicked(''); setTranslation(''); setError('');
    try { const documentPage = await pdf.current.getPage(number); const content = await documentPage.getTextContent();
      const output = content.items.flatMap((item) => 'str' in item ? [item.str + (item.hasEOL ? '\n' : ' ')] : []).join('');
      if (revision.current === version) { setText(output.slice(0, 150000)); setPage(number); if (!output.trim()) setError('本页无可选文字，扫描件请使用图片翻译'); }
      documentPage.cleanup();
    } catch { if (revision.current === version) setError('本页无法读取，请尝试其他PDF'); }
    finally { if (revision.current === version) setBusy(false); }
  }
  // openFile 仅解析用户选择的file，不建立虚构来源网址，旧文档和旧请求及时释放
  async function openFile(file?: File) {
    if (!file) return; const version = ++revision.current; abort.current?.abort(); setPicked(''); setTranslation(''); setText(''); setName(''); setPage(1); setBusy(true); setError(''); setPages(0);
    await pdf.current?.loadingTask.destroy(); pdf.current = null;
    try { if (file.size > 20 * 1024 * 1024 || !/\.pdf$/i.test(file.name)) throw new Error('请选择20MiB以内PDF');
      const next = await getDocument({ data: new Uint8Array(await file.arrayBuffer()), enableXfa: false, useSystemFonts: true }).promise;
      if (revision.current !== version) { await next.loadingTask.destroy(); return; }
      if (next.numPages > 1000) { await next.loadingTask.destroy(); throw new Error('当前支持1000页以内PDF'); }
      pdf.current = next; setName(file.name); setPages(next.numPages); await renderPage(1, version);
    } catch (failure) { if (revision.current === version) { setError(failure instanceof Error && /[\u4e00-\u9fff]/.test(failure.message) ? failure.message : '这个文件不是可读取的 PDF，请换一个文件'); setBusy(false); } }
  }
  // pick 只读取PDF正文选区，气泡和输入区不重复捕获，显示气泡本身不联网
  function pick() {
    const selection = window.getSelection(); if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0); const node = range.commonAncestorContainer; const parent = node.nodeType === 1 ? node as Element : node.parentElement;
    if (!parent?.closest('.pdf-text')) return; const value = englishSelectionText(selection.toString()); if (!value) return;
    abort.current?.abort(); setTranslating(false); setPicked(value); setTranslation(''); setError('');
  }
  // translate 仅发送选文，不发送文件名、页码或PDF其他内容，换句和关闭取消旧结果
  async function translate() {
    abort.current?.abort(); const active = new AbortController(); abort.current = active; setTranslating(true); setError('');
    try { const result = await requestLearningMessage({ type: 'FLOWWORD_TRANSLATE', sentence: picked, context: [] }, active.signal);
      if (!active.signal.aborted) { if (!result?.ok) throw new Error(result?.error || '翻译失败'); setTranslation(result.translation); }
    } catch (failure) { if (!active.signal.aborted) setError(failure instanceof Error ? failure.message : '翻译失败'); }
    finally { if (!active.signal.aborted) setTranslating(false); }
  }
  return (
    <main className="pdf-shell fw-app" data-theme={theme} data-picked={Boolean(picked)}>
      <header className="pdf-header">
        <span className="pdf-logo"><FlowMark size={21} /></span>
        <div className="pdf-brand">
          <strong className={name ? 'pdf-filename' : undefined} title={name || undefined}>{name || 'PDF 文字阅读'}</strong>
          <span className="pdf-tagline">本地文字阅读 · 不上传文件 · 选文即译</span>
        </div>
        {name && pages > 0 && (
          <nav className="pdf-pager" aria-label="PDF 翻页">
            <button type="button" aria-label="上一页" disabled={busy || page <= 1} onClick={() => void renderPage(page - 1, ++revision.current)}><Icon name="back" size={18} /></button>
            <span className="pdf-page-num"><input key={page} aria-label="跳到页码" inputMode="numeric" defaultValue={page} onKeyDown={(event) => { if (event.key !== 'Enter') return; const target = Number(event.currentTarget.value); if (Number.isInteger(target) && target >= 1 && target <= pages && target !== page) void renderPage(target, ++revision.current); else event.currentTarget.value = String(page); }} /> / {pages}</span>
            <button type="button" aria-label="下一页" disabled={busy || page >= pages} onClick={() => void renderPage(page + 1, ++revision.current)}><Icon name="forward" size={18} /></button>
          </nav>
        )}
        <label className="pdf-upload-btn" data-quiet={Boolean(name)}>
          <Icon name="pdf" size={18} /><span>{name ? '更换本地 PDF' : '打开本地 PDF'}</span>
          <input className="pdf-sr-input" aria-label="打开本地PDF" type="file" accept=".pdf,application/pdf" onClick={(event) => { event.currentTarget.value = ''; }} onChange={(event) => void openFile(event.target.files?.[0])} />
        </label>
      </header>
      <div className="pdf-body">
        <div ref={sheet} className="pdf-page">
          {error && <p className="pdf-status is-warn" role="status">{error}</p>}
          {busy && <p className="pdf-status" role="status">正在本地读取…</p>}
          <article className="pdf-text" lang={text ? 'en' : undefined} data-empty={!text} onMouseUp={pick} onKeyUp={pick}>
            {text || (!busy && !name ? '点击右上角「打开本地 PDF」选择一个英文文档开始阅读' : !busy && name ? '当前页未检测到可选英文文字，扫描件请使用图片框选 OCR 翻译' : '')}
          </article>
        </div>
        {picked && (
          <aside className="pdf-bubble" aria-label="PDF选文翻译">
            <header className="pdf-bubble-head">
              <strong>选文</strong>
              <button type="button" className="fw-icon-button" aria-label="关闭" onClick={() => { abort.current?.abort(); setPicked(''); }}><Icon name="close" size={18} /></button>
            </header>
            <p className="pdf-picked" lang="en">{picked}</p>
            <div className="pdf-bubble-actions">
              <button type="button" className="fw-primary" disabled={translating} onClick={(event) => { if (event.isTrusted) void translate(); }}>{translating ? '翻译中…' : '翻译选文'}</button>
              <SpeechButton text={picked} />
            </div>
            {translation && <p className="pdf-translation">{translation}</p>}
            <SentenceAnalysis text={picked} />
            <ExitMotion />
          </aside>
        )}
      </div>
    </main>
  );
}
if (!(window as unknown as { flowwordDesktop?: unknown }).flowwordDesktop) createRoot(document.getElementById('root')!).render(<PdfReader />);
