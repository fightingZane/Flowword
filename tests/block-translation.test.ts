import { describe, expect, it, vi } from 'vitest';
import { parseCloudBlocks, requestCloudBlocks } from '../src/services/cloud';
import type { ProviderConfig } from '../src/storage/provider';

const cloudConfig: ProviderConfig = {
  mode: 'cloud',
  protocol: 'chat-completions',
  endpoint: 'https://api.deepseek.com/chat/completions',
  model: 'deepseek-chat',
  apiKey: 'test-key',
  prefetch: false,
  prefetchExpressions: false,
};

describe('block translation', () => {
  it('parseCloudBlocks 按编号解析批量译文并忽略错位、空值和含 HTML 的条目', () => {
    const items = [
      { id: 'u1', text: '1. Fix first (P0)' },
      { id: 'u2', text: 'calstatus should not block shutdown.' },
      { id: 'u3', text: 'The firmware waits for commands.json:38.' },
    ];
    const parsed = parseCloudBlocks({
      choices: [{
        message: {
          content: JSON.stringify({
            translations: [
              { id: 'u1', translation: '1. 优先修复（P0）' },
              { id: 'u2', translation: '<b>非法标签</b>' },
              { id: 'unknown', translation: '无关条目' },
              { id: 'u3', translation: '固件会等待 commands.json:38。' },
            ],
          }),
        },
      }],
    }, items);
    expect(parsed).toEqual({
      u1: '1. 优先修复（P0）',
      u3: '固件会等待 commands.json:38。',
    });
  });

  it('requestCloudBlocks 一次发送带编号列表并在 DeepSeek 域名关闭思考', async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      expect(body.thinking).toEqual({ type: 'disabled' });
      const userPayload = JSON.parse(body.messages[1].content);
      expect(userPayload.items).toEqual([
        { id: 'u1', text: 'First group.' },
        { id: 'u2', text: 'Second group.' },
      ]);
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              translations: [
                { id: 'u1', translation: '第一组。' },
                { id: 'u2', translation: '第二组。' },
              ],
            }),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const result = await requestCloudBlocks(cloudConfig, [
      { id: 'u1', text: 'First group.' },
      { id: 'u2', text: 'Second group.' },
    ], fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ u1: '第一组。', u2: '第二组。' });
  });
});
