// 苹果日历账号和日历服务：每个库一个 CalendarService，账号存在本机钥匙串。连接表单和设置页共用 connectAppleCalendar。
import { Notice, Platform, requestUrl } from "obsidian";
import type { CardContext } from "../../cards";
import { nodeRequire } from "../../desktopCommand";
import type { PluginHost } from "../../host";
import { icloudPlaceholder, perStore, type Store } from "../../store";
import { LS_DIR } from "../../upgrade/version";
import { CalendarService, MAX_SUB_CACHE_BYTES, type SavedDiscovery, type SavedSub } from "./service";
import { keychain, readCreds, readSubs, writeCreds, writeSubs } from "../../credentials";
import { CalDav, webcalToHttps, type CalEvent, type Calendar, type Http } from "./caldav";
import { parseShared, SHARED_CALENDAR_PATH, type SharedCalendar } from "./shared";
import { cleanupPair, createPair, pairStillValid, redeemPairWaiting, type PairFiles } from "./pair";

const http: Http = async (r) => {
  const res = await requestUrl({ url: r.url, method: r.method, headers: r.headers, body: r.body, throw: false });
  return { status: res.status, text: res.text, headers: res.headers };
};
type CalendarCtx = { app: CardContext["app"]; store: Store; plugin?: PluginHost; http?: Http };
const SNAPSHOT = "lifesystem-cal-snapshot";
const DISCOVERY = "lifesystem-cal-discovery";
const SUB_CACHE = "lifesystem-cal-subs";
let generation = 0;

async function sha256(text: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

function accountId(user: string, base: string) {
  return sha256(JSON.stringify([user, base]));
}

function validSubCache(saved: unknown): saved is SavedSub {
  const data = saved as Partial<SavedSub> | null;
  return !!data
    && typeof data.name === "string"
    && Number.isFinite(data.lastOk)
    && Array.isArray(data.events)
    && (data.etag === undefined || typeof data.etag === "string")
    && (data.lastModified === undefined || typeof data.lastModified === "string");
}

/** 订阅源解析结果的本机缓存：按订阅链接的 SHA-256 作键，不存链接明文；单源超过 1MB 不存 */
function localSubCache(app: CalendarCtx["app"], created: number) {
  return {
    async loadSubCache(url: string): Promise<SavedSub | null> {
      try {
        const key = await sha256(url);
        if (created !== generation) return null;
        const raw = app.loadLocalStorage(SUB_CACHE);
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
        const entry = (raw as Record<string, unknown>)[key];
        return validSubCache(entry) ? entry : null;
      } catch { return null; }
    },
    async saveSubCache(url: string, value: SavedSub | null) {
      try {
        const key = await sha256(url);
        if (created !== generation) return;
        const raw = app.loadLocalStorage(SUB_CACHE);
        const map: Record<string, SavedSub> = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, SavedSub>) } : {};
        if (value === null) {
          if (!(key in map)) return;
          delete map[key];
        } else {
          if (!validSubCache(value)) return;
          if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_SUB_CACHE_BYTES) delete map[key];
          else map[key] = value;
        }
        app.saveLocalStorage(SUB_CACHE, Object.keys(map).length ? map : null);
      } catch { console.warn("[咕咕] 订阅日历缓存保存失败"); }
    },
  };
}

function validCalUrl(rawUrl: string, base: string): boolean {
  try {
    const url = new URL(rawUrl);
    return !url.username && !url.password && !url.search && !url.hash && (base ? url.origin === new URL(base).origin
      : url.protocol === "https:" && !url.port && /^(?:p[0-9]+-)?caldav\.icloud\.com(?:\.cn)?$/.test(url.hostname));
  } catch {
    return false;
  }
}

function validDirectory(saved: unknown, base: string): saved is SavedDiscovery {
  const data = saved as Partial<SavedDiscovery> | null;
  const calendar = (c: Calendar) => {
    if (!c || typeof c.name !== "string" || typeof c.color !== "string" || typeof c.url !== "string") return false;
    if (c.ctag !== undefined && typeof c.ctag !== "string") return false;
    // REPORT / PROPFIND 会带上密码，本机目录里的地址也要属于这个服务器。
    return validCalUrl(c.url, base);
  };
  const validCtags = (ct: SavedDiscovery["ctags"]) =>
    ct === undefined || (
      !!ct && typeof ct.from === "string" && typeof ct.to === "string" && !!ct.byUrl && typeof ct.byUrl === "object"
      && !Array.isArray(ct.byUrl)
      && Object.entries(ct.byUrl).every(([u, v]) => validCalUrl(u, base) && typeof v === "string")
    );
  return !!data && Number.isFinite(data.at) && !!data.result && Array.isArray(data.result.calendars)
    && data.result.calendars.every(calendar) && Array.isArray(data.result.subscriptions)
    && data.result.subscriptions.every((c) => calendar(c) && typeof c.source === "string" && !!webcalToHttps(c.source))
    && validCtags(data.ctags);
}

function localDirectory(app: CalendarCtx["app"], user: string, base = "") {
  const created = generation;
  let id: Promise<string> | undefined;
  const owner = () => id ??= accountId(user, base);
  return {
    async loadDiscovery(): Promise<SavedDiscovery | null> {
      try {
        const account = await owner();
        const saved = app.loadLocalStorage(DISCOVERY);
        return created === generation && saved?.account === account && validDirectory(saved, base) ? saved : null;
      } catch { return null; }
    },
    async saveDiscovery(value: SavedDiscovery | null) {
      try {
        const account = await owner();
        if (created === generation) app.saveLocalStorage(DISCOVERY, validDirectory(value, base) ? { account, ...value } : null);
      } catch { console.warn("[咕咕] 日历目录缓存保存失败"); }
    },
  };
}

interface SharedCache {
  stat?: { mtime: number; size: number; value: SharedCalendar | null };
  inflight?: Promise<SharedCalendar | null>;
  batchDepth: number;
  hasBatchValue: boolean;
  batchValue: SharedCalendar | null;
  version: number;
}
const sharedCaches = new WeakMap<object, SharedCache>();

function sharedCacheOf(adapter: object): SharedCache {
  let c = sharedCaches.get(adapter);
  if (!c) {
    c = { batchDepth: 0, hasBatchValue: false, batchValue: null, version: 0 };
    sharedCaches.set(adapter, c);
  }
  return c;
}

/** 开启一轮共享日历快照读取批次（如一次主页渲染）：批内复用首次结果，结束立即清除 */
export function beginSharedCalendarBatch(app: CalendarCtx["app"]): () => void {
  const adapter = app.vault?.adapter;
  if (!adapter) return () => {};
  const cache = sharedCacheOf(adapter);
  cache.batchDepth++;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    if (--cache.batchDepth <= 0) {
      cache.batchDepth = 0;
      cache.hasBatchValue = false;
      cache.batchValue = null;
    }
  };
}

/** 共享日历快照被本机写入或收到外部 raw 改动事件时失效内存缓存 */
export function invalidateSharedCalendar(app: CalendarCtx["app"]) {
  const adapter = app.vault?.adapter;
  if (!adapter) return;
  const cache = sharedCaches.get(adapter);
  if (!cache) return;
  cache.version++;
  cache.stat = undefined;
  cache.inflight = undefined;
  cache.hasBatchValue = false;
  cache.batchValue = null;
}

async function readSharedNow(adapter: NonNullable<CalendarCtx["app"]["vault"]["adapter"]>, cache: SharedCache, ver: number): Promise<SharedCalendar | null> {
  try {
    if (typeof adapter.stat === "function") {
      const st = await adapter.stat(SHARED_CALENDAR_PATH);
      if (!st || st.type !== "file") {
        if (cache.version === ver) cache.stat = { mtime: -1, size: -1, value: null };
        return null;
      }
      if (cache.stat && cache.stat.mtime === st.mtime && cache.stat.size === st.size) return cache.stat.value;
      const value = parseShared(await adapter.read(SHARED_CALENDAR_PATH));
      if (cache.version === ver) cache.stat = { mtime: st.mtime, size: st.size, value };
      return value;
    }
    return (await adapter.exists(SHARED_CALENDAR_PATH)) ? parseShared(await adapter.read(SHARED_CALENDAR_PATH)) : null;
  } catch {
    return null; // iCloud 还没下载好，下一次重画再读。
  }
}

export function readSharedCalendar(app: CalendarCtx["app"]): Promise<SharedCalendar | null> {
  const adapter = app.vault?.adapter;
  if (!adapter) return Promise.resolve(null);
  const cache = sharedCacheOf(adapter);
  if (cache.batchDepth > 0 && cache.hasBatchValue) return Promise.resolve(cache.batchValue);
  if (cache.inflight) return cache.inflight;
  const ver = cache.version;
  const p = readSharedNow(adapter, cache, ver)
    .then((value) => {
      if (cache.batchDepth > 0 && cache.version === ver) {
        cache.hasBatchValue = true;
        cache.batchValue = value;
      }
      return value;
    })
    .finally(() => {
      if (cache.inflight === p) cache.inflight = undefined;
    });
  cache.inflight = p;
  return p;
}

type SnapshotEvent = Omit<CalEvent, "raw">;

function stripSnapshot(e: CalEvent): SnapshotEvent {
  const { raw: _raw, ...rest } = e;
  return rest;
}

function restoreSnapshot(e: Partial<CalEvent>, base: string): CalEvent {
  const safeHref = typeof e.href === "string" && e.href && validCalUrl(e.href, base) ? e.href : "";
  const safeEtag = safeHref && typeof e.etag === "string" ? e.etag : "";
  return { ...(e as CalEvent), raw: "", href: safeHref, etag: safeEtag };
}

/** 点目录不进 Vault 的文件索引。桌面文件系统上只写库内的普通目录和文件。 */
function plainSnapshotPath(adapter: NonNullable<CalendarCtx["app"]["vault"]["adapter"]>) {
  if (!("getBasePath" in adapter) || typeof adapter.getBasePath !== "function") return true;
  const base: string = adapter.getBasePath();
  const fs = nodeRequire<typeof import("fs")>("fs");
  const dir = fs.lstatSync(`${base}/${LS_DIR}`, { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) return false;
  const file = fs.lstatSync(`${base}/${SHARED_CALENDAR_PATH}`, { throwIfNoEntry: false });
  return !file || file.isFile();
}

const pendingStops = new Set<() => void>();
const services = perStore((store, ctx: CalendarCtx) => {
  const created = generation;
  const box = keychain(ctx.app.secretStorage);
  const credentials = readCreds(box);
  const s = new CalendarService(store, ctx.http ?? http, () => {
    if (created !== generation) return null;
    const current = readCreds(box);
    return current?.user === credentials?.user && current?.base === credentials?.base ? current : null;
  });
  const plugin = ctx.plugin;
  const seen = (ctx.app.loadLocalStorage(DISCOVERY) as SavedDiscovery | null)?.result?.calendars;
  if (Array.isArray(seen)) s.learnOwn(seen);
  s.editable = () => plugin?.settings?.editableCals ?? [];
  s.subLinks = () => readSubs(box);
  s.saveSubLinks = (l) => { if (created === generation) writeSubs(box, l); };
  if (credentials) {
    Object.assign(s, localDirectory(ctx.app, credentials.user, credentials.base));
    s.blocksEnabled = () => !!plugin?.settings.writeAppleCal && !plugin.lock;
    const stop = () => s.pending.stop();
    if (!ctx.http) {
      pendingStops.add(stop);
      plugin?.register?.(() => { stop(); pendingStops.delete(stop); });
    }
    s.ready = accountId(credentials.user, credentials.base ?? "").then((account) => {
      if (created !== generation) return;
      const key = "lifesystem-cal-pending-" + account;
      s.pending.save = (rows) => {
        if (created !== generation) throw new Error("日历账号已更改");
        ctx.app.saveLocalStorage(key, rows.length ? rows : null);
      };
      s.pending.failed = (message, conflict) => {
        if (created !== generation) return;
        new Notice("日历同步失败：" + message + (conflict ? "" : "。改动保留在本机，点日历刷新重试。"), 9000);
        if (conflict) plugin?.refreshHomes();
      };
      if (!plugin?.lock) s.pending.restore(ctx.app.loadLocalStorage(key));
    }).catch((err) => {
      // 无法读出旧队列时保留它，不能让新改动覆盖尚未送出的日程。
      console.warn("[咕咕] 读取待同步日程失败", err);
      s.pending.save = () => { throw new Error("无法读取本机待同步日程，请重新打开插件"); };
    });
  }
  Object.assign(s, localSubCache(ctx.app, created));
  s.loadShared = () => readSharedCalendar(ctx.app);
  const adapter = ctx.app.vault?.adapter;
  if (adapter && Platform?.isDesktopApp) {
    let pending = Promise.resolve();
    s.saveShared = (snapshot) => {
      const writable = () => created === generation && !plugin?.lock && plainSnapshotPath(adapter);
      const save = pending.then(async () => {
        if (!writable() || await adapter.exists(`${LS_DIR}/${icloudPlaceholder("calendar.json")}`)) return;
        const text = JSON.stringify(snapshot);
        const { updatedAt, ...next } = snapshot;
        if (await adapter.exists(SHARED_CALENDAR_PATH)) {
          await adapter.process(SHARED_CALENDAR_PATH, (cur) => {
            if (!writable()) return cur;
            const old = parseShared(cur);
            if (!old) return text;
            const { updatedAt: last, ...previous } = old;
            return last > updatedAt || JSON.stringify(previous) === JSON.stringify(next) ? cur : text;
          });
        } else {
          if (!(await adapter.exists(LS_DIR))) await adapter.mkdir(LS_DIR);
          if (writable()) await adapter.write(SHARED_CALENDAR_PATH, text);
        }
        invalidateSharedCalendar(ctx.app);
      });
      pending = save.catch(() => {});
      return save;
    };
  }
  s.hasSnapshot = () => Array.isArray(ctx.app.loadLocalStorage(SNAPSHOT));
  s.loadSnapshot = () => {
    const saved = ctx.app.loadLocalStorage(SNAPSHOT);
    const base = credentials?.base ?? "";
    return Array.isArray(saved) ? saved.map((e) => restoreSnapshot(e as Partial<CalEvent>, base)) : [];
  };
  s.saveSnapshot = (events) => {
    if (created === generation) ctx.app.saveLocalStorage(SNAPSHOT, events.map(stripSnapshot));
  };
  return s;
});
const svc = (ctx: CalendarCtx) => services(ctx.store, ctx);
/** 账号、可编辑的日历、订阅链接变了：丢掉所有库的日历服务（连同缓存），下次用时重建 */
export function resetCalendar(app: CalendarCtx["app"]) {
  generation++;
  for (const stop of pendingStops) stop();
  pendingStops.clear();
  services.reset();
  invalidateSharedCalendar(app);
  app.saveLocalStorage(SNAPSHOT, null);
  app.saveLocalStorage(DISCOVERY, null);
  app.saveLocalStorage(SUB_CACHE, null);
}
export const calendarOf = svc;

/** 连接码的密文文件在 .lifesystem/（点目录，不进 Obsidian 索引），读写走 adapter */
function pairFiles(app: CardContext["app"]): PairFiles {
  const a = app.vault.adapter;
  return {
    exists: (p) => a.exists(p),
    read: (p) => a.read(p),
    write: async (p, data) => { if (!(await a.exists(LS_DIR))) await a.mkdir(LS_DIR); await a.write(p, data); },
    remove: (p) => a.remove(p),
  };
}

/** 发到其他设备：把这台设备的账号和订阅链接加密放进库（10 分钟有效），返回连接码（密钥只在码里，由用户复制到剪贴板） */
/** 这台设备上一次发出的连接码（只在内存里，密钥不落盘）和发码时的账号 */
let lastPair: { code: string; user: string; pass: string } | null = null;

/** 复制连接码：上一次发的还能用、账号没换就沿用同一个（每点一次都重发会让先复制的那份变成「旧的连接码」） */
export async function sendCalendarPair(app: CardContext["app"]): Promise<string> {
  const box = keychain(app.secretStorage);
  const creds = readCreds(box);
  if (!creds) throw new Error("这台设备还没连接苹果日历");
  const files = pairFiles(app);
  const now = Date.now();
  if (lastPair && lastPair.user === creds.user && lastPair.pass === creds.pass && await pairStillValid(files, lastPair.code, now)) return lastPair.code;
  const code = await createPair(files, { creds, subs: readSubs(box) }, now);
  lastPair = { code, user: creds.user, pass: creds.pass };
  return code;
}

/** 粘贴连接码：解开账号和订阅链接，试连一次，成功才存进这台设备的钥匙串；返回日历名 */
export async function receiveCalendarPair(app: CardContext["app"], code: string, onWait?: () => void): Promise<string[]> {
  const clock = { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms)) };
  const { creds, subs } = await redeemPairWaiting(pairFiles(app), code, clock, onWait);
  const names = await connectAppleCalendar(app, creds.user, creds.pass, creds.base);
  writeSubs(keychain(app.secretStorage), subs);
  resetCalendar(app);
  return names;
}

/** 过期的连接码密文删掉（插件加载时和每分钟） */
export const cleanCalendarPair = (app: CardContext["app"]) => cleanupPair(pairFiles(app), Date.now());

/** 生成 App 专用密码的页面（Apple 账户 →「登录与安全」→「App 专用密码」） */
export const APPLE_PASSWORD_URL = "https://account.apple.com/account/manage/section/security";

/** 连接苹果日历：先测试能读到日历列表，成功才存进钥匙串并重建日历服务；返回日历名。设置页和「开始」弹窗共用 */
export async function connectAppleCalendar(app: CardContext["app"], user: string, pass: string, base?: string): Promise<string[]> {
  if (!user || !pass) throw new Error("Apple ID 和 App 专用密码都要填");
  const { calendars: cals, subscriptions } = await new CalDav(http, user, pass, base).discover();
  // 读不出一个日历多半是没认出服务器的返回：报错，不能显示「已连上」却什么都看不到
  if (!cals.length && !subscriptions.length) throw new Error("已连上，但没找到日历");
  writeCreds(keychain(app.secretStorage), base ? { user, pass, base } : { user, pass });
  resetCalendar(app);
  await localDirectory(app, user, base).saveDiscovery({ at: Date.now(), result: { calendars: cals, subscriptions } });
  return cals.map((c) => c.name);
}
