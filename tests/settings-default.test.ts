import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ stored: {} as Record<string, unknown> }));
vi.mock('wxt/browser', () => ({ browser: { storage: { local: { get: async () => ({ ...state.stored }) } } } }));
import { DEFAULT_SETTINGS, readSettings } from '../src/storage/settings';

beforeEach(() => { state.stored = {}; });

it('学习助手没有总开关：新装和未写入时默认开启，进入视频就能用', async () => {
  expect(DEFAULT_SETTINGS.enabled).toBe(true);
  expect((await readSettings()).enabled).toBe(true);
  state.stored['flowword.enabled.v1'] = true;
  expect((await readSettings()).enabled).toBe(true);
});

it('只有显式写入 false 才视为关闭（内部与测试用，界面不再提供）', async () => {
  state.stored['flowword.enabled.v1'] = false;
  expect((await readSettings()).enabled).toBe(false);
});
