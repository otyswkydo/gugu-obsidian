// 索引与主题页自动刷新（决定 4，ADR-0008）：
//   电脑端可写库，改了 整理/ 或 我的/（刷索引）、我的/想法/ 或 整理/31 想法卡/（刷主题页）后，
//   停手 30 秒合并刷新一次；AI 运行期间暂停，等它跑完那次一起刷；插件自己写出的索引/主题页不重复触发；手机不刷。
//   每日任务再调 ensureFresh() 兜底：buildIndexes(io, true) 查到过期就刷。
import { MINE, P, TIDY, under } from "../paths";

export const INDEX_REFRESH_DELAY_MS = 30_000;
const OWN_WRITE_TTL_MS = 5_000;

const isGeneratedIndexOrTopic = (path: string): boolean =>
  path === "索引.md" || path.endsWith("/索引.md") || under(path, P.topics);

const needsIndexRefresh = (path: string): boolean =>
  (under(path, TIDY) || under(path, MINE)) && !isGeneratedIndexOrTopic(path);

const needsTopicsRefresh = (path: string): boolean =>
  (under(path, P.ideas) || under(path, P.cards)) && !isGeneratedIndexOrTopic(path);

type TimerId = ReturnType<typeof globalThis.setTimeout>;

export interface IndexWatcherDeps {
  enabled: () => boolean;
  isAiBusy: () => boolean;
  buildIndex: (check: boolean, onWrite?: (rel: string) => void) => Promise<string[]>;
  refreshTopics: (onWrite?: (rel: string) => void) => Promise<unknown>;
  /** 写盘前标记安静，避免主页重画或自身监听循环 */
  quietly?: (rel: string) => void;
  delayMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => TimerId;
  clearTimer?: (id: TimerId) => void;
  onError?: (what: string, err: unknown) => void;
}

export class IndexWatcher {
  private timer: TimerId | null = null;
  private dirtyIndex = false;
  private dirtyTopics = false;
  private flushing = false;
  private flushTask: Promise<void> | null = null;
  private ownWrites = new Map<string, number>();

  constructor(private deps: IndexWatcherDeps) {}

  private now() {
    return (this.deps.now ?? Date.now)();
  }

  private markOwnWrite(rel: string) {
    this.ownWrites.set(rel, this.now());
    this.deps.quietly?.(rel);
  }

  private isSelfWritten(path: string): boolean {
    const at = this.ownWrites.get(path);
    if (at === undefined) return false;
    if (this.now() - at <= OWN_WRITE_TTL_MS) return true;
    this.ownWrites.delete(path);
    return false;
  }

  private cancelTimer() {
    if (this.timer === null) return;
    (this.deps.clearTimer ?? ((t: TimerId) => globalThis.clearTimeout(t)))(this.timer);
    this.timer = null;
  }

  private schedule() {
    this.cancelTimer();
    const delay = this.deps.delayMs ?? INDEX_REFRESH_DELAY_MS;
    const schedule = this.deps.setTimer ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
    this.timer = schedule(() => {
      this.timer = null;
      void this.flush();
    }, delay);
  }

  touch(path: string) {
    if (!this.deps.enabled()) return;
    if (this.isSelfWritten(path)) return;
    if (this.flushing && isGeneratedIndexOrTopic(path)) return;
    const wantIndex = needsIndexRefresh(path);
    const wantTopics = needsTopicsRefresh(path);
    if (!wantIndex && !wantTopics) return;
    if (wantIndex) this.dirtyIndex = true;
    if (wantTopics) this.dirtyTopics = true;
    if (this.deps.isAiBusy()) {
      this.cancelTimer();
      return;
    }
    this.schedule();
  }

  /** AI 动作跑完后调用：AI 已经刷过的清掉，残留的脏标记立即合并补刷 */
  async onAiFinished(ran: { index?: boolean; topics?: boolean } = {}): Promise<void> {
    if (!this.deps.enabled()) return;
    if (ran.index) this.dirtyIndex = false;
    if (ran.topics) this.dirtyTopics = false;
    if (this.dirtyIndex || this.dirtyTopics) {
      await this.flush();
    }
  }

  async flush(): Promise<void> {
    this.cancelTimer();
    if (!this.deps.enabled() || this.deps.isAiBusy() || this.flushing) return;
    if (!this.dirtyIndex && !this.dirtyTopics) return;

    const runIndex = this.dirtyIndex;
    const runTopics = this.dirtyTopics;
    this.dirtyIndex = false;
    this.dirtyTopics = false;
    this.flushing = true;

    let topicsWrote = false;
    const onWrite = (rel: string) => this.markOwnWrite(rel);
    const task = (async () => {
      try {
        if (runTopics) {
          try {
            await this.deps.refreshTopics((rel) => {
              topicsWrote = true;
              onWrite(rel);
            });
          } catch (err) {
            this.deps.onError?.("自动刷新主题页", err);
          }
        }
        if (runIndex || topicsWrote) {
          try {
            await this.deps.buildIndex(false, onWrite);
          } catch (err) {
            this.deps.onError?.("自动刷新索引", err);
          }
        }
      } finally {
        this.flushing = false;
        this.flushTask = null;
        if ((this.dirtyIndex || this.dirtyTopics) && this.deps.enabled() && !this.deps.isAiBusy()) {
          this.schedule();
        }
      }
    })();
    this.flushTask = task;
    return task;
  }

  /** 等待当前正在执行的刷新完成 */
  async idle(): Promise<void> {
    while (this.flushTask) await this.flushTask;
  }

  /** 每日任务兜底：先 check，查到过期才写盘 */
  async ensureFresh(): Promise<boolean> {
    if (!this.deps.enabled()) return false;
    if (this.deps.isAiBusy()) {
      this.dirtyIndex = true;
      return false;
    }
    try {
      const stale = await this.deps.buildIndex(true);
      if (!stale.length) return false;
      await this.deps.buildIndex(false, (rel) => this.markOwnWrite(rel));
      this.dirtyIndex = false;
      return true;
    } catch (err) {
      this.deps.onError?.("每日任务检查索引", err);
      return false;
    }
  }

  dispose() {
    this.cancelTimer();
    this.dirtyIndex = false;
    this.dirtyTopics = false;
  }
}
