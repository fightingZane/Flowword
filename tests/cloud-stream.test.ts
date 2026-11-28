import { describe, expect, it } from 'vitest';
import { cloudTextPreview, readCloudText } from '../src/services/cloud-stream';

function sse(chunks: string[]): Response {
  const bytes = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(bytes.encode(chunk));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

describe('云端输出流', () => {
  it('拼接拆包的 Chat Completions 事件并提前提取译文前缀', async () => {
    const first = JSON.stringify({ choices: [{ delta: { content: '{"translation":"已经' } }] });
    const second = JSON.stringify({ choices: [{ delta: { content: '生成"}' } }] });
    const partials: string[] = [];
    const full = await readCloudText(sse(['da', 'ta: ' + first + '\r\n', '\r\ndata: ' + second, '\n\ndata: [DONE]\n\n']), 'chat-completions', text => partials.push(cloudTextPreview(text, 'translation')));
    expect(full).toBe('{"translation":"已经生成"}');
    expect(partials[0]).toBe('已经');
  });

  it('接收 Responses 文本增量，只认可完成事件', async () => {
    const first = 'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: '{"analysis":"句子主干"}' }) + '\n\n';
    await expect(readCloudText(sse([first, 'data: {"type":"response.completed"}\n\n']), 'responses')).resolves.toBe('{"analysis":"句子主干"}');
    await expect(readCloudText(sse([first]), 'responses')).rejects.toThrow('提前结束');
    await expect(readCloudText(sse([first, 'data: {"type":"response.incomplete"}\n\n']), 'responses')).rejects.toThrow('未完整生成');
  });

  it('普通 JSON 响应仍可读，预览只接受纯文本字段', async () => {
    await expect(readCloudText(Response.json({ choices: [{ message: { content: '普通结果' } }] }), 'chat-completions')).resolves.toBe('普通结果');
    expect(cloudTextPreview('{"analysis":"正在说明\\u59', 'analysis')).toBe('正在说明');
    expect(cloudTextPreview('{"translation":"<img>中文', 'translation')).toBe('');
  });
});
