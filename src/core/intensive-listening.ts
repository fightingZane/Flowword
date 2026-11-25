import { ReplayController, type ReplayRange, type ReplayVideo } from './replay-controller';
type ListeningVideo = ReplayVideo & { playbackRate: number };

// IntensiveListeningController 管理当前句循环，replay必须为内容脚本已有的重听实例以共用事件归属
// 外部跳转、换视频、关闭插件时必须调用stop，不创建独立播放器或猜测DOM句尾
export class IntensiveListeningController {
  private video?: ListeningVideo; private originalRate = 1; private generation = 0; private timer?: ReturnType<typeof setTimeout>;
  private range?: ReplayRange;
  private confirmedEnd?: number;
  // constructor 保存共享replay，避免与普通重听竞争同一视频事件
  constructor(private replay: ReplayController) {}
  // active 返回是否仍持有精听会话，无参数，供内容脚本同步界面状态
  get active(): boolean { return this.video !== undefined; }
  // start 从真实range反复播放，isCurrent检查字幕视频仍匹配，rate限定0.5到1.25，结束后留短间隙再循环
  // boundaryFactory为DOM字幕每轮创建新的结束检测，原生字幕可省略，onUnavailable向界面报告无法确认句末
  async start(video: ListeningVideo, range: ReplayRange, isCurrent: () => boolean, rate = .8, boundaryFactory?: () => () => boolean, onUnavailable?: (message: string) => void): Promise<void> {
    this.stop(); if (!Number.isFinite(rate) || rate < .5 || rate > 1.25) throw new Error('精听速度应为 0.5–1.25 倍');
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.end < range.start || (!boundaryFactory && range.end - range.start < .08)) throw new Error('精听需要完整字幕时间范围');
    this.video = video; this.range = range; this.confirmedEnd = boundaryFactory ? undefined : range.end; this.originalRate = video.playbackRate; video.playbackRate = rate; const generation = ++this.generation;
    // loop 仅在本次会话与真实视频仍有效时重听，不跨视频继续循环
    const loop = async () => {
      if (this.generation !== generation) return;
      try {
        if (!video.isConnected || !isCurrent()) { this.stop(); return; }
        await this.replay.repeat(video, range, isCurrent, () => {
          if (this.generation !== generation) return;
          this.confirmedEnd = video.currentTime;
          this.timer = setTimeout(() => void loop().catch((failure) => onUnavailable?.(failure instanceof Error ? failure.message : '精听已停止')), 250);
        }, boundaryFactory?.(), (message) => { this.stop(); onUnavailable?.(message); });
      } catch (failure) { if (this.generation === generation) this.stop(); throw failure; }
    };
    try { await loop(); } catch (failure) { if (this.generation === generation) this.stop(); throw failure; }
  }
  // stop 结束循环并恢复原播放速度，无参数，不擅自继续或暂停用户视频
  stop(): void { this.generation++; clearTimeout(this.timer); this.timer = undefined; if (this.video) { this.replay.cancel(); if (this.video.isConnected) this.video.playbackRate = this.originalRate; } this.video = undefined; this.range = undefined; this.confirmedEnd = undefined; }
  // understood 从当前句末继续，先退出循环恢复原速度，只有原视频仍有效时才播放
  async understood(): Promise<void> { const video = this.video; const end = this.confirmedEnd; this.stop(); if (!video?.isConnected) return; if (end !== undefined) video.currentTime = end; await video.play(); }
}
