export interface ReconcileActivity { enabled: boolean; hidden: boolean; video: boolean; playing: boolean }

// reconcileDelay 根据页面活动选择兜底周期，state 不包含页面文本
// 播放中的前台视频保留字幕响应，普通网页和后台页面降低扫描频率
export function reconcileDelay(state: ReconcileActivity): number {
  if (!state.enabled) return 10000;
  if (state.hidden) return 5000;
  if (!state.video) return 2000;
  return state.playing ? 150 : 750;
}

// ReconcileScheduler 协调事件唤醒与低频兜底，run 执行采样，activity 提供最新状态
// wake 合并连续事件，dispose 后绝不重新启动，不依赖后台服务常驻
export class ReconcileScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private immediate = false;
  constructor(private readonly run: () => void, private readonly activity: () => ReconcileActivity) {}

  // wake 请求尽快协调，无参数，同一事件批次只执行一次
  wake(): void {
    if (this.stopped || this.immediate) return;
    clearTimeout(this.timer);
    this.immediate = true;
    this.timer = setTimeout(() => this.tick(), 0);
  }

  // tick 执行当前任务，无参数，即使页面采样异常也恢复下一次兜底
  private tick(): void {
    if (this.stopped) return;
    this.immediate = false;
    try { this.run(); }
    finally {
      if (!this.stopped && !this.immediate) this.timer = setTimeout(() => this.tick(), reconcileDelay(this.activity()));
    }
  }

  // dispose 释放定时器，无参数，用于内容脚本失效清理
  dispose(): void { this.stopped = true; clearTimeout(this.timer); }
}
