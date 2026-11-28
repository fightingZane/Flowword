import { browser } from 'wxt/browser';
import { cropImagePixels, imageRect, imageViewport } from '../../src/core/image-capture';
import { layoutOcrLines, layoutOcrText } from '../../src/core/ocr-layout';
import { recognizeLocalImage } from '../../src/services/local-ocr';

let busy = false;

// localOcrMessage 只接收后台服务worker发送的固定识别任务，sender用于拒绝网页和扩展普通页面
// 截图是浏览器生成的PNG数据，不接受远程图片URL，处理后关闭隐藏页面释放所有像素
async function localOcrMessage(message: unknown, sender: { id?: string; url?: string; tab?: unknown }): Promise<object | undefined> {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'FLOWWORD_OCR_RUN') return;
  const background = new URL('background.js', browser.runtime.getURL('/')).href;
  if (sender.id !== browser.runtime.id || sender.tab || sender.url !== background) return { ok: false, error: '只允许后台执行本地OCR' };
  if (busy) return { ok: false, error: '本地OCR正在处理上一张图片' };
  busy = true;
  let bitmap: ImageBitmap | undefined; let canvas: HTMLCanvasElement | undefined;
  try {
    const input = message as Record<string, unknown>;
    if (input.target !== 'offscreen' || typeof input.screenshot !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(input.screenshot) || input.screenshot.length > 48_000_000) throw new Error('本地图片数据无效');
    const viewport = imageViewport(input.viewport); const rect = imageRect(input.rect, viewport);
    const binary = atob(input.screenshot.split(',')[1]!); const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' })); const crop = cropImagePixels(rect, viewport, bitmap.width, bitmap.height);
    canvas = document.createElement('canvas'); canvas.width = crop.width; canvas.height = crop.height; const drawing = canvas.getContext('2d');
    if (!drawing) throw new Error('浏览器无法创建本地识别画布');
    drawing.fillStyle = '#fff'; drawing.fillRect(0, 0, canvas.width, canvas.height);
    drawing.drawImage(bitmap, crop.source.left, crop.source.top, crop.source.width, crop.source.height, 0, 0, crop.width, crop.height);
    const result = await recognizeLocalImage(canvas);
    // 结果卡顶部的小预览：等比缩到 480×240 以内的 JPEG，只回给发起框选的本页，不保存
    const scale = Math.min(1, 480 / canvas.width, 240 / canvas.height); const thumb = document.createElement('canvas'); thumb.width = Math.max(1, Math.round(canvas.width * scale)); thumb.height = Math.max(1, Math.round(canvas.height * scale));
    thumb.getContext('2d')?.drawImage(canvas, 0, 0, thumb.width, thumb.height); const preview = thumb.toDataURL('image/jpeg', .85); thumb.width = 0; thumb.height = 0;
    const layout = result.lines.length ? layoutOcrLines(result.lines) : layoutOcrText(result.text);
    return { ok: true, confidence: result.confidence, text: layout.text, blocks: layout.blocks, units: layout.units, defaultMode: layout.defaultMode, preview };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '本地图片识别失败' }; }
  finally { bitmap?.close(); if (canvas) { canvas.width = 0; canvas.height = 0; } busy = false; }
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'FLOWWORD_OCR_RUN' || message.target !== 'offscreen') return;
  return localOcrMessage(message, sender);
});
