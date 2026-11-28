import { responsesOutputText } from './responses-adapter';

// readCloudText 读取 SSE 或标准 JSON，未收到正常结束标记时丢弃未完成结果
export async function readCloudText(response: Response, protocol: 'chat-completions' | 'responses', update?: (text: string) => void): Promise<unknown> {
  if (!response.headers?.get('content-type')?.includes('text/event-stream')) {
    const payload = await response.json();
    return protocol === 'responses' ? responsesOutputText(payload) : payload?.choices?.[0]?.message?.content;
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('云端响应没有正文');
  const decoder = new TextDecoder();
  let pending = '';
  let text = '';
  let complete = false;
  let lastUpdate = 0;
  function consume(frame: string) {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data === '[DONE]') { complete = true; return; }
    let event;
    try { event = JSON.parse(data); } catch { throw new Error('云端流式响应格式无效'); }
    const reason = event?.choices?.[0]?.finish_reason;
    if (event?.error || ['error', 'response.failed', 'response.incomplete'].includes(event?.type) ||
        (reason && reason !== 'stop')) throw new Error('云端输出未完整生成，请重试');
    if (event?.type === 'response.completed') { complete = true; return; }
    const delta = protocol === 'responses' ? (event?.type === 'response.output_text.delta' ? event.delta : undefined) : event?.choices?.[0]?.delta?.content;
    if (typeof delta !== 'string' || !delta) return;
    text += delta;
    if (text.length > 20000) throw new Error('云端输出过长');
    if (update && Date.now() - lastUpdate >= 80) { lastUpdate = Date.now(); update(text); }
  }
  try {
    while (!complete) {
      const part = await reader.read();
      pending += decoder.decode(part.value, { stream: !part.done });
      if (pending.length > 100000) throw new Error('云端事件过长');
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop() ?? '';
      for (const frame of frames) { consume(frame); if (complete) break; }
      if (part.done) { if (!complete && pending) consume(pending); break; }
    }
    if (!complete) throw new Error('云端连接提前结束，请重试');
    return text;
  } finally { await reader.cancel().catch(() => {}); }
}

// cloudTextPreview 从受支持的 JSON 字符串字段读取纯文本前缀，不曝光服务原始事件
export function cloudTextPreview(text: string, field: 'translation' | 'analysis'): string {
  const prefix = /^\s*(?:```(?:json)?\s*)?\{\s*"(translation|analysis)"\s*:\s*"/.exec(text);
  if (!prefix || prefix[1] !== field) return '';
  const match = /^((?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*)/.exec(text.slice(prefix[0].length));
  if (!match?.[1]) return '';
  try {
    const preview = JSON.parse('"' + match[1] + '"') as string;
    return /[\u3400-\u9fff]/.test(preview) && !/[<>]/.test(preview) ? preview.slice(0, field === 'analysis' ? 4000 : 12000) : '';
  } catch { return ''; }
}
