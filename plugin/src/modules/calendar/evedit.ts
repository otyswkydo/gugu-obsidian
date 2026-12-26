// 编辑苹果日历里的事件。纯函数，手机上也能跑。
import { addDays, diffDays, localDate, p2 } from "../../day";
import { DAY_END, SNAP, readTime, toHm, toMin } from "../../blocks";
//   能不能改：重复日程（RRULE / RECURRENCE-ID）、别人发来的邀请（ORGANIZER 不是自己，或有 ATTENDEE 没有 ORGANIZER）、
//   没勾「允许插件编辑」的日历 → 只读，提示「去苹果日历里改」。
//   改：只换这个事件的 DTSTART / DTEND / SUMMARY（别的行原样留着），SEQUENCE 加一、DTSTAMP 换成现在。

export type Lock = "recurring" | "invite" | "calendar" | "subscription" | "snapshot" | null;

export const LOCK_TEXT: Record<Exclude<Lock, null>, string> = {
  recurring: "重复的日程只能在苹果日历里改",
  invite: "别人发来的邀请，只能在苹果日历里改",
  calendar: "只能看：设置「能在主页改的日历」里没打开它",
  subscription: "订阅的日历，只能看",
  snapshot: "电脑同步过来的，只读；在设置里给这台设备连接苹果日历后就能改",
};

const unfold = (ics: string) => ics.replace(/\r?\n[ \t]/g, "");
/** 一个 .ics 里所有 VEVENT 的属性行 */
function vevents(ics: string): string[][] {
  const out: string[][] = [];
  let cur: string[] | null = null;
  for (const l of unfold(ics).split(/\r?\n/)) {
    if (l === "BEGIN:VEVENT") cur = [];
    else if (l === "END:VEVENT" && cur) {
      out.push(cur);
      cur = null;
    } else if (cur) cur.push(l);
  }
  return out;
}
const prop = (lines: string[], name: string) => lines.filter((l) => new RegExp(`^${name}[;:]`, "i").test(l));
const mail = (l: string) => /mailto:([^;:\s]+)/i.exec(l)?.[1]?.toLowerCase() ?? null;

/** 这个事件（整个 .ics 资源）为什么不能改；能改是 null。me = 自己的 Apple ID（邮箱） */
export function lockOf(ics: string, me: string): Lock {
  const evs = vevents(ics);
  if (evs.some((e) => prop(e, "RRULE").length || prop(e, "RECURRENCE-ID").length)) return "recurring";
  const self = me.trim().toLowerCase();
  for (const e of evs) {
    const org = prop(e, "ORGANIZER")[0];
    if (org) {
      if (mail(org) !== self) return "invite";
    } else if (prop(e, "ATTENDEE").length) return "invite";
  }
  return null;
}

const utcStamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
/** 本地 YYYY-MM-DDTHH:mm → UTC 的 ics 时间 */
export const localToIcs = (t: string) => utcStamp(new Date(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10), +t.slice(11, 13), +t.slice(14, 16)));
const dayToIcs = (d: string) => d.replace(/-/g, "");
const nextDay = (d: string) => addDays(d, 1);
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/([,;])/g, "\\$1").replace(/\n/g, "\\n");

export interface EventChange {
  /** 有时间的：本地 YYYY-MM-DDTHH:mm；全天的：YYYY-MM-DD（end 是最后一天，含） */
  start?: string;
  end?: string;
  title?: string;
  /** 全天和有几点的互换时才有，这时 start、end 一定都在，按换过以后的写法 */
  allDay?: boolean;
}

/** 表单里的起止：哪天到哪天 + 几点（全天的不看几点）。午夜结束的写成前一天 24:00，免得看着多占一天 */
export function eventRange(e: { start: string; end: string; allDay: boolean }) {
  const day = e.start.slice(0, 10), from = e.start.slice(11);
  const endDay = e.end.slice(0, 10), to = e.end.slice(11);
  return !e.allDay && to === "00:00" && endDay > day ? { day, last: addDays(endDay, -1), from, to: "24:00" } : { day, last: endDay, from, to };
}

// ---- 单天能填几点，跨多天固定全天 ----
/** 表单里的一条日程：哪天到哪天（含）、几点到几点；几点都空是全天 */
interface Slot { day: string; last: string; from: string; to: string }
/** 跨夜：只到第二天、结束的钟点不晚于开始（23:00–次日 01:00，最多 24 小时）。算一天的事，几点照填 */
function isOvernight({ day, last, from, to }: Slot): boolean {
  const s = readTime(from), e = readTime(to);
  return last === nextDay(day) && s !== null && e !== null && e <= s;
}
/** 跨多天：头尾不在同一天、又不是跨夜。新建的、由一天改成几天的固定全天；日历里原来就带几点的（keepsTimes）照样能改几点 */
export const spansDays = (r: Slot) => r.last > r.day && !isOvernight(r);
/** 日历里原来就跨多天又带几点（周五 18:00 到周日 20:00）：几点、日期都能改，改完还是带几点的，不变成全天 */
export function keepsTimes(e: { start: string; end: string; allDay: boolean }): boolean {
  return !e.allDay && spansDays(eventRange(e));
}
/** 几点那一栏收不收：选了几天就固定全天，原来就带几点的除外。e 是日历里原来的那条，新加的是 null */
export const allDayOnly = (e: Parameters<typeof keepsTimes>[0] | null, r: Slot) => !(e && keepsTimes(e)) && spansDays(r);
/** 新建的一条按上面的规则理一遍：跨多天的去掉几点变成全天 */
export function dayRule<T extends { date: string; endDate?: string; allDay: boolean; start?: string; end?: string }>(e: T): T {
  const multi = !e.allDay && spansDays({ day: e.date, last: e.endDate ?? e.date, from: e.start ?? "", to: e.end ?? "" });
  return multi ? { ...e, allDay: true, start: "", end: "" } : e;
}
const EVENING = 18 * 60, NOON = 12 * 60;
/** 只选了一天，几点写的是晚上到第二天早上（23:00–01:00）：结束算在第二天。别的还是当天 */
export function lastDay(day: string, from: string, to: string): string {
  const s = readTime(from), e = readTime(to);
  return s !== null && e !== null && s >= EVENING && s < DAY_END && e <= NOON ? nextDay(day) : day;
}

/** 有几点的日程换日期：点一天是整段挪过去，跨度不变；接着点了结束那天就按选的。几点不动。
 *  结束的钟点早于开始的（22:00–02:00）至少跨一夜。没填几点（全天）的、原来跨多天的照选的算 */
export function keepSpan(picked: { start: string; end: string }, done: boolean, before: { start: string; end: string }, from: string, to: string): { start: string; end: string } {
  if (!from.trim() && !to.trim()) return picked;
  const { start } = picked;
  const multi = spansDays({ day: before.start, last: before.end, from, to });
  const end = done ? picked.end : multi ? start : addDays(start, diffDays(before.end, before.start));
  const s = readTime(from), e = readTime(to);
  return { start, end: end === start && s !== null && e !== null && (e < s || (e === s && before.end > before.start)) ? nextDay(start) : end };
}

/** 把几点拼到哪天上，得到起止；几点看不懂、结束不晚于开始返回 null */
export function timedRange(day: string, from: string, last: string, to: string): { start: string; end: string } | null {
  const s = readTime(from), e = readTime(to);
  if (s === null || s === DAY_END || e === null) return null;
  const start = `${day}T${toHm(s)}`, end = `${last}T${toHm(e)}`;
  return end > start ? { start, end } : null;
}

/** 表单里的起止和原来比改了什么；几点两格都空就是全天，填了就是有几点的，和原来不一样时互换。改成跨多天的固定全天，
 *  原来就跨多天又带几点的照填的几点写。看不懂、结束早于开始返回 null */
export function eventRangeChange(event: { start: string; end: string; allDay: boolean; raw: string }, r: { day: string; last: string; from: string; to: string }): EventChange | null {
  if (r.last < r.day) return null;
  const old = eventRange(event);
  const change: EventChange = {};
  const untouched = !event.allDay && r.day === old.day && r.last === old.last && readTime(r.from) === readTime(old.from) && readTime(r.to) === readTime(old.to);
  const last = r.last > r.day ? r.last : lastDay(r.day, r.from, r.to);
  const allDay = (!r.from.trim() && !r.to.trim()) || allDayOnly(event, r);
  if (allDay !== event.allDay) {
    if (allDay) return { allDay, start: r.day, end: r.last };
    const timed = timedRange(r.day, r.from, last, r.to);
    return timed && { allDay, ...timed };
  }
  if (event.allDay) {
    if (r.day !== old.day) change.start = r.day;
    if (r.last !== old.last) change.end = r.last;
    return change;
  }
  // 原来就没有时长的事件（起止同一刻），没动就不算错
  if (untouched) return change;
  const next = timedRange(r.day, r.from, last, r.to);
  if (!next) return null;
  if (next.start !== event.start) change.start = next.start;
  // DURATION 或没有明写结束的事件，改开始时需固定原来的结束。
  if (next.end !== `${old.last}T${old.to}` || (change.start && !/^DTEND[;:]/im.test(unfold(event.raw)))) change.end = next.end;
  return change;
}

/** 拖到 day 的 minute。grabbed 是拖的那一段在哪天：跨天的事在后面几天从 00:00 画起，拖那一段是整件挪过同样的距离，不是把开始放到那里 */
export function moveTimedEvent(event: { start: string; end: string }, day: string, minute: number, grabbed = event.start.slice(0, 10)) {
  const startDay = event.start.slice(0, 10);
  if (grabbed > startDay) {
    const at = toMin(event.start.slice(11)) + Math.min(minute, DAY_END - SNAP);
    const first = addDays(startDay, diffDays(day, grabbed) + Math.floor(at / DAY_END));
    return shifted(event.start, event.end, `${first}T${toHm(at % DAY_END)}`);
  }
  const sameDay = startDay === event.end.slice(0, 10);
  const nextMidnight = event.end === nextDay(startDay) + "T00:00";
  const start = toMin(event.start.slice(11));
  const length = sameDay ? toMin(event.end.slice(11)) - start : nextMidnight ? DAY_END - start : 0;
  const latest = Math.min(DAY_END - SNAP, Math.floor((DAY_END - length) / SNAP) * SNAP);
  return shifted(event.start, event.end, `${day}T${toHm(Math.min(minute, latest))}`);
}

/** 改一个事件：只动这几行。全天事件的 DTEND 写最后一天的次日。 */
export function editIcs(ics: string, uid: string, ch: EventChange, now: Date): string {
  const lines = unfold(ics).split(/\r?\n/);
  let inEv = false;
  let mine = false;
  let start = -1;
  const out: string[] = [];
  for (const l of lines) {
    if (l === "BEGIN:VEVENT") {
      inEv = true;
      mine = false;
      out.push(l);
      start = out.length;
      continue;
    }
    if (l === "END:VEVENT" && inEv) {
      inEv = false;
      if (mine) {
        const body = out.splice(start);
        out.push(...rewrite(body, ch, now));
      }
      out.push(l);
      continue;
    }
    if (inEv && /^UID:/i.test(l) && l.slice(4).trim() === uid) mine = true;
    out.push(l);
  }
  return out.join("\r\n");
}

function rewrite(lines: string[], ch: EventChange, now: Date): string[] {
  // 提醒（VALARM）里也有 DURATION、SUMMARY：只动事件自己的行，子块不管写在哪都原样接在后面
  const body: string[] = [], rest: string[] = [];
  let depth = 0;
  for (const l of lines) {
    if (/^BEGIN:/i.test(l)) depth++;
    (depth ? rest : body).push(l);
    if (depth && /^END:/i.test(l)) depth--;
  }
  const allDay = ch.allDay ?? body.some((l) => /^DTSTART[^:]*VALUE=DATE[;:]/i.test(l) || /^DTSTART[^:]*:\d{8}$/i.test(l));
  let b = body;
  const set = (name: string, line: string) => {
    const i = b.findIndex((l) => new RegExp(`^${name}[;:]`, "i").test(l));
    if (i >= 0) b[i] = line;
    else b.push(line);
  };
  if (ch.start) set("DTSTART", allDay ? `DTSTART;VALUE=DATE:${dayToIcs(ch.start.slice(0, 10))}` : `DTSTART:${localToIcs(ch.start)}`);
  if (ch.end) {
    b = b.filter((l) => !/^DURATION[;:]/i.test(l));
    set("DTEND", allDay ? `DTEND;VALUE=DATE:${dayToIcs(nextDay(ch.end.slice(0, 10)))}` : `DTEND:${localToIcs(ch.end)}`);
  }
  if (ch.title !== undefined) set("SUMMARY", `SUMMARY:${esc(ch.title)}`);
  const seq = b.findIndex((l) => /^SEQUENCE[;:]/i.test(l));
  if (seq >= 0) b[seq] = `SEQUENCE:${(parseInt(b[seq].split(":")[1]) || 0) + 1}`;
  set("DTSTAMP", `DTSTAMP:${utcStamp(now)}`);
  return [...b, ...rest];
}

/** 新建一个事件（有时间的或全天的） */
export function newEventIcs(e: { uid: string; title: string; date: string; endDate?: string; start?: string; end?: string; allDay: boolean; notes?: string }, now: Date): string {
  const endDate = e.endDate ?? e.date;
  const error = "结束要晚于开始";
  if (endDate < e.date) throw new Error(error);
  const start = e.allDay ? dayToIcs(e.date) : localToIcs(`${e.date}T${e.start}`);
  const end = e.allDay ? dayToIcs(nextDay(endDate)) : localToIcs(`${endDate}T${e.end}`);
  if (!e.allDay && end <= start) throw new Error(error);
  const when = e.allDay
    ? [`DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`]
    : [`DTSTART:${start}`, `DTEND:${end}`];
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//lifesystem//homepage//ZH", "BEGIN:VEVENT",
    `UID:${e.uid}`, `DTSTAMP:${utcStamp(now)}`, ...when, `SUMMARY:${esc(e.title)}`,
    ...(e.notes ? [`DESCRIPTION:${esc(e.notes)}`] : []), "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}

/** 拖到另一天 / 另一个时间：长度不变 */
export function shifted(start: string, end: string, newStart: string): { start: string; end: string } {
  if (start.length === 10) return { start: newStart, end: addDays(newStart, diffDays(end, start)) };
  const d = (t: string) => new Date(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10), +(t.slice(11, 13) || 0), +(t.slice(14, 16) || 0)).getTime();
  const len = d(end) - d(start);
  const s = new Date(d(newStart));
  const e = new Date(d(newStart) + len);
  const f = (x: Date) => `${localDate(x)}T${p2(x.getHours())}:${p2(x.getMinutes())}`;
  return { start: f(s), end: f(e) };
}
