import { afterEach, expect, it, vi } from 'vitest';
import { readCloudText } from '../src/services/cloud-stream';

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
const originalLocation = globalThis.location;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
  else globalThis.window = originalWindow;
  if (originalLocation === undefined) Reflect.deleteProperty(globalThis, 'location');
  else globalThis.location = originalLocation;
  vi.resetModules();
});

async function setupDesktopShim() {
  const subscribers = new Set<(event: Record<string, unknown>) => void>();
  const invoke = vi.fn(async (command: string, payload?: unknown) => {
    if (command === 'network:fetch') {
      return { status: 200, headers: { 'content-type': 'text/event-stream' }, stream: true };
    }
    return { ok: true, payload };
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { href: 'https://app.flowword/index.html', search: '' },
      flowwordDesktop: { invoke, subscribe: (fn: (event: Record<string, unknown>) => void) => subscribers.add(fn) },
    },
  });
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { href: 'https://app.flowword/index.html', search: '' },
  });
  await import('../desktop/renderer/browser');
  const emit = (event: Record<string, unknown>) => { for (const fn of subscribers) fn(event); };
  return { invoke, emit };
}

it('桌面流式 fetch 垫片处理多字节中文分块、netEnd 错误与中途取消', async () => {
  const { invoke, emit } = await setupDesktopShim();

  // 1. 正常流式分块（含中文）并由 readCloudText 逐段消费
  const response = await fetch('https://fixture.test/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stream: true, messages: [] }),
  });
  const fetchCall = invoke.mock.calls.find(([cmd]) => cmd === 'network:fetch');
  expect(fetchCall?.[1]).toMatchObject({ stream: true });
  const id1 = (fetchCall![1] as { id: string }).id;
  const previews: string[] = [];
  const reading = readCloudText(response, 'chat-completions', text => previews.push(text));
  emit({ netChunk: { id: id1, text: 'data: {"choices":[{"delta":{"content":"一句话：注意力"}}]}\n\n' } });
  await new Promise(resolve => setTimeout(resolve, 90));
  emit({ netChunk: { id: id1, text: 'data: {"choices":[{"delta":{"content":"模型。"}}]}\n\ndata: [DONE]\n\n' } });
  emit({ netEnd: { id: id1 } });
  expect(await reading).toBe('一句话：注意力模型。');
  expect(previews.at(-1)).toBe('一句话：注意力模型。');

  // 2. netEnd 带错误时流报错
  invoke.mockClear();
  const erroredResponse = await fetch('https://fixture.test/chat', {
    method: 'POST',
    body: JSON.stringify({ stream: true }),
  });
  const id2 = (invoke.mock.calls.find(([cmd]) => cmd === 'network:fetch')![1] as { id: string }).id;
  const errorRead = erroredResponse.text();
  emit({ netChunk: { id: id2, text: '部分内容' } });
  emit({ netEnd: { id: id2, error: '接口响应中断，请重试' } });
  await expect(errorRead).rejects.toThrow('接口响应中断，请重试');

  // 3. 中途取消时向宿主发 network:cancel 并中止读取
  invoke.mockClear();
  const controller = new AbortController();
  const cancelledResponse = await fetch('https://fixture.test/chat', {
    method: 'POST',
    body: JSON.stringify({ stream: true }),
    signal: controller.signal,
  });
  const id3 = (invoke.mock.calls.find(([cmd]) => cmd === 'network:fetch')![1] as { id: string }).id;
  const reader = cancelledResponse.body!.getReader();
  const nextChunk = reader.read();
  controller.abort();
  await expect(nextChunk).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).toHaveBeenCalledWith('network:cancel', id3);
});
