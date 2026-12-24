// CalDAV 客户端（iCloud）：找日历、读一段时间的事件。
// 时间块只写插件自己的那个日历：叫「咕咕」；改名前建的「人生系统」还在就接着用它，都没有才建。
// 用户在设置里勾了「允许插件编辑」的日历，里面不重复、不是邀请的事件可以改、删、新建：每次写都带 ETag（If-Match），
// 别处改过（412）就不覆盖，抛 Conflict，让界面刷新后再改。
// 网络请求由调用方传进来：Obsidian 里用 requestUrl（手机上也能用），测试里用 fetch 连假服务器。
import { blockIcs, expandEvents, parseIcs } from "./ics";
import { lockOf, type Lock } from "./evedit";

/** 插件自己的日历：新建时叫这个名字 */
export const OWN_CALENDAR = "咕咕";
/** 改名以前建的那个。账号里有它就一直用它，不另建，已写进去的时间块才对得上 */
const OLD_OWN_CALENDAR = "人生系统";
export const isOwnCalendar = (name: string) => name === OWN_CALENDAR || name === OLD_OWN_CALENDAR;
/** 这个账号用哪一个：旧名字的优先 */
export const pickOwn = <T extends { name: string }>(cals: T[]) => cals.find((c) => c.name === OLD_OWN_CALENDAR) ?? cals.find((c) => c.name === OWN_CALENDAR);
/** 同一个日历：还没读到日历目录时先记成「咕咕」的，和「人生系统」算同一个 */
export const sameCalendar = (a: string, b: string) => a === b || (isOwnCalendar(a) && isOwnCalendar(b));

export type Http = (r: { url: string; method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text: string; headers?: Record<string, string> }>;

/** 最多四个源同时读，结果按输入顺序返回。 */
export async function readSources<T, R>(sources: T[], read: (source: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  async function worker() {
    while (next < sources.length) {
      const i = next++;
      try {
        results[i] = await read(sources[i]);
      } catch (err) {
        next = sources.length;
        throw err;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, sources.length) }, worker));
  return results;
}

export class CollectionUnavailable extends Error {}

export interface Calendar {
  url: string;
  name: string;
  color: string;
  /** 订阅日历（CS:subscribed）：.ics 的链接（已把 webcal: 换成 https:）；普通日历没有 */
  source?: string;
  /** 集合变更标记（cs:getctag）：用于判断是否跳过 REPORT */
  ctag?: string;
}
export interface CalEvent {
  uid: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendar: string;
  color: string;
  /** 以前的版本写进「系统」日历的事件（UID 以 lifesystem- 开头） */
  own: boolean;
  /** 这个事件在服务器上的地址、版本号（ETag）、原文（改的时候只动几行） */
  href: string;
  etag: string;
  raw: string;
  /** 事件从哪来：CalDAV 账号 / 订阅的 .ics（只读） */
  source: "caldav" | "subscription";
  /** 为什么不能改（null = 能改；没勾的日历由 CalendarService 补上 "calendar"） */
  lock: Lock;
}

/** 别处改过（服务器返回 412）：不覆盖 */
export class Conflict extends Error {
  constructor() {
    super("这个事件在别处改过，已刷新，请再改一次");
  }
}

const OWN_PREFIX = "lifesystem-";
const ICLOUD = "https://caldav.icloud.com";

/** 订阅链接只收 https: 和 webcal:（webcal: 换成 https:）；别的返回 null */
export function webcalToHttps(u: string): string | null {
  const t = u.trim();
  if (/^webcal:\/\/[^\s/]/i.test(t)) return "https:" + t.slice(7);
  return /^https:\/\/[^\s/]/i.test(t) ? t : null;
}

const b64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const xmlText = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#13;/g, "\r").replace(/&#10;/g, "\n").replace(/&amp;/g, "&");
const tag = (xml: string, name: string) => new RegExp(`<(?:[\\w-]+:)?${name}[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`).exec(xml)?.[1] ?? null;
const responses = (xml: string) => xml.split(/<(?:[\w-]+:)?response[\s>]/).slice(1);
/** 有没有这个元素（带不带前缀、属性，自闭合或成对都算） */
const hasElement = (xml: string, name: string) => new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?\\/?>`).test(xml);
const cdata = (s: string) => s.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1");
const utc = (day: string, end = false) => day.replace(/-/g, "") + (end ? "T235959Z" : "T000000Z");

export class CalDav {
  private home: string | null = null;
  constructor(private http: Http, private user: string, private pass: string, private base = ICLOUD) {}

  private async request(method: string, url: string, body?: string, extra: Record<string, string> = {}, collection = false) {
    const baseHeaders: Record<string, string> = { Authorization: `Basic ${b64(`${this.user}:${this.pass}`)}` };
    if (body !== undefined || method === "PROPFIND" || method === "REPORT" || method === "MKCALENDAR") {
      baseHeaders["Content-Type"] = "application/xml; charset=utf-8";
    }
    const r = await this.http({
      url: new URL(url, this.base).toString(),
      method,
      headers: { ...baseHeaders, ...extra },
      body,
    });
    if ((method === "REPORT" || collection) && (r.status === 403 || r.status === 404))
      throw new CollectionUnavailable(r.status === 403 ? "Apple ID 或 App 专用密码不对（在插件设置里重新填）" : "日历服务器返回 404");
    if (method === "GET" && (r.status === 404 || r.status === 410)) throw new Conflict();
    if (r.status === 403 && /<(?:[\w.-]+:)?no-uid-conflict(?=[\s/>])/i.test(r.text))
      throw new Error("目标日历已有相同 UID 的事件，请核对目标日历后再试");
    if (r.status === 401 || r.status === 403) throw new Error("Apple ID 或 App 专用密码不对（在插件设置里重新填）");
    if (r.status === 412 && extra["If-None-Match"] === "*")
      throw new Error("目标已有同名日历资源，为避免覆盖，写入已取消");
    if (r.status === 412) throw new Conflict();
    if (r.status >= 400) throw new Error(`日历服务器返回 ${r.status}`);
    return r;
  }

  private async req(method: string, url: string, body?: string, extra?: Record<string, string>, collection = false) {
    return (await this.request(method, url, body, extra, collection)).text;
  }

  private async findHome() {
    if (this.home) return this.home;
    const a = await this.req("PROPFIND", "/", `<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`, { Depth: "0" });
    const principal = tag(tag(a, "current-user-principal") ?? "", "href");
    if (!principal) throw new Error("找不到日历账号（current-user-principal）");
    const b = await this.req("PROPFIND", principal, `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`, { Depth: "0" });
    const home = tag(tag(b, "calendar-home-set") ?? "", "href");
    if (!home) throw new Error("找不到日历（calendar-home-set）");
    this.home = new URL(home.trim(), new URL(principal, this.base)).toString();
    return this.home;
  }

  /** 账号里的日历 + 订阅日历（resourcetype 含 CS:subscribed，source 是 .ics 链接） */
  async discover(): Promise<{ calendars: Calendar[]; subscriptions: Calendar[] }> {
    const home = await this.findHome();
    const x = await this.req("PROPFIND", home, `<d:propfind xmlns:d="DAV:" xmlns:a="http://apple.com/ns/ical/" xmlns:cs="http://calendarserver.org/ns/" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:displayname/><d:resourcetype/><a:calendar-color/><cs:source/><cs:getctag/><c:supported-calendar-component-set/></d:prop></d:propfind>`, { Depth: "1" });
    const calendars: Calendar[] = [];
    const subscriptions: Calendar[] = [];
    for (const r of responses(x)) {
      const type = tag(r, "resourcetype") ?? "";
      // iCloud 每个元素自带 xmlns（<calendar xmlns="urn:ietf:params:xml:ns:caldav"/>），别的服务器用前缀；两种都认
      const subscribed = hasElement(type, "subscribed");
      if (!subscribed && !hasElement(type, "calendar")) continue;
      // 只放提醒事项（VTODO）的集合不是日历：iCloud 的「提醒 ⚠️」
      const comps = tag(r, "supported-calendar-component-set") ?? "";
      if (/name=["']VTODO["']/i.test(comps) && !/name=["']VEVENT["']/i.test(comps)) continue;
      const ctag = xmlText(tag(r, "getctag") ?? "").trim();
      const c: Calendar = {
        url: new URL(tag(r, "href")!.trim(), home).toString(),
        name: xmlText(tag(r, "displayname") ?? "日历").trim(),
        color: (tag(r, "calendar-color") ?? "").trim().slice(0, 7),
        ...(ctag ? { ctag } : {}),
      };
      if (!subscribed) calendars.push(c);
      else {
        const link = webcalToHttps(xmlText(tag(tag(r, "source") ?? "", "href") ?? "").trim());
        if (link) subscriptions.push({ ...c, source: link });
      }
    }
    return { calendars, subscriptions };
  }

  /** 探测每个日历集合当前的 cs:getctag（没变的可跳过 REPORT） */
  async ctags(cals: Calendar[]): Promise<Map<string, string | null>> {
    const q = `<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:prop><cs:getctag/></d:prop></d:propfind>`;
    const pairs = await readSources(cals, async (c) => {
      const x = await this.req("PROPFIND", c.url, q, { Depth: "0" }, true);
      const val = xmlText(tag(x, "getctag") ?? "").trim();
      return [c.url, val || null] as const;
    });
    return new Map(pairs);
  }

  /** 按事件 href 拉取单个 .ics 原文与当前 ETag（编辑快照事件时免整库 REPORT） */
  async getEvent(href: string): Promise<{ raw: string; etag: string; lock: Lock }> {
    const r = await this.request("GET", href, undefined, { Accept: "text/calendar" });
    const etag = Object.entries(r.headers ?? {}).find(([name]) => name.toLowerCase() === "etag")?.[1]?.trim() ?? "";
    return { raw: r.text, etag, lock: lockOf(r.text, this.user) };
  }

  /** 能读写的日历（不含订阅日历：订阅日历不做 CalDAV REPORT） */
  async calendars(): Promise<Calendar[]> {
    return (await this.discover()).calendars;
  }

  /** from ～ to（含）之间的事件，重复事件展开 */
  async events(cals: Calendar[], from: string, to: string): Promise<CalEvent[]> {
    const q = `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${utc(from)}" end="${utc(to, true)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
    const groups = await readSources(cals, async (c) => {
      const out: CalEvent[] = [];
      const x = await this.req("REPORT", c.url, q, { Depth: "1" });
      for (const r of responses(x)) {
        const data = tag(r, "calendar-data");
        if (!data) continue;
        const raw = xmlText(cdata(data.trim()));
        const href = new URL(xmlText(tag(r, "href") ?? "").trim(), c.url).toString();
        const etag = xmlText(tag(r, "getetag") ?? "").trim();
        const lock = lockOf(raw, this.user);
        for (const o of expandEvents(parseIcs(raw), from, to))
          out.push({ ...o, calendar: c.name, color: c.color, own: o.uid.startsWith(OWN_PREFIX), source: "caldav" as const, href, etag, raw, lock });
      }
      return out;
    });
    return groups.flat().sort((a, b) => a.start.localeCompare(b.start));
  }

  /** 改一个已有的事件（带 If-Match；别处改过 → Conflict） */
  async putExisting(href: string, ics: string, etag: string) {
    if (!etag) throw new Error("没有版本号（ETag），不敢改：刷新一下再试");
    const res = await this.request("PUT", href, ics, { "Content-Type": "text/calendar; charset=utf-8", "If-Match": etag });
    const nextEtag = Object.entries(res.headers ?? {}).find(([name]) => name.toLowerCase() === "etag")?.[1]?.trim() ?? "";
    return { href, etag: nextEtag };
  }

  /** 删一个事件（带 If-Match） */
  async deleteExisting(href: string, etag: string) {
    if (!etag) throw new Error("没有版本号（ETag），不敢删：刷新一下再试");
    await this.req("DELETE", href, undefined, { "If-Match": etag });
  }

  /** 在某个日历里新建（If-None-Match: *，不会盖掉同名的） */
  async createIn(cal: Calendar, uid: string, ics: string) {
    return this.createAt(new URL(`${encodeURIComponent(uid)}.ics`, cal.url).toString(), ics);
  }

  async createAt(href: string, ics: string) {
    const res = await this.request("PUT", href, ics, { "Content-Type": "text/calendar; charset=utf-8", "If-None-Match": "*" });
    const etag = Object.entries(res.headers ?? {}).find(([name]) => name.toLowerCase() === "etag")?.[1];
    return { href, etag };
  }

  /** 只对插件自己的日历：别的名字直接报错，不会碰 */
  private guard(name: string) {
    if (!isOwnCalendar(name)) throw new Error(`插件只写「${OWN_CALENDAR}」日历，不碰「${name}」`);
  }

  /** 插件自己的日历；没有就建一个 */
  async ownCalendar(): Promise<Calendar> {
    const found = pickOwn(await this.calendars());
    if (found) return found;
    const home = await this.findHome();
    const url = new URL(`${OWN_PREFIX}${Date.now().toString(36)}/`, home).toString();
    await this.req("MKCALENDAR", url, `<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>${OWN_CALENDAR}</d:displayname></d:prop></d:set></c:mkcalendar>`);
    return { url, name: OWN_CALENDAR, color: "" };
  }

  /** 写（或改）一个时间块事件：UID 以 lifesystem- 开头。own：调用方已经找到的自己的日历（对账一批写时不再逐条发现） */
  async putBlock(calName: string, uid: string, b: { date: string; start: string; end: string; title: string; notes?: string }, now: Date, own?: Calendar) {
    this.guard(calName);
    if (!uid.startsWith(OWN_PREFIX)) throw new Error("不是插件的事件，不写");
    const cal = own ?? await this.ownCalendar();
    await this.req("PUT", new URL(`${uid}.ics`, cal.url).toString(), blockIcs(b, uid, now), { "Content-Type": "text/calendar; charset=utf-8" });
  }

  /** 删掉一个时间块事件（只在自己的日历里、只删插件写的） */
  async deleteBlock(calName: string, uid: string, own?: Calendar) {
    this.guard(calName);
    if (!uid.startsWith(OWN_PREFIX)) throw new Error("不是插件的事件，不删");
    const cal = own ?? pickOwn(await this.calendars());
    if (!cal) return;
    await this.req("DELETE", new URL(`${uid}.ics`, cal.url).toString()).catch((e: Error) => {
      if (!/404/.test(e.message)) throw e;
    });
  }
}
