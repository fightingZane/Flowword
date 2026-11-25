import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { englishSelectionText } from '../../src/core/selection';
import { requestLearningMessage } from '../../src/services/learning';
import { SpeechButton } from '../../src/ui/SpeechButton';
import { SentenceAnalysis } from '../../src/ui/SentenceAnalysis';
import { FlowMark } from '../../src/ui/Icons';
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
    if (!file) return; const version = ++revision.current; abort.current?.abort(); setPicked(''); setText(''); setBusy(true); setError(''); setPages(0);
    await pdf.current?.loadingTask.destroy(); pdf.current = null;
    try { if (file.size > 20 * 1024 * 1024 || !/\.pdf$/i.test(file.name)) throw new Error('请选择20MiB以内PDF');
      const next = await getDocument({ data: new Uint8Array(await file.arrayBuffer()), enableXfa: false, useSystemFonts: true }).promise;
      if (revision.current !== version) { await next.loadingTask.destroy(); return; }
      if (next.numPages > 1000) { await next.loadingTask.destroy(); throw new Error('当前支持1000页以内PDF'); }
      pdf.current = next; setName(file.name); setPages(next.numPages); await renderPage(1, version);
    } catch (failure) { if (revision.current === version) { setError(failure instanceof Error ? failure.message : 'PDF无法读取'); setBusy(false); } }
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
    <main className="pdf-shell">
      <header className="pdf-header">
        <div className="pdf-brand">
          <span className="pdf-logo"><FlowMark size={19} /></span>
          <div>
            <strong>FlowWord · PDF 文字阅读</strong>
            <span className="pdf-tagline">本地文字阅读模式 · 不上传文件 · 选文即译</span>
          </div>
        </div>
        <label className="pdf-upload-btn">
          <span>{name ? '更换本地 PDF' : '打开本地 PDF'}</span>
          <input className="pdf-sr-input" aria-label="打开本地PDF" type="file" accept=".pdf,application/pdf" onChange={(event) => void openFile(event.target.files?.[0])} />
        </label>
      </header>
      <p className="pdf-desc">选择英文段落后点击气泡翻译，不替换浏览器内置 PDF 阅读器</p>
      {name && (
        <nav className="pdf-nav" aria-label="PDF 翻页">
          <strong className="pdf-filename" title={name}>{name}</strong>
          <div className="pdf-pager">
            <button type="button" disabled={busy || page <= 1} onClick={() => void renderPage(page - 1, ++revision.current)}>上一页</button>
            <span className="pdf-page-num">{page} / {pages}</span>
            <button type="button" disabled={busy || page >= pages} onClick={() => void renderPage(page + 1, ++revision.current)}>下一页</button>
          </div>
        </nav>
      )}
      {error && <p className="pdf-status is-warn" role="status">{error}</p>}
      {busy && <p className="pdf-status" role="status">正在本地读取…</p>}
      <article className="pdf-text" onMouseUp={pick} onKeyUp={pick}>
        {text || (!busy && !name ? '点击右上角「打开本地 PDF」选择一个英文文档开始阅读' : !busy && name ? '当前页未检测到可选英文文字，扫描件请使用图片框选 OCR 翻译' : '')}
      </article>
      {picked && (
        <aside className="pdf-bubble" aria-label="PDF选文翻译">
          <header className="pdf-bubble-head">
            <strong>PDF 选文</strong>
            <button type="button" className="pdf-bubble-close" onClick={() => { abort.current?.abort(); setPicked(''); }}>关闭</button>
          </header>
          <p className="pdf-picked">{picked}</p>
          <div className="pdf-bubble-actions">
            <button type="button" className="pdf-primary-btn" disabled={translating} onClick={(event) => { if (event.isTrusted) void translate(); }}>{translating ? '翻译中…' : '翻译选文'}</button>
            <SpeechButton text={picked} />
          </div>
          {translation && <p className="pdf-translation">{translation}</p>}
          <SentenceAnalysis text={picked} />
        </aside>
      )}
    </main>
  );
}
if (!(window as unknown as { flowwordDesktop?: unknown }).flowwordDesktop) createRoot(document.getElementById('root')!).render(<PdfReader />);
