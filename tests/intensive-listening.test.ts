import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReplayController } from '../src/core/replay-controller';
import { IntensiveListeningController } from '../src/core/intensive-listening';
class Video extends EventTarget {
  private time = 0; currentSrc = 'fixture.webm'; duration = 30; isConnected = true; paused = true; playbackRate = 1.1;
  // currentTime 读取模拟时间，写入时模拟浏览器seek完成，advance仅模拟自然播放推进
  get currentTime() { return this.time; }
  set currentTime(value: number) { this.time = value; this.dispatchEvent(new Event('seeking')); this.dispatchEvent(new Event('seeked')); }
  // advance 自然推进媒体时间，value为目标秒数，不产生用户跳转事件
  advance(value: number) { this.time = value; }
  // play 模拟媒体开始，不代表浏览器或真实网站已经验证
  play = vi.fn(async () => { this.paused = false; this.dispatchEvent(new Event('play')); });
  // pause 模拟句末暂停，触发共用重听控制器的真实事件处理
  pause = vi.fn(() => { this.paused = true; this.dispatchEvent(new Event('pause')); });
}
beforeEach(() => vi.useFakeTimers()); afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
it('repeats a known subtitle range and restores original speed when understood', async () => {
  const video = new Video(); const controller = new IntensiveListeningController(new ReplayController());
  await controller.start(video, { start: 2, end: 4 }, () => true, .65); expect(video.playbackRate).toBe(.65);
  video.advance(4); await vi.advanceTimersByTimeAsync(300); expect(video.play).toHaveBeenCalledTimes(2); expect(video.currentTime).toBe(2);
  await controller.understood(); expect(video.currentTime).toBe(4); expect(video.playbackRate).toBe(1.1); expect(video.paused).toBe(false);
  await vi.advanceTimersByTimeAsync(1000); expect(video.play).toHaveBeenCalledTimes(3);
});
it('stop prevents future replay and rejects invalid ranges or rates', async () => {
  const video = new Video(); const controller = new IntensiveListeningController(new ReplayController());
  await controller.start(video, { start: 1, end: 3 }, () => true); video.advance(3); await vi.advanceTimersByTimeAsync(30); controller.stop(); await vi.advanceTimersByTimeAsync(500); expect(video.play).toHaveBeenCalledOnce();
  expect(video.playbackRate).toBe(1.1); await expect(controller.start(video, { start: 1, end: 1 }, () => true)).rejects.toThrow(); await expect(controller.start(video, { start: 1, end: 3 }, () => true, .1)).rejects.toThrow();
});
it('uncertain DOM boundary exits safely rather than looping forever', async () => {
  const video = new Video(); const unavailable = vi.fn(); const controller = new IntensiveListeningController(new ReplayController());
  await controller.start(video, { start: 1, end: 3 }, () => true, .8, () => () => false, unavailable); video.advance(32); await vi.advanceTimersByTimeAsync(30);
  expect(unavailable).toHaveBeenCalledOnce(); expect(video.playbackRate).toBe(1.1); expect(video.play).toHaveBeenCalledOnce();
});
it('creates a fresh DOM boundary per loop and never jumps to an unconfirmed observed end', async () => {
  const video = new Video(); const controller = new IntensiveListeningController(new ReplayController()); const factory = vi.fn(() => () => false);
  await controller.start(video, { start: 1, end: 3 }, () => true, .8, factory); video.advance(2.2); await controller.understood();
  expect(video.currentTime).toBe(2.2); expect(controller.active).toBe(false);
  const confirmed = vi.fn(() => () => video.currentTime >= 5);
  await controller.start(video, { start: 1, end: 3 }, () => true, .8, confirmed); video.advance(5); await vi.advanceTimersByTimeAsync(300);
  expect(confirmed).toHaveBeenCalledTimes(2); expect(controller.active).toBe(true); await controller.understood(); expect(video.currentTime).toBe(5);
});
it('stopping an inactive intensive session does not cancel unrelated normal replay', async () => {
  const video = new Video(); const replay = new ReplayController(); const controller = new IntensiveListeningController(replay);
  await replay.repeat(video, { start: 1, end: 3 }, () => true); controller.stop(); expect(replay.active).toBe(true); replay.cancel();
});
it('a failed identity check releases the speed change and ends the intensive session', async () => {
  const video = new Video(); const controller = new IntensiveListeningController(new ReplayController());
  await expect(controller.start(video, { start: 1, end: 3 }, () => { throw new Error('fixture identity failure'); }, .5)).rejects.toThrow('identity failure');
  expect(controller.active).toBe(false); expect(video.playbackRate).toBe(1.1);
});
