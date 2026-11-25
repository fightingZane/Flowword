import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReconcileScheduler, reconcileDelay } from '../src/core/reconcile-scheduler';

afterEach(() => vi.useRealTimers());
describe('页面协调调度', () => {
  it('前台播放保留150ms，其他状态降低轮询', () => {
    const state = { enabled: true, hidden: false, video: true, playing: true };
    expect(reconcileDelay(state)).toBe(150);
    expect(reconcileDelay({ ...state, playing: false })).toBe(750);
    expect(reconcileDelay({ ...state, video: false })).toBe(2000);
    expect(reconcileDelay({ ...state, hidden: true })).toBe(5000);
    expect(reconcileDelay({ ...state, enabled: false })).toBe(10000);
  });
  it('普通网页20秒只扫描11次，事件可立即唤醒并合并', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const scheduler = new ReconcileScheduler(run, () => ({ enabled: true, hidden: false, video: false, playing: false }));
    scheduler.wake(); vi.advanceTimersByTime(20000);
    expect(run).toHaveBeenCalledTimes(11);
    scheduler.wake(); scheduler.wake(); scheduler.wake(); vi.advanceTimersByTime(0);
    expect(run).toHaveBeenCalledTimes(12);
    scheduler.dispose(); vi.advanceTimersByTime(20000);
    expect(run).toHaveBeenCalledTimes(12);
  });
  it('活动改变后按最新周期调度，失效后不能被事件重新唤醒', () => {
    vi.useFakeTimers();
    const state = { enabled: true, hidden: true, video: true, playing: true };
    const run = vi.fn(); const scheduler = new ReconcileScheduler(run, () => state);
    scheduler.wake(); vi.advanceTimersByTime(1000); expect(run).toHaveBeenCalledTimes(1);
    state.hidden = false; scheduler.wake(); vi.advanceTimersByTime(300);
    expect(run).toHaveBeenCalledTimes(4);
    scheduler.dispose(); scheduler.wake(); vi.advanceTimersByTime(10000);
    expect(run).toHaveBeenCalledTimes(4);
  });
});
