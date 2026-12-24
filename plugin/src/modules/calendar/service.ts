// 日历：读苹果日历（CalDAV，账号只存在这台设备），导出 整理/21 日程 的周快照；勾了「允许插件编辑」的日历里能改事件。
import { ensureLocal, type Store } from "../../store";
import { CalDav, CollectionUnavailable, Conflict, readSources, isOwnCalendar, OWN_CALENDAR, pickOwn, sameCalendar, webcalToHttps, type CalEvent, type Calendar, type Http } from "./caldav";
import { expandEvents, parseIcs, type VEvent } from "./ics";
import type { SubLinks } from "../../credentials";
import { dayRule, editIcs, newEventIcs, type EventChange } from "./evedit";
import { renderCalendarSection, weekPath } from "./weekfile";
import { isoWeek, addDays, logicalToday } from "../../day";
import { toShared, type SharedCalendar } from "./shared";
import { BLOCK_NOTE, OLD_BLOCK_NOTE } from "./ics";
import { PendingCalendar } from "./pending";
import type { Pasted } from "./paste";

const SUB_LABEL = "订阅日历";
const CALDAV_TTL = 5 * 60_000;
const BLOCK_PREFIX = "lifesystem-block-";
// 改名以前写进去的描述也认，不然那些时间块再也删不掉
const BLOCK_NOTE_LINE = new RegExp(`^DESCRIPTION:(?:${BLOCK_NOTE}|${OLD_BLOCK_NOTE})\\r?$`, "m");

export interface SyncBlock {
  key: string;
  title: string;
  date: string;
  start: string;
  end: string;
}

export interface Creds {
  user: string;
  pass: string;
  /** 服务器地址，平时不填（就是 iCloud）；测试时连本地的假服务器 */
  base?: string;
}

/** 订阅日历每个源至少缓存这么久；失败后隔多久再试；本机持久化单源上限 1MB */
export const SUB_TTL = 15 * 60_000;
const SUB_RETRY = 60_000;
export const MAX_SUB_CACHE_BYTES = 1024 * 1024;

/** 存进本机的单个订阅源解析结果（不含链接） */
export interface SavedSub {
  events: VEvent[];
  name: string;
  lastOk: number;
  etag?: string;
  lastModified?: string;
}

const headerOf = (headers: Record<string, string> | undefined, name: string) =>
  Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];

/** 一个订阅源的状态（设置页和日历卡片显示；不含链接） */
export interface SubStatus {
  name: string;
  /** 最后一次成功拉取；从没成功过是 null */
  lastOk: number | null;
  /** 上次失败的原因（不含链接）；成功后清掉 */
  error: string | null;
  /** 展开不了的重复规则（事件标题）：没有显示 */
  skipped: string[];
}
interface SubState extends SubStatus {
  events: VEvent[];
  color: string;
  tryAt: number;
  etag?: string;
  lastModified?: string;
}

const overlaps = (event: CalEvent, from: string, to: string) => event.start.slice(0, 10) <= to && event.end.slice(0, 10) >= from;
const snapshotRange = () => {
  const today = logicalToday();
  return { from: addDays(today, -7), to: addDays(today, 60) };
};

function uniqueEvents(events: CalEvent[]) {
  const unique = new Map(events.map((e) => [`${e.uid}|${e.start}`, e]));
  return [...unique.values()].sort((a, b) => a.start.localeCompare(b.start));
}

type Discovery = Awaited<ReturnType<CalDav["discover"]>>;
export interface SavedCtags {
  from: string;
  to: string;
  byUrl: Record<string, string>;
}
export interface SavedDiscovery {
  at: number;
  result: Discovery;
  ctags?: SavedCtags;
}

type NewEvent = Omit<Parameters<typeof newEventIcs>[0], "uid">;
const eventUid = () => `lifesystem-ev-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const midnight = (time: string) => time.endsWith("T24:00") ? addDays(time.slice(0, 10), 1) + "T00:00" : time;

export class CalendarService {
  ready: Promise<void> = Promise.resolve();
  private revision = 0;
  blocksEnabled = () => true;
  readonly pending = new PendingCalendar(async (job) => {
    if (job.kind === "block") {
      if (!this.blocksEnabled()) return;
      await this.syncBlock(job.key, job.title, job.day, job.start, job.end);
      this.acknowledge(this.ownName, job.uid);
      return;
    }
    const e = job.event;
    let before = job.before;
    // 请求可能在服务器写入后才断线。先核对上次送出的版本，不能再创建一份或覆盖别处的改动。
    if (job.attempted) {
      const sent = job.attempted;
      const events = await this.events(sent.start.slice(0, 10), sent.end.slice(0, 10), true);
      const match = events.find((x) => x.source === "caldav" && sameCalendar(x.calendar, e.calendar) && x.uid === e.uid);
      if (match && match.start === sent.start && match.end === sent.end && match.title === sent.title && match.allDay === sent.allDay)
        before = match;
      else if (match && !before) throw new Conflict();
    }
    if (before) {
      const ch: EventChange = {};
      if (before.title !== e.title) ch.title = e.title;
      if (before.start !== e.start || before.end !== e.end) {
        ch.start = e.start;
        ch.end = e.end;
      }
      if (before.allDay !== e.allDay) ch.allDay = e.allDay;
      if (Object.keys(ch).length) {
        const updated = await this.editEvent(before, ch);
        this.acknowledge(e.calendar, e.uid, { ...e, href: updated.href, etag: updated.etag });
        return updated;
      }
    } else {
      const created = await this.createEvent(e.calendar, {
        title: e.title, date: e.start.slice(0, 10), endDate: e.end.slice(0, 10), allDay: e.allDay,
        start: e.start.slice(11), end: e.end.slice(11),
      }, e.uid);
      const calendar = isOwnCalendar(e.calendar) ? this.ownName : e.calendar;
      this.acknowledge(calendar, e.uid, { ...e, calendar, href: created.href, etag: created.etag ?? "" });
      return { href: created.href, etag: created.etag ?? "" };
    }
    this.acknowledge(e.calendar, e.uid, e);
  });

  /** 已提交的结果立即替换旧快照，避免下一次拖动又读到上一个位置。 */
  private acknowledge(calendar: string, uid: string, event?: CalEvent) {
    this.revision++;
    this.updating.clear();
    const next = this.loadSnapshot().filter((e) => e.source !== "caldav" || !sameCalendar(e.calendar, calendar) || e.uid !== uid);
    const { from, to } = snapshotRange();
    if (event && overlaps(event, from, to)) next.push(event);
    try { this.saveSnapshot(uniqueEvents(next)); } catch (err) { console.warn("[咕咕] 日历快照保存失败", err); }
  }

  queueCreate(calendar: string, input: Omit<NewEvent, "notes">) {
    const ev = dayRule(input);
    if (!this.connected || !this.canEdit(calendar)) throw new Error(`不能写入「${calendar}」`);
    const uid = eventUid();
    newEventIcs({ ...ev, uid }, new Date()); // 延迟送出前先在表单内校验
    const last = ev.endDate ?? ev.date;
    this.pending.create({
      calendar, uid, title: ev.title, allDay: ev.allDay, source: "caldav", own: true, lock: null,
      start: ev.allDay ? ev.date : ev.date + "T" + ev.start,
      end: ev.allDay ? last : midnight(last + "T" + ev.end),
      raw: "", href: "", etag: "", color: this.loadSnapshot().find((e) => e.calendar === calendar)?.color ?? "",
    });
  }

  queueEdit(e: CalEvent, ch: EventChange) {
    if (!this.connected || e.source !== "caldav" || e.lock || !this.canEdit(e.calendar)) throw new Error("这个事件不能在插件里改");
    this.pending.edit(e, ch.end ? { ...ch, end: midnight(ch.end) } : ch);
  }

  queueBlock(key: string, title: string, day: string | null, start?: string, end?: string) {
    this.pending.block({ uid: blockUid(key), key, title, day, start, end });
  }

  /** 这个账号里插件自己的日历叫什么：读到日历目录以前先当是新名字 */
  ownName: string = OWN_CALENDAR;
  learnOwn(cals: { name: string }[]) { this.ownName = pickOwn(cals)?.name ?? OWN_CALENDAR; }
  private discovery?: { at: number; result: Promise<Discovery>; pending?: boolean };
  loadDiscovery: () => Promise<SavedDiscovery | null> = async () => null;
  saveDiscovery: (value: SavedDiscovery | null) => Promise<void> = async () => {};
  private restored?: Promise<void>;
  private cache = new Map<string, { at: number; events: CalEvent[] }>();
  private calCache = new Map<string, { ctag: string; from: string; to: string; events: CalEvent[] }>();
  private savedCtags: SavedCtags | null = null;
  private inflightEvents = new Map<string, Promise<CalEvent[]>>();
  /** 上一次从苹果日历读成功是什么时候（日历卡片上显示）；上一次失败的原因 */
  lastSync: number | null = null;
  lastError: string | null = null;
  lastSources: number | null = null;
  sharedUpdatedAt: number | null = null;
  loadShared: () => Promise<SharedCalendar | null> = async () => null;
  saveShared?: (snapshot: SharedCalendar) => Promise<void>;
  loadSnapshot: () => CalEvent[] = () => [];
  saveSnapshot: (events: CalEvent[]) => void = () => {};
  hasSnapshot: () => boolean = () => this.calCache.size > 0 || this.loadSnapshot().length > 0;
  private updating = new Map<string, Promise<CalEvent[]>>();

  /** 每次至少读「前 7 天到后 60 天」：今天页、日 / 周 / 月视图来回切都落在同一份缓存里，不再各自读一遍网络（手机也一样） */
  private readRange(from: string, to: string) {
    const range = snapshotRange();
    return { from: from < range.from ? from : range.from, to: to > range.to ? to : range.to };
  }

  private cached(from: string, to: string) {
    const range = this.readRange(from, to);
    const hit = this.cache.get(`${range.from}|${range.to}`);
    return hit && Date.now() - hit.at < CALDAV_TTL ? hit.events.filter((e) => overlaps(e, from, to)) : null;
  }

  peek(from: string, to: string): CalEvent[] | null {
    const events = this.preview(from, to);
    return events || this.pending.size ? this.pending.display(events ?? [], from, to) : null;
  }

  private preview(from: string, to: string): CalEvent[] | null {
    if (!this.hasLiveSources) return null;
    const exact = this.cache.get(`${from}|${to}`);
    if (exact) return exact.events;
    const snapshot = this.loadSnapshot();
    const matches = snapshot.filter((e) => overlaps(e, from, to));
    for (const hit of this.cache.values()) {
      for (const e of hit.events) if (overlaps(e, from, to)) matches.push(e);
    }
    if (matches.length) return uniqueEvents(matches);
    // 快照覆盖「前 7 天到后 60 天」：这段里这几天没有事就是空的，直接给空（不让首屏等网络）
    const window = snapshotRange();
    return snapshot.length && from >= window.from && to <= window.to ? [] : null;
  }

  /** 首屏先用旧事件；同一范围的重画共用正在进行的刷新。 */
  async displayEvents(from: string, to: string, fresh: boolean) {
    if (!this.hasLiveSources) return { events: await this.sharedEvents(from, to) };
    await this.ready;
    const key = `${from}|${to}`;
    let request = this.updating.get(key);
    const cached = !fresh && this.cached(from, to);
    if (cached) return { events: this.pending.display(cached, from, to), updating: request };
    const preview = this.peek(from, to);
    if (!request) {
      const revision = this.revision;
      request = this.events(from, to, fresh, { rememberSubscriptions: fresh })
        .then((events) => revision === this.revision ? this.pending.display(events, from, to) : this.peek(from, to) ?? [])
        .finally(() => { if (this.updating.get(key) === request) this.updating.delete(key); });
      this.updating.set(key, request);
    }
    return preview ? { events: preview, updating: request } : { events: await request };
  }

  private rememberEvents(from: string, to: string, events: CalEvent[]) {
    const { from: min, to: max } = snapshotRange();
    // 这次读的范围由服务器整段替换，移走、删除的事件不会在下次启动后回来。
    const outside = this.loadSnapshot().filter((e) => !overlaps(e, from, to));
    this.saveSnapshot(uniqueEvents([...outside, ...events].filter((e) => overlaps(e, min, max))));
  }

  private async sharedEvents(from: string, to: string): Promise<CalEvent[]> {
    const shared = await this.loadShared();
    this.sharedUpdatedAt = shared?.updatedAt ?? null;
    if (!shared || from > shared.to || to < shared.from) return [];
    return shared.events.map((event): CalEvent => ({
      ...event, own: event.source === "caldav" && event.uid.startsWith("lifesystem-"), lock: "snapshot", raw: "", href: "", etag: "",
    })).filter((e) => overlaps(e, from > shared.from ? from : shared.from, to < shared.to ? to : shared.to));
  }

  /** 用户勾了「允许插件编辑」的日历名（插件自己的日历总是可以） */
  editable: () => string[] = () => [];
  /** 订阅日历的链接（钥匙串里）：读、写；发现的链接变了就写回去 */
  subLinks: () => SubLinks = () => ({ manual: [], found: [] });
  saveSubLinks: (s: SubLinks) => void = () => {};
  /** 订阅源解析结果的本机缓存（按链接哈希存，不含明文链接） */
  loadSubCache: (url: string) => Promise<SavedSub | null> = async () => null;
  saveSubCache: (url: string, value: SavedSub | null) => Promise<void> = async () => {};
  private subs = new Map<string, SubState>();
  private pullingSub = new Map<string, Promise<SubState>>();
  constructor(private store: Store, private http: Http, private creds: () => Creds | null, private base?: string) {}

  canEdit(calendar: string) {
    return isOwnCalendar(calendar) || this.editable().includes(calendar);
  }

  /** 账号里的日历（设置页列出来勾选、新建时选放进哪个） */
  async calendars(): Promise<Calendar[]> {
    return (await this.discover(this.dav())).calendars;
  }

  private discover(dav: CalDav, fresh = false) {
    const hit = this.discovery;
    if (hit && (hit.pending || (!fresh && Date.now() - hit.at < CALDAV_TTL))) return hit.result;
    const result = dav.discover().then(async (found) => {
      if (this.discovery?.result === result) {
        this.discovery.at = Date.now();
        this.learnOwn(found.calendars);
        await this.saveDiscovery({ at: this.discovery.at, result: found, ...(this.savedCtags ? { ctags: this.savedCtags } : {}) });
        if (this.discovery?.result === result) this.discovery.pending = false;
      }
      return found;
    }).catch((err) => {
      if (this.discovery?.result === result) this.discovery = undefined;
      throw err;
    });
    this.discovery = { at: Date.now(), result, pending: true };
    return result;
  }

  /** 每个实例只从本机恢复一次，以后以重新发现或写操作清理过的内存目录为准。 */
  private restoreDiscovery(fresh = false) {
    this.restored ??= this.discovery || fresh ? Promise.resolve() : this.loadDiscovery().then((saved) => {
      if (saved && !this.discovery) {
        this.discovery = { at: saved.at, result: Promise.resolve(saved.result) };
        this.learnOwn(saved.result.calendars);
        if (saved.ctags) this.savedCtags = saved.ctags;
      }
    });
    return this.restored;
  }

  /** 写操作后清空内存事件缓存及对应集合的 ctag，避免后续跳过 REPORT */
  private invalidateCalendars(names?: string[]) {
    this.cache.clear();
    if (!names) {
      this.calCache.clear();
      this.savedCtags = null;
      return;
    }
    const target = new Set(names);
    for (const [url, entry] of [...this.calCache]) {
      if (!entry.events.length || entry.events.some((e) => target.has(e.calendar))) this.calCache.delete(url);
    }
    this.savedCtags = null;
  }

  private cachedCalendarEvents(cals: Calendar[], from: string, to: string): Map<string, { ctag: string; events: CalEvent[] }> {
    const out = new Map<string, { ctag: string; events: CalEvent[] }>();
    const nameCounts = new Map<string, number>();
    for (const c of cals) nameCounts.set(c.name, (nameCounts.get(c.name) ?? 0) + 1);
    const saved = this.savedCtags;
    const canUseSnapshot = !!saved && saved.from <= from && saved.to >= to && this.hasSnapshot();
    let snap: CalEvent[] | null = null;
    // 能不能改按现在的设置重算（设置里新允许编辑的日历，缓存里的事件不该还锁着）；重复事件、邀请照旧锁
    const relock = (e: CalEvent): CalEvent =>
      e.lock === "recurring" || e.lock === "invite" ? e : { ...e, lock: this.canEdit(e.calendar) ? null : ("calendar" as const) };
    for (const c of cals) {
      const mem = this.calCache.get(c.url);
      if (mem && mem.ctag && mem.from <= from && mem.to >= to) {
        out.set(c.url, { ctag: mem.ctag, events: mem.events.filter((e) => overlaps(e, from, to)).map(relock) });
        continue;
      }
      const savedTag = canUseSnapshot ? saved!.byUrl[c.url] : undefined;
      if (savedTag && nameCounts.get(c.name) === 1) {
        snap ??= this.loadSnapshot();
        const events = snap
          .filter((e) => e.source === "caldav" && e.calendar === c.name && overlaps(e, from, to))
          .map(relock);
        out.set(c.url, { ctag: savedTag, events });
      }
    }
    return out;
  }

  private async persistCtags(found: Discovery, from: string, to: string, ctagsByUrl: Map<string, string>) {
    if (!ctagsByUrl.size) return;
    const span = snapshotRange();
    if (from > span.from || to < span.to) return;
    const next: SavedCtags = { from: span.from, to: span.to, byUrl: Object.fromEntries(ctagsByUrl) };
    const same = this.savedCtags
      && this.savedCtags.from === next.from
      && this.savedCtags.to === next.to
      && JSON.stringify(this.savedCtags.byUrl) === JSON.stringify(next.byUrl);
    this.savedCtags = next;
    if (!same && this.discovery && !this.discovery.pending) {
      await this.saveDiscovery({ at: this.discovery.at, result: found, ctags: next }).catch(() => {});
    }
  }

  private async readSourcesInRange(from: string, to: string, fresh: boolean, remember: boolean) {
    const links = this.subLinks();
    if (!this.connected) return { events: [], calendars: 0, subs: await this.subEvents(from, to, links) };
    const dav = this.dav();
    await this.restoreDiscovery(fresh);
    const hit = this.discovery;
    const cached = !fresh && hit && !hit.pending;
    const directory = cached ? hit.result : this.discover(dav, fresh);
    // 到期时继续读上一次的目录，下一次读取使用后台刷新的结果。
    if (cached && Date.now() - hit.at >= CALDAV_TTL) void this.discover(dav, true).catch(() => {});
    const read = async (found: Discovery, usedCache: boolean) => {
      const subscriptions = found.subscriptions.map((c) => ({ name: c.name, url: c.source!, color: c.color }));
      if (remember) this.rememberFound(subscriptions);
      const readCaldav = async (): Promise<CalEvent[]> => {
        if (!found.calendars.length) return [];
        const reusable = !fresh ? this.cachedCalendarEvents(found.calendars, from, to) : new Map();
        const liveCtags = new Map<string, string | null>();
        if (reusable.size > 0) {
          if (usedCache) {
            for (const [u, tag] of await dav.ctags(found.calendars)) liveCtags.set(u, tag);
          } else {
            for (const c of found.calendars) liveCtags.set(c.url, c.ctag ?? null);
          }
        } else {
          for (const c of found.calendars) if (c.ctag) liveCtags.set(c.url, c.ctag);
        }
        const unchanged: CalEvent[] = [];
        const toFetch: Calendar[] = [];
        for (const c of found.calendars) {
          const prev = reusable.get(c.url);
          const curTag = liveCtags.get(c.url);
          if (prev && curTag && curTag === prev.ctag) {
            unchanged.push(...prev.events);
            if (!this.calCache.has(c.url)) this.calCache.set(c.url, { ctag: curTag, from, to, events: prev.events });
          } else {
            toFetch.push(c);
          }
        }
        const fetched = toFetch.length ? await dav.events(toFetch, from, to) : [];
        const fetchedWithLock = fetched.map((e) => e.lock || this.canEdit(e.calendar) ? e : { ...e, lock: "calendar" as const });
        // 按集合更新内存 ctag 缓存与持久化 ctag 表
        const byNameCount = new Map<string, number>();
        for (const c of found.calendars) byNameCount.set(c.name, (byNameCount.get(c.name) ?? 0) + 1);
        for (const c of toFetch) {
          const curTag = liveCtags.get(c.url) ?? c.ctag ?? null;
          if (curTag && byNameCount.get(c.name) === 1) {
            this.calCache.set(c.url, {
              ctag: curTag,
              from,
              to,
              events: fetchedWithLock.filter((e) => e.calendar === c.name),
            });
          } else {
            this.calCache.delete(c.url);
          }
        }
        const persistMap = new Map<string, string>();
        for (const c of found.calendars) {
          const tag = liveCtags.get(c.url) ?? c.ctag;
          if (tag) persistMap.set(c.url, tag);
        }
        await this.persistCtags(found, from, to, persistMap);
        return [...unchanged, ...fetchedWithLock].sort((a, b) => a.start.localeCompare(b.start));
      };
      const [report, subs] = await Promise.allSettled([
        readCaldav(),
        this.subEvents(from, to, { ...links, found: subscriptions }),
      ]);
      if (report.status === "rejected") throw report.reason;
      if (subs.status === "rejected") throw subs.reason;
      return { events: report.value, calendars: found.calendars.length, subs: subs.value };
    };
    try {
      return await read(await directory, !!cached);
    } catch (err) {
      if (!cached || !(err instanceof CollectionUnavailable)) throw err;
      if (!this.discovery || this.discovery === hit) {
        this.discovery = undefined;
        this.savedCtags = null;
        this.calCache.clear();
        await this.saveDiscovery(null);
      }
      return read(await this.discover(dav), false);
    }
  }

  private async write<T = void>(e: CalEvent, fn: (dav: CalDav) => Promise<T>): Promise<T> {
    if (e.source === "subscription") throw new Error("订阅日历是只读的");
    if (e.lock) throw new Error("这个事件不能在插件里改，去苹果日历里改");
    if (!this.canEdit(e.calendar)) throw new Error(`没有允许插件编辑「${e.calendar}」`);
    try {
      return await fn(this.dav());
    } finally {
      this.invalidateCalendars([e.calendar]); // 成功或者 412，都要重新读
    }
  }

  /** 本机快照保留了 href 和 etag（剥离 raw）：优先单条 GET 拿原文并用存下的 etag 做 If-Match；旧快照无 href/etag 时退回整段拉取 */
  private async resolveLive(e: CalEvent, dav?: CalDav): Promise<CalEvent> {
    if (e.raw && e.href) return e;
    if (e.href && e.etag) {
      const fetched = await (dav ?? this.dav()).getEvent(e.href);
      if (fetched.etag && fetched.etag !== e.etag) throw new Conflict();
      if (fetched.lock) throw new Error("这个事件不能在插件里改，去苹果日历里改");
      if (!this.canEdit(e.calendar)) throw new Error(`没有允许插件编辑「${e.calendar}」`);
      return { ...e, raw: fetched.raw, etag: e.etag };
    }
    const from = e.start.slice(0, 10);
    const to = e.end.slice(0, 10);
    // 先等正在进行的后台刷新，优先复用它的结果，不重复打网络
    const pending = [...this.updating.values()];
    if (pending.length) await Promise.allSettled(pending);
    const events = await this.events(from, to, true);
    const same = events.filter((x) => x.uid === e.uid && x.calendar === e.calendar && x.source === e.source);
    const live = same.find((x) => x.start === e.start && x.end === e.end) ?? (same.length === 1 ? same[0] : undefined);
    if (!live || !live.raw || !live.href) throw new Conflict();
    if (live.title !== e.title || live.start !== e.start || live.end !== e.end || live.allDay !== e.allDay) throw new Conflict();
    if (live.lock) throw new Error("这个事件不能在插件里改，去苹果日历里改");
    if (!this.canEdit(live.calendar)) throw new Error(`没有允许插件编辑「${live.calendar}」`);
    return live;
  }

  /** 改时间 / 名字，或迁到另一个集合（原资源带 ETag）。 */
  async editEvent(e: CalEvent, ch: EventChange, calendar = e.calendar): Promise<{ href: string; etag: string }> {
    return this.write(e, async (dav) => {
      const target = await this.resolveLive(e, dav);
      const raw = editIcs(target.raw, target.uid, ch, new Date());
      if (calendar === target.calendar) return dav.putExisting(target.href, raw, target.etag);
      if (!target.etag) throw new Error("没有版本号（ETag），刷新以后再移动");
      const destination = await this.writableCalendar(dav, calendar);
      const copy = await dav.createIn(destination, target.uid, raw);
      try {
        await dav.deleteExisting(target.href, target.etag);
      } catch (err) {
        // 412 明确说明删除没有成功。请求结果不明时保留新副本，避免两边都丢失。
        if (err instanceof Conflict && copy.etag) {
          try {
            await dav.deleteExisting(copy.href, copy.etag);
          } catch {
            throw new Error(`旧事件已更改，新副本仍在「${calendar}」。请刷新并核对两边。`);
          }
          throw err;
        }
        throw new Error(`已写入「${calendar}」，旧事件未确认删除。请刷新并核对两边。`);
      }
      this.invalidateCalendars([calendar]);
      return { href: copy.href, etag: copy.etag ?? "" };
    });
  }

  /** 删掉（带 ETag；界面上先确认） */
  async deleteEvent(e: CalEvent) {
    const cancel = this.pending.cancelNew(e);
    if (cancel) return cancel;
    await this.pending.beforeRemote(e);
    let deleted = e;
    await this.write(e, async (dav) => {
      deleted = await this.resolveLive(e, dav);
      await dav.deleteExisting(deleted.href, deleted.etag);
    });
    return () => this.write(deleted, async (dav) => { await dav.createAt(deleted.href, deleted.raw); });
  }

  private async writableCalendar(dav: CalDav, calendar: string) {
    if (!this.canEdit(calendar)) throw new Error(`没有允许插件编辑「${calendar}」`);
    const cal = (await this.discover(dav)).calendars.find((c) => c.name === calendar);
    if (!cal && isOwnCalendar(calendar)) {
      const own = await dav.ownCalendar();
      this.discovery = undefined;
      return own;
    }
    if (!cal) throw new Error(`找不到日历「${calendar}」`);
    return cal;
  }

  /** 在允许编辑的日历里新建 */
  async createEvent(calendar: string, ev: NewEvent, uid = eventUid()) {
    const dav = this.dav();
    const ics = newEventIcs({ ...ev, uid }, new Date());
    const cal = await this.writableCalendar(dav, calendar);
    const created = await dav.createIn(cal, uid, ics);
    this.invalidateCalendars([calendar]);
    return created;
  }

  /** 每个订阅源现在的状态（只读内存里的结果，不请求） */
  subStatus(): SubStatus[] {
    return [...this.subs.values()].map(({ name, lastOk, error, skipped }) => ({ name, lastOk, error, skipped }));
  }

  /** 自动发现到的订阅链接变了就更新存下的那份（没变不写） */
  private rememberFound(next: SubLinks["found"]) {
    const cur = this.subLinks();
    if (JSON.stringify(cur.found) !== JSON.stringify(next)) this.saveSubLinks({ ...cur, found: next });
  }

  /** 把单个订阅源的解析结果写进本机缓存；超过 1MB 不存（并清掉旧缓存） */
  private async persistSub(url: string, st: SubState) {
    if (st.lastOk === null) return;
    const saved: SavedSub = {
      events: st.events,
      name: st.name,
      lastOk: st.lastOk,
      ...(st.etag ? { etag: st.etag } : {}),
      ...(st.lastModified ? { lastModified: st.lastModified } : {}),
    };
    const fits = new TextEncoder().encode(JSON.stringify(saved)).length <= MAX_SUB_CACHE_BYTES;
    try {
      await this.saveSubCache(url, fits ? saved : null);
    } catch {
      // 本机缓存写入失败不影响当次读取
    }
  }

  /** 拉一个订阅源的 .ics（至少缓存 15 分钟；重启先读本机缓存，过期带条件请求 304 沿用；失败保留旧数据）。链接不进任何错误信息 */
  private pullSub(url: string, label: string, color: string): Promise<SubState> {
    const running = this.pullingSub.get(url);
    if (running) return running;
    const p = this.pullSubNow(url, label, color).finally(() => {
      if (this.pullingSub.get(url) === p) this.pullingSub.delete(url);
    });
    this.pullingSub.set(url, p);
    return p;
  }

  private async pullSubNow(url: string, label: string, color: string): Promise<SubState> {
    const now = Date.now();
    let old = this.subs.get(url);
    if (!old) {
      const saved = await this.loadSubCache(url).catch(() => null);
      if (saved) {
        old = {
          name: label === SUB_LABEL ? saved.name : label,
          lastOk: saved.lastOk,
          error: null,
          skipped: [],
          events: saved.events,
          color,
          tryAt: saved.lastOk,
          etag: saved.etag,
          lastModified: saved.lastModified,
        };
        this.subs.set(url, old);
      }
    }
    if (old && now - old.tryAt < (old.error ? SUB_RETRY : SUB_TTL)) {
      old.color = color;
      if (label !== SUB_LABEL) old.name = label;
      return old;
    }
    const st: SubState = old ?? { name: label, lastOk: null, error: null, skipped: [], events: [], color, tryAt: now };
    st.color = color;
    st.tryAt = now;
    try {
      const headers: Record<string, string> = { Accept: "text/calendar" };
      if (st.etag) headers["If-None-Match"] = st.etag;
      if (st.lastModified) headers["If-Modified-Since"] = st.lastModified;
      let status = 0;
      let text = "";
      let resHeaders: Record<string, string> | undefined;
      try {
        const r = await this.http({ url, method: "GET", headers });
        status = r.status;
        text = r.text;
        resHeaders = r.headers;
      } catch {
        throw new Error("连不上");
      }
      if (status === 304 && st.lastOk !== null) {
        st.lastOk = Date.now();
        st.error = null;
        const nextEtag = headerOf(resHeaders, "etag");
        const nextModified = headerOf(resHeaders, "last-modified");
        if (nextEtag) st.etag = nextEtag;
        if (nextModified) st.lastModified = nextModified;
        await this.persistSub(url, st);
      } else {
        if (status === 304) throw new Error("服务器返回 304");
        if (status >= 400) throw new Error(`服务器返回 ${status}`);
        if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error("返回的不是日历文件");
        st.events = parseIcs(text);
        st.name = label === SUB_LABEL ? /^X-WR-CALNAME(?:;[^:]*)?:(.+)$/im.exec(text)?.[1]?.trim() || label : label;
        st.lastOk = Date.now();
        st.error = null;
        st.etag = headerOf(resHeaders, "etag");
        st.lastModified = headerOf(resHeaders, "last-modified");
        await this.persistSub(url, st);
      }
    } catch (e) {
      st.error = `订阅日历「${st.name}」没读到：${(e as Error).message}`;
    }
    this.subs.set(url, st);
    return st;
  }

  /** 所有订阅源在 from ～ to 的事件（只读） */
  private async subEvents(from: string, to: string, links: SubLinks) {
    const list = new Map<string, { label: string; color: string }>();
    for (const f of links.found) {
      const u = webcalToHttps(f.url);
      if (u) list.set(u, { label: f.name, color: f.color });
    }
    for (const m of links.manual) {
      const u = webcalToHttps(m);
      if (u && !list.has(u)) list.set(u, { label: SUB_LABEL, color: "" });
    }
    for (const u of [...this.subs.keys()]) {
      if (!list.has(u)) {
        this.subs.delete(u);
        void this.saveSubCache(u, null).catch(() => {});
      }
    }
    // 关掉的不拉也不显示；本机缓存留着，再打开马上有
    for (const u of links.off ?? []) {
      list.delete(webcalToHttps(u) ?? u);
      this.subs.delete(webcalToHttps(u) ?? u);
    }
    const out: CalEvent[] = [];
    let failed = false;
    const states = await readSources([...list], ([url, { label, color }]) => this.pullSub(url, label, color));
    for (const st of states) {
      failed ||= !!st.error;
      const skipped = new Set<string>();
      for (const o of expandEvents(st.events, from, to, (e) => skipped.add(e.summary || e.uid)))
        out.push({ ...o, calendar: st.name, color: st.color, own: false, source: "subscription", href: "", etag: "", raw: "", lock: "subscription" });
      st.skipped = [...skipped];
    }
    return { events: out, count: list.size, failed };
  }

  get connected() {
    return !!this.creds();
  }
  get hasLiveSources() {
    return this.connected || this.subLinks().manual.length > 0;
  }
  private dav() {
    const c = this.creds();
    if (!c) throw new Error("还没连接苹果日历：在插件设置里填 Apple ID 和 App 专用密码（只存在这台设备）");
    return new CalDav(this.http, c.user, c.pass, c.base || this.base);
  }

  /** from ～ to 的苹果日历事件（5 分钟内重复看不再请求；fresh = 强制刷新；并发请求同范围去重） */
  async events(from: string, to: string, fresh = false, { rememberSubscriptions = true } = {}): Promise<CalEvent[]> {
    if (!this.hasLiveSources) return this.sharedEvents(from, to);
    const hit = this.cached(from, to);
    if (!fresh && hit) return hit;
    const range = this.readRange(from, to);
    const key = `${range.from}|${range.to}`;
    const inflightKey = `${key}|${fresh ? 1 : 0}`;
    let running = this.inflightEvents.get(inflightKey);
    if (!running) {
      const revision = this.revision;
      running = (async () => {
        try {
          const { events: calEvents, calendars, subs } = await this.readSourcesInRange(range.from, range.to, fresh, rememberSubscriptions);
          this.lastSources = calendars + subs.count;
          const events = [...calEvents, ...subs.events].sort((a, b) => a.start.localeCompare(b.start));
          if (revision !== this.revision) return this.preview(range.from, range.to) ?? [];
          this.cache.set(key, { at: Date.now(), events });
          if (this.lastSources && !subs.failed) {
            try { this.rememberEvents(range.from, range.to, events); }
            catch (err) { console.warn("[咕咕] 日历快照保存失败", err); }
            if (this.saveShared) {
              const span = snapshotRange();
              // 读的过程中跨过了逻辑日时，下次再写完整范围。
              if (range.from <= span.from && range.to >= span.to) {
                const shared = toShared(events.filter((e) => overlaps(e, span.from, span.to)), span.from, span.to, Date.now());
                try { await this.saveShared(shared); }
                catch (err) { console.warn("[咕咕] 共享日历快照保存失败", err); }
              }
            }
          }
          this.lastSync = Date.now();
          this.lastError = null;
          performance.mark("ls:calendar-read");
          return events;
        } catch (e) {
          this.lastError = (e as Error).message;
          throw e;
        }
      })().finally(() => {
        if (this.inflightEvents.get(inflightKey) === running) this.inflightEvents.delete(inflightKey);
      });
      this.inflightEvents.set(inflightKey, running);
    }
    const all = await running;
    return all.filter((e) => overlaps(e, from, to));
  }

  /** 本周和下周的事件导出成 整理/21 日程/YYYY-Www.md（只换日历那一节；没变就不写） */
  async exportWeeks(today: string, events: CalEvent[]) {
    for (const day of [today, addDays(today, 7)]) {
      const week = isoWeek(day);
      const path = weekPath(week);
      if (!(await ensureLocal(this.store, path))) continue;
      await this.store.update(path, (cur) => renderCalendarSection(cur, week, events));
    }
  }

  /** 写一个粘贴识别的事件（只进插件自己的日历）。 */
  async putEvent(uid: string, e: Pasted & { notes: string }) {
    const dav = this.dav();
    const now = new Date();
    if (e.allDay || e.endDate !== e.date) {
      const ics = newEventIcs({ ...e, uid }, now);
      await dav.createIn(await dav.ownCalendar(), uid, ics);
    } else {
      await dav.putBlock(OWN_CALENDAR, uid, e, now);
    }
    this.discovery = undefined; // putBlock 可以新建自己的日历
    this.invalidateCalendars([this.ownName]);
  }

  /** 时间块写进插件自己的日历（设置里打开时才调用）：day 为 null 就删掉。UID 由这件事的身份算出来，同一件事永远是同一个事件 */
  async syncBlock(key: string, title: string, day: string | null, start?: string, end?: string) {
    if (!this.connected) return;
    const uid = blockUid(key);
    const dav = this.dav();
    if (day && start && end) {
      await dav.putBlock(OWN_CALENDAR, uid, { date: day, start, end, title }, new Date());
      this.discovery = undefined;
    } else await dav.deleteBlock(OWN_CALENDAR, uid);
    this.invalidateCalendars([this.ownName]);
  }

  /** 把库里 [from, to] 的时间块幂等对账到插件自己的日历：缺的或变了的 putBlock，日历里有但库里已没有的 lifesystem-block-* 删掉。 */
  async reconcileBlocks(from: string, to: string, blocks: SyncBlock[]) {
    if (!this.connected) return;
    const desired = new Map<string, SyncBlock>();
    for (const b of blocks) {
      if (b.date >= from && b.date <= to && b.start && b.end) desired.set(blockUid(b.key), b);
    }
    const dav = this.dav();
    // 先用缓存的目录；缓存里没有自己的日历或集合已失效（别的设备建了、删了）才重新发现。
    await this.restoreDiscovery();
    const before = this.discovery;
    let own = pickOwn((await this.discover(dav)).calendars);
    const fromCache = !!before && this.discovery === before; // 刚发现过的不用再发现一遍
    let existing: CalEvent[] | null = null;
    if (own) existing = await dav.events([own], from, to).catch((err) => { if (fromCache && err instanceof CollectionUnavailable) return null; throw err; });
    else if (!desired.size || !fromCache) existing = [];
    if (!existing) {
      own = pickOwn((await this.discover(dav, true)).calendars);
      existing = own ? await dav.events([own], from, to) : [];
    }
    if (!own && !desired.size) return;
    const byUid = new Map<string, CalEvent>();
    for (const e of existing) {
      // 只认插件写的时间块（描述是固定那句）；以前贴进来的短信也用过这个前缀，描述是短信原文，不能删
      if (e.uid.startsWith(BLOCK_PREFIX) && BLOCK_NOTE_LINE.test(e.raw)) byUid.set(e.uid, e);
    }
    let changed = false;
    const created = !own;
    for (const [uid, b] of desired) {
      if (this.pending.hasBlock(uid)) continue;
      const cur = byUid.get(uid);
      if (cur && !cur.allDay && cur.title === b.title && cur.start === `${b.date}T${b.start}` && cur.end === `${b.date}T${b.end}`) continue;
      own ??= await dav.ownCalendar(); // 没有就建一次，之后各条直接写
      await dav.putBlock(OWN_CALENDAR, uid, b, new Date(), own);
      changed = true;
    }
    for (const uid of byUid.keys()) {
      if (desired.has(uid) || this.pending.hasBlock(uid)) continue;
      await dav.deleteBlock(OWN_CALENDAR, uid, own);
      changed = true;
    }
    if (changed) {
      if (created) this.discovery = undefined;
      this.invalidateCalendars([this.ownName]);
    }
  }
}

/** 贴进来的短信 → 写进插件自己的日历：同一天同一时间同一个标题只写一次 */
export async function addPasted(s: CalendarService, input: Pasted & { notes: string }) {
  const e = dayRule(input);
  const when = e.allDay ? `${e.date}–${e.endDate}` : `${e.date} ${e.start}`;
  await s.putEvent(blockUid(`paste:${when} ${e.title}`).replace(BLOCK_PREFIX, "lifesystem-paste-"), e);
}

/** 一件事 → 固定的 UID（lifesystem-<hash>） */
export function blockUid(key: string): string {
  let h = 2166136261;
  for (const ch of key) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${BLOCK_PREFIX}${h.toString(36)}`;
}
