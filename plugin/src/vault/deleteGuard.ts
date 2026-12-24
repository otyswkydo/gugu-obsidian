// 删除事件防抖（2–3 秒）：iCloud 同步和外部编辑常见「先删后建」，
// 收到 delete 后先等 2.5 秒，再核对磁盘确实不在了才触发后续处理。
export const DELETE_CONFIRM_MS = 2500;

type TimerId = ReturnType<typeof globalThis.setTimeout>;

export interface DeleteGuardDeps {
  delayMs?: number;
  existsOnDisk: (path: string) => Promise<boolean>;
  onConfirmedDelete: (path: string) => Promise<void> | void;
  setTimer?: (fn: () => void, ms: number) => TimerId;
  clearTimer?: (id: TimerId) => void;
  onError?: (path: string, err: unknown) => void;
}

export class DeleteGuard {
  private timers = new Map<string, TimerId>();

  constructor(private deps: DeleteGuardDeps) {}

  onDelete(path: string) {
    this.cancel(path);
    const delay = this.deps.delayMs ?? DELETE_CONFIRM_MS;
    const schedule = this.deps.setTimer ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
    const id = schedule(() => {
      this.timers.delete(path);
      void (async () => {
        if (await this.deps.existsOnDisk(path)) return;
        await this.deps.onConfirmedDelete(path);
      })().catch((err) => this.deps.onError?.(path, err));
    }, delay);
    this.timers.set(path, id);
  }

  onCreate(path: string) {
    this.cancel(path);
  }

  private cancel(path: string) {
    const id = this.timers.get(path);
    if (id === undefined) return;
    (this.deps.clearTimer ?? ((t: TimerId) => globalThis.clearTimeout(t)))(id);
    this.timers.delete(path);
  }

  dispose() {
    const clear = this.deps.clearTimer ?? ((t: TimerId) => globalThis.clearTimeout(t));
    for (const id of this.timers.values()) clear(id);
    this.timers.clear();
  }
}
