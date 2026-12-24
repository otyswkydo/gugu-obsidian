// 逻辑日自动调度器：启动延后 20 秒首次检查，之后每分钟看逻辑日换日（凌晨 4 点界线）；支持串行防重入重查。
import { logicalToday } from "./day";

export const AUTO_STARTUP_MS = 20_000;

export class LogicalDayScheduler<T> {
  private lastDay?: string;
  private ready = false;
  private running = false;
  private rerun = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private task: (day: string) => Promise<T>,
    private opts: { today?: () => string; delayMs?: number; label?: string } = {},
  ) {}

  start() {
    if (this.timer !== null || this.ready) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.ready = true;
      void this.run();
    }, this.opts.delayMs ?? AUTO_STARTUP_MS);
  }

  stop() {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  tick() {
    if (!this.ready) return;
    const day = this.opts.today ? this.opts.today() : logicalToday();
    if (day !== this.lastDay) void this.run();
  }

  recheck() {
    if (!this.ready) return;
    void this.run();
  }

  async run(): Promise<T | null> {
    if (this.running) {
      this.rerun = true;
      return null;
    }
    this.running = true;
    let last: T | null = null;
    try {
      do {
        this.rerun = false;
        const day = this.opts.today ? this.opts.today() : logicalToday();
        this.lastDay = day;
        last = await this.task(day);
      } while (this.rerun);
    } catch (e) {
      console.error(`[咕咕] ${this.opts.label ?? "自动检查"}`, e);
    } finally {
      this.running = false;
    }
    return last;
  }
}
