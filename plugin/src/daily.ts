import { logicalToday } from "./day";

export class DailyTasks {
  private lastDay?: string;
  private running = false;

  constructor(private tasks: readonly ((day: string) => Promise<unknown>)[], private today: () => string = logicalToday) {}

  async tick(): Promise<void> {
    const day = this.today();
    if (this.running || this.lastDay === day) return;
    this.running = true;
    this.lastDay = day;
    try {
      for (const task of this.tasks) {
        try {
          await task(day);
        } catch (error) {
          console.error("[咕咕] 每日任务", error);
        }
      }
    } finally {
      this.running = false;
    }
  }
}

/** 把启动时的后台维护推迟到首屏画完之后；未自动打开主页时超时兜底执行 */
export class StartupGate {
  private fired = false;
  private cancelled = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private onReady: () => void,
    private fallbackMs = 5000,
    private scheduleAfterFirstScreen: (fn: () => void) => void = (fn) => { setTimeout(fn, 0); },
  ) {}

  arm() {
    if (this.fired || this.cancelled || this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.fire();
    }, this.fallbackMs);
  }

  notifyFirstScreen() {
    if (this.fired || this.cancelled) return;
    this.fired = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.scheduleAfterFirstScreen(() => {
      if (!this.cancelled) this.onReady();
    });
  }

  private fire() {
    if (this.fired || this.cancelled) return;
    this.fired = true;
    this.onReady();
  }

  cancel() {
    this.cancelled = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
