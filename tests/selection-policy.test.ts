import { describe, expect, it, vi } from 'vitest';
vi.mock('wxt/browser', () => ({ browser: {} }));
import { shouldAutoTranslateSelection } from '../src/core/selection-policy';
import { sanitizeSelection } from '../src/storage/settings';
describe('普通与固定划词请求开关', () => {
  it('旧配置升级不暗中开启固定自动翻译', () => { expect(sanitizeSelection(undefined).hoverEnabled).toBe(false); expect(sanitizeSelection({ enabled: false, hoverEnabled: true })).toMatchObject({ enabled: false, hoverEnabled: true }); expect(sanitizeSelection(undefined).fixedAutoTranslate).toBe(false); expect(sanitizeSelection({ autoTranslate: true }).fixedAutoTranslate).toBe(false); expect(sanitizeSelection({ fixedAutoTranslate: 'true' }).fixedAutoTranslate).toBe(false); });
  it('两个模式各自遵守独立开关及可信手势', () => {
    for (const fixed of [false, true]) for (const normal of [false, true]) for (const pinned of [false, true]) for (const trusted of [false, true]) expect(shouldAutoTranslateSelection(fixed, normal, pinned, trusted)).toBe(trusted && (fixed ? pinned : normal));
  });
});

