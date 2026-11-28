import { requestLearningMessage } from '../services/learning';

export type ReaderMode = 'bilingual' | 'chinese' | 'paragraph' | 'off';
const maxParagraphs = 120;

// createPageReader 创建当前授权网页的阅读模式，仅在用户操作后翻译可见英文段落
export function createPageReader() {
  let active: AbortController | undefined;
  let clear: (() => void) | undefined;
  const close = () => { active?.abort(); active = undefined; clear?.(); clear = undefined; };
  const eligible = (node: HTMLElement) => {
    if (!node.isConnected || !node.getClientRects().length || node.closest('[contenteditable],form,nav,footer,header,[aria-hidden="true"],flowword-ui,flowword-selection-ui,[data-flowword-reader]')) return '';
    const text = node.innerText.replace(/\s+/g, ' ').trim();
    return text.length >= 28 && text.length <= 2000 && /[A-Za-z]{3}/.test(text) ? text : '';
  };

  async function start(mode: ReaderMode) {
    close();
    if (mode === 'off') return;
    const controller = active = new AbortController();
    const nodes = new Set<HTMLElement>();
    const add = <T extends HTMLElement>(node: T) => { node.dataset.flowwordReader = ''; nodes.add(node); return node; };
    const panel = add(document.createElement('aside'));
    panel.style.cssText = 'position:fixed;right:16px;top:16px;z-index:2147483645;padding:12px;border:1px solid #729281;border-radius:10px;background:#f2faf5;color:#12281d;font:14px system-ui;max-width:min(540px,calc(100vw - 32px));';
    const title = document.createElement('strong');
    title.textContent = mode === 'bilingual' ? '双语网页' : mode === 'chinese' ? '中文阅读' : '段落翻译';
    const dismiss = document.createElement('button');
    dismiss.type = 'button'; dismiss.textContent = '退出';
    dismiss.style.marginInlineStart = '12px';
    dismiss.onclick = event => { if (event.isTrusted) close(); };
    const status = document.createElement('p');
    panel.append(title, dismiss, status);
    const feed = document.createElement('section');
    feed.style.cssText = 'max-height:65vh;overflow:auto;line-height:1.65;';
    if (mode === 'chinese') panel.append(feed);
    document.body.append(panel);

    let observer: IntersectionObserver | undefined;
    const translated = new WeakSet<HTMLElement>();
    let work = Promise.resolve();
    const translate = (paragraph: HTMLElement, destination?: HTMLElement) => {
      const text = eligible(paragraph);
      if (!text || translated.has(paragraph)) return;
      translated.add(paragraph);
      work = work.then(async () => {
        if (controller.signal.aborted || eligible(paragraph) !== text) return;
        const line = destination ?? add(document.createElement('p'));
        line.lang = 'zh';
        line.style.cssText = 'margin:0.5em 0;padding:0.35em 0.7em;border-left:3px solid #497962;line-height:1.55;';
        line.textContent = '正在翻译…';
        if (!destination) paragraph.after(line);
        try {
          const result = await requestLearningMessage({ type: 'FLOWWORD_TRANSLATE', sentence: text, context: [] }, controller.signal);
          if (controller.signal.aborted || !line.isConnected) return;
          if (!result?.ok || typeof result.translation !== 'string') throw new Error(result?.error || '段落翻译失败');
          line.textContent = result.translation;
        } catch (error) {
          if (controller.signal.aborted) return;
          line.textContent = error instanceof Error ? error.message : '段落翻译失败';
          translated.delete(paragraph);
          if (mode !== 'paragraph') {
            status.textContent = line.textContent;
            observer?.disconnect();
            controller.abort();
          }
        }
      });
    };
    const hover = add(document.createElement('button'));
    hover.type = 'button'; hover.textContent = '翻译这一段';
    hover.style.cssText = 'display:none;position:fixed;z-index:2147483645;padding:6px 10px;border:1px solid #729281;border-radius:7px;background:#f2faf5;color:#12281d;';
    let current: HTMLElement | undefined;
    const moved = (event: PointerEvent) => {
      if (!event.isTrusted || !(event.target instanceof Element) || event.target === hover) return;
      const item = event.target.closest<HTMLElement>('p, blockquote, li');
      current = item && eligible(item) ? item : undefined;
      hover.style.display = current ? 'block' : 'none';
      if (!current) return;
      const rect = current.getBoundingClientRect();
      hover.style.left = Math.max(8, Math.min(innerWidth - 125, rect.right - 110)) + 'px';
      hover.style.top = Math.max(8, rect.top - 28) + 'px';
    };
    clear = () => {
      observer?.disconnect();
      document.removeEventListener('pointermove', moved, true);
      nodes.forEach(node => node.remove());
    };
    if (mode === 'paragraph') {
      status.textContent = '把鼠标移到英文段落，点击「翻译这一段」。';
      document.body.append(hover);
      hover.onclick = event => { if (event.isTrusted && current) translate(current); };
      document.addEventListener('pointermove', moved, true);
      return;
    }
    const matches = Array.from(document.querySelectorAll<HTMLElement>('article p, main p, p, blockquote'))
      .filter(node => eligible(node) && !node.querySelector('p'));
    const paragraphs = matches.slice(0, maxParagraphs);
    status.textContent = paragraphs.length ? (matches.length > maxParagraphs ? '本次处理前 120 段。' : '') : '没有找到可翻译的英文段落。';
    if (mode === 'chinese') {
      paragraphs.forEach(paragraph => { const line = document.createElement('p'); feed.append(line); translate(paragraph, line); });
    } else {
      observer = new IntersectionObserver(entries => {
        for (const item of entries) if (item.isIntersecting) { observer?.unobserve(item.target); translate(item.target as HTMLElement); }
      }, { rootMargin: '150px' });
      paragraphs.forEach(paragraph => observer?.observe(paragraph));
    }
  }
  return { start, close };
}
