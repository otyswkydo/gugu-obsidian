// 界面先按最后一次排期画。停手三秒后逐条写入，同一事件在途时的新改动留给下一轮。
import { Conflict, isOwnCalendar, OWN_CALENDAR, type CalEvent } from "./caldav";
import type { EventChange } from "./evedit";
import { isSharedEvent, type SharedEvent } from "./shared";

type EventWrite = { kind: "event"; before: CalEvent | null; event: CalEvent; attempted?: CalEvent };
type BlockWrite = { kind: "block"; uid: string; key: string; title: string; day: string | null; start?: string; end?: string };
type Write = EventWrite | BlockWrite;
// 自己的日历可能叫「咕咕」也可能是旧名字，算同一个
const id = (e: Pick<CalEvent, "uid" | "calendar">) => JSON.stringify([isOwnCalendar(e.calendar) ? OWN_CALENDAR : e.calendar, e.uid]);
const keyOf = (w: Write) => id(w.kind === "event" ? w.event : { uid: w.uid, calendar: OWN_CALENDAR });
const preview = ({ uid, title, calendar, start, end, allDay, color }: SharedEvent): CalEvent => ({
  uid, title, calendar, start, end, allDay, color, source: "caldav", own: uid.startsWith("lifesystem-"),
  lock: null, raw: "", href: "", etag: "",
});
const withMeta = (e: CalEvent, meta?: { href?: string; etag?: string }): CalEvent => ({
  ...preview(e),
  href: typeof meta?.href === "string" ? meta.href : e.href,
  etag: typeof meta?.etag === "string" ? meta.etag : e.etag,
});
const delay = 3000;

export class PendingCalendar {
  private jobs = new Map<string, Write>();
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = false;
  error = "";
  save: (rows: EventWrite[]) => void = () => {};
  changed: () => void = () => {};
  failed: (message: string, conflict?: boolean) => void = () => {};

  constructor(private send: (w: Write) => Promise<{ href?: string; etag?: string } | void>) {}

  get size() { return this.jobs.size; }

  /** 拖动中推迟尚未开始的上传。 */
  postpone() { if (this.timer !== undefined) this.later(); }
  hasBlock(uid: string) { return this.jobs.has(id({ calendar: OWN_CALENDAR, uid })); }

  // 本机只存日程的显示字段。重启后必须从服务器重新取得 href、原文和版本。
  restore(rows: unknown) {
    if (!Array.isArray(rows)) return;
    for (const { before, event, attempted } of rows.filter((r) => r && r.kind === "event")) {
      if (!isSharedEvent(event) || event.source !== "caldav" || !event.uid) continue;
      if (before === null ? !/^lifesystem-ev-[a-z0-9]+$/u.test(event.uid)
        : !isSharedEvent(before) || before.source !== "caldav" || id(before) !== id(event)) continue;
      this.jobs.set(id(event), {
        kind: "event", before: before && preview(before), event: preview(event),
        attempted: isSharedEvent(attempted) && id(attempted) === id(event) ? preview(attempted) : undefined,
      });
    }
    if (this.size) this.later();
  }

  private persist() {
    const rows: EventWrite[] = [];
    for (const w of this.jobs.values()) if (w.kind === "event")
      rows.push({ ...w, before: w.before && preview(w.before) });
    this.save(rows);
  }

  private later() {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      this.timer = undefined;
      await this.running;
      if (!this.stopped && this.timer === undefined && this.size) await this.flush();
    }, delay);
  }

  private put(w: Write) {
    if (this.stopped) throw new Error("日历连接已更改，请重新打开日历");
    const key = keyOf(w), old = this.jobs.get(key);
    this.jobs.set(key, w);
    try { if (w.kind === "event") this.persist(); }
    catch (err) {
      if (old) this.jobs.set(key, old); else this.jobs.delete(key);
      throw err;
    }
    this.later();
    this.changed();
  }

  create(event: CalEvent) { this.put({ kind: "event", before: null, event }); }
  edit(e: CalEvent, change: EventChange) {
    const old = this.jobs.get(id(e));
    const before = old?.kind === "event" ? old.before : e;
    const current = old?.kind === "event" ? old.event : e;
    this.put({ kind: "event", before, event: preview({ ...current, ...change }),
      attempted: old?.kind === "event" ? old.attempted : undefined });
  }
  block(w: Omit<BlockWrite, "kind">) { this.put({ kind: "block", ...w }); }

  display(events: CalEvent[], from: string, to: string) {
    if (!this.size) return events;
    const result = events.filter((e) => e.source !== "caldav" || !this.jobs.has(id(e)));
    for (const w of this.jobs.values()) {
      if (w.kind === "event" && w.event.start.slice(0, 10) <= to && w.event.end.slice(0, 10) >= from) result.push(w.event);
    }
    return result.sort((a, b) => a.start.localeCompare(b.start));
  }

  /** 删除一个尚未发出的新建事件，不必先写进 iCloud 再删除。 */
  cancelNew(e: CalEvent) {
    const key = id(e), job = this.jobs.get(key);
    if (job?.kind !== "event" || job.before || job.attempted) return null;
    this.jobs.delete(key);
    try { this.persist(); } catch (err) { this.jobs.set(key, job); throw err; }
    this.changed();
    return async () => this.put(job);
  }

  async beforeRemote(e: CalEvent) {
    if (!this.jobs.has(id(e))) return;
    await this.flush();
    if (this.error || this.jobs.has(id(e))) throw new Error(this.error || "日程仍在同步，请稍后再试");
  }

  flush(): Promise<void> {
    if (this.running) return this.running;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.running = this.drain().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async drain() {
    this.error = "";
    for (const [key, job] of [...this.jobs]) {
      if (this.stopped || this.timer !== undefined) break;
      if (this.jobs.get(key) !== job) continue;
      try {
        const sending = { ...job };
        if (job.kind === "event") {
          job.attempted = job.event;
          this.persist();
        }
        const sent = await this.send(sending);
        const next = this.jobs.get(key);
        if (next === job) this.jobs.delete(key);
        else if (next?.kind === "event" && job.kind === "event") {
          next.before = withMeta(job.event, sent ?? undefined);
          next.attempted = undefined;
        }
      } catch (err) {
        if (this.stopped) return;
        const conflict = err instanceof Conflict;
        if (conflict) this.jobs.delete(key);
        const message = (err as Error).message;
        if (conflict || !this.error) this.failed(message, conflict);
        this.error = message;
      } finally {
        if (!this.stopped) {
          try { if (job.kind === "event") this.persist(); } catch (err) { this.failed((err as Error).message); }
          this.changed();
        }
      }
    }
  }

  stop() { this.stopped = true; clearTimeout(this.timer); }
}
