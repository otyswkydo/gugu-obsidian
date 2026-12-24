// iCalendar（.ics）：读事件（时区、全天、重复规则、EXDATE、改过的单次）。纯函数，手机上也能跑。
import { addDays, diffDays, localDate, p2 } from "../../day";

export interface VEvent {
  uid: string;
  summary: string;
  start: Prop;
  end: Prop | null;
  duration: string | null;
  rrule: string | null;
  exdates: Prop[];
  rdates: Prop[];
  recurrenceId: Prop | null;
}
interface Prop {
  value: string;
  tzid: string | null;
}
/** 展开后的一次事件；时间是这台设备的本地时间 YYYY-MM-DDTHH:mm，全天的是 YYYY-MM-DD */
export interface Occurrence {
  uid: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
}

const unescape = (s: string) => s.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
const fmt = (d: Date) => `${localDate(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}`;

export function parseIcs(text: string): VEvent[] {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const out: VEvent[] = [];
  let cur: Record<string, Prop[]> | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") cur = {};
    else if (line === "END:VEVENT" && cur) {
      const g = (k: string) => cur![k]?.[0] ?? null;
      out.push({
        uid: g("UID")?.value ?? "",
        summary: unescape(g("SUMMARY")?.value ?? ""),
        start: g("DTSTART")!,
        end: g("DTEND"),
        duration: g("DURATION")?.value ?? null,
        rrule: g("RRULE")?.value ?? null,
        exdates: (cur["EXDATE"] ?? []).flatMap((p) => p.value.split(",").map((v) => ({ value: v, tzid: p.tzid }))),
        rdates: (cur["RDATE"] ?? []).filter((p) => !p.value.includes("/")).flatMap((p) => p.value.split(",").map((v) => ({ value: v, tzid: p.tzid }))),
        recurrenceId: g("RECURRENCE-ID"),
      });
      cur = null;
    } else if (cur) {
      const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/.exec(line);
      if (!m) continue;
      const tzid = /;TZID=("?)([^;:"]+)\1/.exec(m[2])?.[2] ?? null;
      (cur[m[1]] ??= []).push({ value: m[3], tzid });
    }
  }
  return out.filter((e) => e.start);
}

/** 每个时区一个格式器：新建 Intl.DateTimeFormat 很贵，大订阅里成千上万次 */
const tzFormats = new Map<string, Intl.DateTimeFormat>();
const tzFormat = (tz: string) => {
  let f = tzFormats.get(tz);
  if (!f) tzFormats.set(tz, (f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })));
  return f;
};

/** 某个时区的「墙上时间」→ 真正的时刻（用 Intl 算这个时区在那一刻的偏移） */
function zoned(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  try {
    const parts = tzFormat(tz).formatToParts(new Date(guess));
    const v = (t: string) => +parts.find((p) => p.type === t)!.value;
    const asUtc = Date.UTC(v("year"), v("month") - 1, v("day"), v("hour") % 24, v("minute"));
    return new Date(guess - (asUtc - guess));
  } catch {
    return new Date(y, mo - 1, d, h, mi); // 不认识的时区：当本地时间
  }
}

/** 一个 DTSTART 之类的值 → 本地 Date，以及是不是全天 */
function toDate(p: Prop): { date: Date; allDay: boolean } {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(p.value.trim());
  if (!m) return { date: new Date(NaN), allDay: false };
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  if (m[4] === undefined) return { date: new Date(y, mo - 1, d), allDay: true };
  const [h, mi] = [+m[4], +m[5]];
  if (m[7]) return { date: new Date(Date.UTC(y, mo - 1, d, h, mi)), allDay: false };
  if (p.tzid) return { date: zoned(y, mo, d, h, mi, p.tzid), allDay: false };
  return { date: new Date(y, mo - 1, d, h, mi), allDay: false };
}

function durationMs(s: string): number {
  const m = /^(-)?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s);
  if (!m) return 0;
  const ms = ((+m[2] || 0) * 7 * 86400 + (+m[3] || 0) * 86400 + (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0)) * 1000;
  return m[1] ? -ms : ms;
}

/** FREQ=WEEKLY;BYDAY=MO → { FREQ: "WEEKLY", BYDAY: "MO" }（重复的键后者为准） */
const parseRrule = (rrule: string): Record<string, string> => Object.fromEntries(rrule.split(";").map((kv) => kv.split("=")));

/** 这条重复规则能不能展开：DAILY / WEEKLY（可带 BYDAY）/ MONTHLY / YEARLY + INTERVAL / COUNT / UNTIL；
 *  BYMONTHDAY、BYMONTH 是单个值且和开始日期一致（冗余写法）也行；MONTHLY 可带单个序号 BYDAY（2MO、-1FR） */
function rruleOk(rrule: string, start: Date): boolean {
  const r = parseRrule(rrule);
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(r.FREQ)) return false;
  return Object.keys(r).every((k) => {
    if (["FREQ", "INTERVAL", "COUNT", "UNTIL", "WKST"].includes(k)) return true;
    if (k === "BYDAY") return r.FREQ === "WEEKLY" ? !/\d/.test(r.BYDAY) : r.FREQ === "MONTHLY" && /^[+-]?[1-5][A-Z]{2}$/.test(r.BYDAY) && DAYS.includes(r.BYDAY.slice(-2));
    if (k === "BYMONTHDAY") return (r.FREQ === "MONTHLY" || r.FREQ === "YEARLY") && r.BYMONTHDAY === String(start.getDate()) && !r.BYDAY;
    if (k === "BYMONTH") return r.FREQ === "YEARLY" && r.BYMONTH === String(start.getMonth() + 1);
    return false;
  });
}

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** 把重复规则展开成一次次的开始时间（本地 Date），只到 limit 为止。
 *  from：比它早的不要（调用方已经减去了事件长度）；没有 COUNT 时直接跳到 from 前一个周期，不从多年前的第一次一次次数过来 */
function occurrences(start: Date, rrule: string | null, limit: Date, from?: Date): Date[] {
  if (!rrule) return [start];
  const r = parseRrule(rrule);
  const freq = r.FREQ;
  const interval = +(r.INTERVAL ?? 1) || 1;
  const count = r.COUNT ? +r.COUNT : Infinity;
  const until = r.UNTIL ? toDate({ value: r.UNTIL, tzid: null }).date : null;
  const byday = r.BYDAY ? r.BYDAY.split(",").map((d) => DAYS.indexOf(d.slice(-2))).filter((x) => x >= 0) : null;
  const nth = freq === "MONTHLY" && r.BYDAY && /^[+-]?\d/.test(r.BYDAY) ? { n: parseInt(r.BYDAY, 10), wd: DAYS.indexOf(r.BYDAY.slice(-2)) } : null;
  const out: Date[] = [];
  let n = 0; // 第几次（COUNT 从第一次数，比 from 早、没放进 out 的也算）
  const add = (d: Date) => {
    if (until && d > until) return false;
    if (d > limit || n >= count) return false;
    if (d >= start) {
      n++;
      if (!(from && d < from)) out.push(d);
    }
    return true;
  };
  const at = (base: Date, days: number, months = 0) =>
    new Date(base.getFullYear(), base.getMonth() + months, base.getDate() + days, base.getHours(), base.getMinutes());
  // 快进：第几个周期开始数（COUNT 要从第一次数，不跳）；多退一个周期，夏令时、月底这类边界不会漏
  let skip = 0;
  if (from && from > start && count === Infinity) {
    const months = (from.getFullYear() - start.getFullYear()) * 12 + from.getMonth() - start.getMonth();
    const days = Math.floor((from.getTime() - start.getTime()) / 86400000);
    const periods = freq === "DAILY" ? days / interval : freq === "WEEKLY" ? days / 7 / interval : freq === "MONTHLY" ? months / interval : freq === "YEARLY" ? months / 12 / interval : 0;
    skip = Math.max(0, Math.floor(periods) - 1);
  }
  for (let i = skip; i < skip + 3000; i++) {
    if (nth) {
      // 每月第 n 个（n < 0 倒数）星期几；那个月没有第 n 个就跳过
      const y = start.getFullYear();
      const m = start.getMonth() + i * interval;
      const first = new Date(y, m, 1);
      const last = new Date(y, m + 1, 0);
      const day = nth.n > 0 ? 1 + ((nth.wd - first.getDay() + 7) % 7) + (nth.n - 1) * 7 : last.getDate() - ((last.getDay() - nth.wd + 7) % 7) + (nth.n + 1) * 7;
      if (day < 1 || day > last.getDate()) {
        if (first > limit) break;
        continue;
      }
      if (!add(new Date(y, m, day, start.getHours(), start.getMinutes()))) break;
    } else if (freq === "WEEKLY" && byday) {
      const weekStart = at(start, -start.getDay() + i * 7 * interval);
      let go = true;
      for (const wd of [...byday].sort((a, b) => a - b)) if (!add(at(weekStart, wd))) go = false;
      if (!go || weekStart > limit) break;
    } else {
      const d = freq === "DAILY" ? at(start, i * interval) : freq === "WEEKLY" ? at(start, i * 7 * interval) : freq === "MONTHLY" ? at(start, 0, i * interval) : freq === "YEARLY" ? at(start, 0, 12 * i * interval) : null;
      if (!d || !add(d)) break;
    }
  }
  return out;
}

/** 展开成 from ～ to（含，YYYY-MM-DD）之间的一次次事件；同一个 UID 同一个开始时间只留一条；展开不了的重复规则不当成单次，交给 onSkip */
export function expandEvents(events: VEvent[], from: string, to: string, onSkip?: (e: VEvent) => void): Occurrence[] {
  const lo = new Date(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const hi = new Date(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10), 23, 59, 59);
  const overrides = new Set(events.filter((e) => e.recurrenceId).map((e) => `${e.uid}|${fmt(toDate(e.recurrenceId!).date)}`));
  const out: Occurrence[] = [];
  const seen = new Set<string>();
  for (const e of events) {
    const s = toDate(e.start);
    if (isNaN(s.date.getTime())) continue;
    if (e.rrule && !e.recurrenceId && !rruleOk(e.rrule, s.date)) {
      onSkip?.(e);
      continue;
    }
    const end = e.end ? toDate(e.end).date : null;
    const duration = e.duration ? durationMs(e.duration) : null;
    const len = end ? end.getTime() - s.date.getTime() : duration ?? 0;
    // 全天按日历日数计算，夏令时切换的一天可能不是 24 小时。
    const days = s.allDay ? (end ? diffDays(localDate(end), localDate(s.date)) : Math.ceil((duration ?? 86400000) / 86400000)) : 0;
    if (s.allDay && !(days > 0)) continue;
    const ex = new Set(e.exdates.map((x) => fmt(toDate(x).date)));
    // 一次最长多久：开始早于「窗口开头减去这个长度」的那几次碰不到窗口，不用展开
    const span = s.allDay ? days * 86400000 : Math.max(0, len);
    const starts = occurrences(s.date, e.recurrenceId ? null : e.rrule, hi, new Date(lo.getTime() - span - 86400000));
    if (!e.recurrenceId) for (const r of e.rdates) starts.push(toDate(r).date);
    for (const st of starts) {
      if (isNaN(st.getTime())) continue;
      const key = fmt(st);
      if (ex.has(key) || (!e.recurrenceId && overrides.has(`${e.uid}|${key}`))) continue;
      if (e.uid) {
        if (seen.has(`${e.uid}|${key}`)) continue;
        seen.add(`${e.uid}|${key}`);
      }
      if (st > hi) continue;
      if (s.allDay) {
        const start = localDate(st);
        if (days - 1 > diffDays("9999-12-31", start)) continue;
        const last = addDays(start, days - 1);
        if (last >= from) out.push({ uid: e.uid, title: e.summary, start, end: last, allDay: true });
      } else {
        const en = new Date(st.getTime() + len);
        if (en < lo && !(len === 0 && st >= lo)) continue;
        out.push({ uid: e.uid, title: e.summary, start: fmt(st), end: fmt(en), allDay: false });
      }
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const escape = (s: string) => s.replace(/\\/g, "\\\\").replace(/([,;])/g, "\\$1").replace(/\n/g, "\\n");

/** 时间块 → 一个事件（本地时间换成 UTC），写进插件自己的日历 */
/** 插件写的时间块的描述（对账删事件时靠它认出是不是时间块） */
export const BLOCK_NOTE = "咕咕写的时间块";
export const OLD_BLOCK_NOTE = "人生系统主页插件写的时间块";

export function blockIcs(b: { date: string; start: string; end: string; title: string; notes?: string }, uid: string, now: Date): string {
  const t = (hm: string) => {
    const [h, m] = hm.split(":").map(Number);
    return new Date(+b.date.slice(0, 4), +b.date.slice(5, 7) - 1, +b.date.slice(8, 10), h, m);
  };
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//lifesystem//homepage//ZH", "BEGIN:VEVENT",
    `UID:${uid}`, `DTSTAMP:${icsDate(now)}`, `DTSTART:${icsDate(t(b.start))}`, `DTEND:${icsDate(t(b.end))}`,
    `SUMMARY:${escape(b.title)}`, `DESCRIPTION:${escape(b.notes ?? BLOCK_NOTE)}`, "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}
