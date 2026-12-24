// 例行的纯计算：解析例行表、算到期、今天的清单。和 Python 版 routines.py 的规则一一对应。
import { addDays, diffDays, weekday, weekdayIndex } from "../../day";
import { readTime, toHm } from "../../blocks";

/** 提醒的间隔至少 2 天（每天的事是习惯）；习惯固定 1，不用检查 */
export const MIN_REMINDER_INTERVAL = 2;
/** 挂了项目的例行一律是提醒（带项目标签），可以每天做 */
export const minInterval = (r: { project?: string }) => (r.project ? 1 : MIN_REMINDER_INTERVAL);

export interface Routine {
  name: string;
  interval: number;
  /** 0 是周日，按数字升序去重；选周几时 interval 固定为 7。 */
  weekdays?: number[];
  project?: string;
  /** 第三栏写 HH:MM：常用时间，时间轴上画成时刻点（#80）；写 HH:MM-HH:MM 时是开始 */
  time?: string;
  /** 第三栏写 HH:MM-HH:MM 时的结束：时间轴上画成带勾的时间块 */
  end?: string;
  /** 间隔后面写一个 emoji：显示在名字前面（栏的顺序不限，按内容认） */
  icon?: string;
  /** 第三栏写「排」：到期那天进待排，拖进时间轴变成一行临时待办 */
  slot?: true;
  /** 写在「# 习惯」下面、没挂项目的：要坚持的事，单独打卡（参考 Streaks、Loop），不和提醒混在一起；没有这个键就是提醒 */
  habit?: true;
}
/** 例行表里这个分组标题下面的是习惯 */
export const HABIT_GROUP = "习惯";
export interface Rec {
  /** 加入日（第一次出现在例行表的那天），YYYY-MM-DD */
  added: string;
  /** 完成日期，YYYY-MM-DD */
  dates: Set<string>;
}
/** 新库例行表自带的习惯（template/整理/22 例行/例行表.md）：一次没打过卡、时间也没改过的标「示例」，打过卡就是自己的了 */
const SAMPLES = new Map([["运动", "18:30-19:30"], ["阅读", "21:00-21:30"], ["23 点前睡", "23:00"]]);
export const isSample = (r: Routine, rec: Rec | undefined) => !!r.habit && !rec?.dates.size && SAMPLES.get(r.name) === timeCol(r);
export interface TodayItem {
  name: string;
  done: boolean;
  /** 过期时距上次完成的天数；没过期或从没做过为 null */
  since: number | null;
  /** 到期日（没做过的错峰日也算） */
  due: string;
  /** 漏做几次 = floor((今天 − 到期日) / 间隔)，只用来显示，不写进任何文件 */
  missed: number;
}

const BAD_CHARS = /[/\\:*?"<>|]/;
const LINE = /^\s*(?:[-*]\s*)?(.+?)\s*[|｜]\s*([^|｜]+?)((?:\s*[|｜]\s*[^|｜]+?)*)\s*$/;
const DAYS = "日一二三四五六";
export type Cadence = { weekdays: number[]; interval?: never } | { interval: number; weekdays?: never };

export function parseCadence(col: string): Cadence | null {
  const interval = /^(\d+)\s*天?$/u.exec(col.trim());
  if (interval) return +interval[1] >= 1 ? { interval: +interval[1] } : null;
  const text = col.trim().replace(/天/gu, "日");
  if (!/^每?(?:周|星期)[日一二三四五六](?:\s*(?:[、,，]\s*)?(?:周|星期)?[日一二三四五六])*$/u.test(text)) return null;
  return { weekdays: [...DAYS].flatMap((day, i) => text.includes(day) ? [i] : []) };
}

export const weekdaysLabel = (days: number[]) =>
  [1, 2, 3, 4, 5, 6, 0].filter(d => days.includes(d)).map(d => "周" + DAYS[d]).join("、");
export const cadenceCol = (r: Pick<Routine, "weekdays" | "interval">) => r.weekdays ? weekdaysLabel(r.weekdays) : String(r.interval);
export const cadenceLabel = (r: Routine) => r.weekdays ? weekdaysLabel(r.weekdays) : `每 ${r.interval} 天`;

const SLOT_WORD = "排";
const ICON = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*)$/u;
/** 一个 emoji（例行表的图标栏） */
export const isIcon = (s: string) => ICON.test(s);
/** 名字开头写了 emoji（「🏃 跑步」）：拆成图标和名字；没写原样返回 */
const LEADING_ICON = new RegExp(`^(${ICON.source.slice(1, -1)})\\s*(\\S.*)$`, "u");
export function splitIcon(name: string): { icon?: string; name: string } {
  const m = LEADING_ICON.exec(name.trim());
  return m ? { icon: m[1], name: m[2].trim() } : { name: name.trim() };
}
/** 名字前面带上图标（今天页、习惯、日历胶囊都用它） */
export const withIcon = (r: { name: string; icon?: string }) => (r.icon ? `${r.icon} ${r.name}` : r.name);
type Extras = { project?: string; time?: string; end?: string; slot?: true; icon?: string };
/** 时间栏：HH:MM 或 HH:MM-HH:MM（结束晚于开始）；不是这两种返回 null */
export function parseRoutineTime(v: string): { time: string; end?: string } | null {
  const m = /^(\d{1,2}[:：]\d{2})(?:\s*[-–~～到至]\s*(\d{1,2}[:：]\d{2}))?$/u.exec(v.trim());
  if (!m) return null;
  const a = readTime(m[1]);
  if (a === null || a >= 24 * 60) return null;
  if (!m[2]) return { time: toHm(a) };
  const b = readTime(m[2]);
  return b !== null && b > a ? { time: toHm(a), end: toHm(b) } : null;
}
/** 写回时的时间栏：HH:MM 或 HH:MM-HH:MM */
export const timeCol = (r: { time?: string; end?: string }) => (r.time ? (r.end ? `${r.time}-${r.end}` : r.time) : "");
/** 间隔后面的栏：HH:MM（或 HH:MM-HH:MM）= 常用时间，「排」= 进待排，一个 emoji = 图标，别的 = 项目（顺序不限） */
function extras(tail: string, projects?: Pick<ReadonlySet<string>, "has">): Extras {
  const out: Extras = {};
  for (const seg of tail.split(/[|｜]/).map((x) => x.trim()).filter(Boolean)) {
    const t = out.time ? null : parseRoutineTime(seg);
    if (t) Object.assign(out, t);
    else if (ICON.test(seg) && !projects?.has(seg)) out.icon ??= seg;
    else if (seg === SLOT_WORD) out.slot = true;
    else out.project ??= seg;
  }
  return out;
}
/** 写回例行表时间隔后面的栏：项目、时间、排、图标 */
export const extraCols = (r: Extras) =>
  (r.project ? ` | ${r.project}` : "") + (r.time ? ` | ${timeCol(r)}` : "") + (r.slot ? ` | ${SLOT_WORD}` : "") + (r.icon ? ` | ${r.icon}` : "");
export const SEP = "、";

/** 名字合不合规；合规返回 null，不合规返回原因 */
export function checkName(name: string): string | null {
  if (!name.trim()) return "名字不能是空的";
  if (BAD_CHARS.test(name)) return '名字里不能有 / \\ : * ? " < > | 这些符号';
  if (name.includes(SEP)) return `名字里不能有「${SEP}」，完成记录用它分隔名字`;
  return null;
}

/** 每条例行在整张例行表里的序号，错开从没做过的事项用（nextDue）。只显示其中一部分时（shownRoutines）序号不变；手写的 Routine 没有，用数组下标 */
const tableIndex = new WeakMap<Routine, number>();

/** projects：库里已有的项目名；emoji 栏和它们同名才当项目，否则当图标 */
export function parseTable(text: string, projects?: Pick<ReadonlySet<string>, "has">): { routines: Routine[]; warnings: string[] } {
  const routines: Routine[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  let group = "";
  text.split(/\r?\n/).forEach((raw, i) => {
    const n = i + 1;
    const line = raw.trim();
    if (line.startsWith("#")) group = line.replace(/^#+\s*/, "").trim();
    if (!line || line.startsWith("#") || line.startsWith("<!--")) return;
    const isItem = line[0] === "-" || line[0] === "*";
    const m = LINE.exec(line);
    const cadence = m && parseCadence(m[2]);
    if (!isItem && !cadence && !/^\d+\s*天?$/u.test(m?.[2] ?? "")) return; // 说明文字
    const name = m ? m[1].trim() : "";
    if (!m || !cadence || !name || BAD_CHARS.test(name)) {
      warnings.push(`例行表第 ${n} 行看不懂：「${line}」`);
      return;
    }
    if (name.includes(SEP)) {
      warnings.push(`例行表第 ${n} 行的名字里有「${SEP}」，完成记录用它分隔名字，请换个写法：「${line}」`);
      return;
    }
    if (seen.has(name)) {
      warnings.push(`例行表第 ${n} 行和前面重名：「${line}」`);
      return;
    }
    if (group === HABIT_GROUP && cadence.weekdays) {
      warnings.push(`例行表第 ${n} 行：习惯每天做，不按周几：「${line}」`);
      return;
    }
    seen.add(name);
    const r: Routine = { name, interval: 7, ...cadence };
    tableIndex.set(r, routines.length);
    Object.assign(r, extras(m[3] ?? "", projects));
    if (group === HABIT_GROUP && !r.project) {
      r.habit = true;
      r.interval = 1; // 习惯只按每天算，写几都读成 1
    } else if (r.weekdays) {
      if (!r.project && r.weekdays.length === 7) warnings.push(`例行表第 ${n} 行选了七天，每天的事请放进「# 习惯」：「${line}」`);
    } else if (r.interval < minInterval(r)) {
      warnings.push(`例行表第 ${n} 行是提醒，间隔至少 ${MIN_REMINDER_INTERVAL} 天；每天的事请放进「# 习惯」：「${line}」`);
    }
    routines.push(r);
  });
  return { routines, warnings };
}

const maxDate = (ds: Iterable<string>) => {
  let m: string | null = null;
  for (const d of ds) if (m === null || d > m) m = d;
  return m;
};

// ---- 到期 ----
export function nextDue(index: number, r: Routine, rec: Rec | undefined, today: string): string {
  const last = rec ? maxDate(rec.dates) : null;
  // 按周几的：上次勾完（没勾过就从加入那天）往后第一个选定的日子；没做就一直停在那天，勾了才往后排
  if (r.weekdays) {
    const start = last ? addDays(last, 1) : rec?.added ?? today;
    const first = weekdayIndex(start);
    return addDays(start, Math.min(...r.weekdays.map(d => (d - first + 7) % 7)));
  }
  if (!rec) return today;
  if (last) return addDays(last, r.interval);
  return addDays(rec.added, (tableIndex.get(r) ?? index) % r.interval);
}

export function due(routines: Routine[], records: Map<string, Rec>, today: string): Routine[] {
  return routines.filter((r, i) => nextDue(i, r, records.get(r.name), today) <= today);
}

/** 日历投影：从首次到期起每隔一个周期出现，完成后以实际完成日重算。 */
export function calendarDue(routines: Routine[], records: Map<string, Rec>, day: string): Routine[] {
  return routines.filter((r, index) => {
    const rec = records.get(r.name);
    if (!rec || rec.added > day) return false;
    if (r.weekdays) return r.weekdays.includes(weekdayIndex(day));
    const dates = new Set([...rec.dates].filter((date) => date < day));
    const offset = diffDays(day, nextDue(index, r, { added: rec.added, dates }, day));
    return offset >= 0 && offset % r.interval === 0;
  });
}


/** 今天要显示的条目：到期的 + 今天已经做完的（保持勾着） */
export function todayItems(routines: Routine[], records: Map<string, Rec>, today: string): TodayItem[] {
  const dueNow = new Set(due(routines, records, today)); // 用完整列表，保持错峰序号不变
  const items: TodayItem[] = [];
  for (const [i, r] of routines.entries()) {
    const rec = records.get(r.name);
    const done = !!rec && rec.dates.has(today);
    if (!dueNow.has(r) && !done) continue;
    const day = nextDue(i, r, rec, today);
    const last = rec ? maxDate([...rec.dates].filter((d) => d < today)) : null;
    const since = last ? diffDays(today, last) : null;
    if (r.weekdays) {
      items.push({ name: r.name, done, since: !done && day < today ? since : null, due: done ? today : day, missed: done ? 0 : missedWeekdays(day, today, r.weekdays) });
      continue;
    }
    items.push({ name: r.name, done, since: since && since > r.interval ? since : null, due: day, missed: done ? 0 : missedRuns(day, today, r.interval) });
  }
  return items.sort((a, b) => a.due.localeCompare(b.due)); // 稳定排序：到期先后，同一天保持表里的顺序
}

/** 到期以后又过了几个选定的日子 */
function missedWeekdays(due: string, today: string, days: number[]): number {
  let n = 0;
  for (let d = addDays(due, 1); d <= today; d = addDays(d, 1)) if (days.includes(weekdayIndex(d))) n++;
  return n;
}

/** 漏做几次：floor((今天 − 到期日) / 间隔)，没过期为 0 */
const missedRuns = (due: string, today: string, interval: number) => Math.max(0, Math.floor(diffDays(today, due) / interval));

export function itemLabel(it: TodayItem): string {
  if (it.done) return it.name;
  if (it.missed > 0) return `${it.name}　漏做 ${it.missed} 次`;
  return it.since ? `${it.name}　上次 ${it.since} 天前` : it.name;
}

// ---- 习惯 ----
export interface HabitStat {
  doneToday: boolean;
  /** 本周周一到周日七格（label 是星期头的一个字）；今天之后的格子 future，不能点；今天和以前的格子点了补打卡 / 取消 */
  days: { day: string; label: string; done: boolean; today?: boolean; future?: boolean }[];
  /** 连续做了几天：今天做了从今天往前数，今天还没做从昨天往前数（今天没做完不算断） */
  streak: number;
}

/** 七格上面的星期头，周一起 */
const HABIT_WEEK_HEAD = [..."一二三四五六日"];

/** 连续几天才在行尾写「连续 N 天」：2 天起；断了什么都不写（照 Loop、Atoms，不让断签制造焦虑） */
export const streakText = (n: number) => (n >= 2 ? `连续 ${n} 天` : "");

/** 打勾 / 取消以后改内存里的记录（服务和卡片手上的状态都用它，免得卡片拿着旧状态重画看不出变化） */
export function applyDone(records: Map<string, Rec>, name: string, day: string, done: boolean, today: string) {
  let rec = records.get(name);
  if (!rec) records.set(name, (rec = { added: today, dates: new Set() }));
  if (done) rec.dates.add(day);
  else rec.dates.delete(day);
}

export function habitStat(_r: Routine, rec: Rec | undefined, today: string): HabitStat {
  const has = (d: string) => !!rec && rec.dates.has(d);
  const dow = HABIT_WEEK_HEAD.indexOf(weekday(today).slice(1)); // 周一 = 0
  const days = HABIT_WEEK_HEAD.map((label, i) => {
    const day = addDays(today, i - dow);
    return day > today ? { day, label, done: false, future: true } : { day, label, done: has(day), ...(day === today ? { today: true } : {}) };
  });
  let streak = 0;
  for (let d = has(today) ? today : addDays(today, -1); has(d); d = addDays(d, -1)) streak++;
  return { doneToday: has(today), days, streak };
}

/** 从 start 起 days 天里这条提醒到期了几次：到期后没做，接下来几天不重复算（rec.dates 只取当天以前的记录推到期日） */
export function dueCount(i: number, r: Routine, rec: Rec, start: string, days: number): number {
  const at = (day: string) => nextDue(i, r, { added: rec.added, dates: new Set([...rec.dates].filter((x) => x < day)) }, day) <= day;
  let count = 0;
  for (let k = 0; k < days; k++) {
    const d = addDays(start, k);
    if (r.weekdays) {
      if (d >= rec.added && r.weekdays.includes(weekdayIndex(d))) count++;
      continue;
    }
    if (at(d) && (k === 0 || !at(addDays(d, -1)) || rec.dates.has(addDays(d, -1)))) count++;
  }
  return count;
}

/** 到今天为止的 days 天里做了几次 / 该做几次：习惯和每天的提醒（挂项目的可以每天）该做 days 次，别的提醒按到期次数（dueCount） */
function periodCount(i: number, r: Routine, rec: Rec | undefined, today: string, days: number): { got: number; of: number } {
  const start = addDays(today, 1 - days), dates = rec?.dates ?? new Set<string>();
  const got = [...dates].filter((d) => d >= start && d <= today).length;
  return { got, of: r.habit || (!r.weekdays && r.interval === 1) ? days : rec ? dueCount(i, r, rec, start, days) : 0 };
}

export interface RoutinePeriodStat { steady: string[]; late: string[]; never: string[]; habits: string[] }
/** Weekly-review counts; a missed run counts once when it first becomes due. */
export function periodStats(routines: Routine[], records: Map<string, Rec>, today: string, days: number): RoutinePeriodStat {
  const result: RoutinePeriodStat = { steady: [], late: [], never: [], habits: [] };
  for (const [i, r] of routines.entries()) {
    if (r.weekdays) continue;
    const rec = records.get(r.name), { got, of } = periodCount(i, r, rec, today, days);
    if (rec && rec.added > today) continue; // 这段时间过完了才加的（新库自带的示例、刚建的）：不算没做
    if (r.habit) { result.habits.push(`${r.name} ${got}/${of}`); continue; }
    if (!rec?.dates.size) { if (!rec || of) result.never.push(r.name); continue; } // 还没到期过的不算「从没做过」
    if (of) (got >= of ? result.steady : result.late).push(`${r.name} ${got}/${of}`);
  }
  return result;
}

/** 每周回顾的项目行：项目名 → 挂它的例行「名 做了/该做」（#179） */
export function projectPeriodCounts(routines: Routine[], records: Map<string, Rec>, today: string, days: number): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [i, r] of routines.entries()) {
    if (!r.project) continue;
    const { got, of } = periodCount(i, r, records.get(r.name), today, days);
    out.set(r.project, [...(out.get(r.project) ?? []), `${r.name} ${got}/${of}`]);
  }
  return out;
}

// ---- 挂在项目上的例行（#179） ----
/** 挂了项目的例行只在项目在做时显示；statusOf 查不到状态（第三栏不是库里的项目）照常显示 */
export const shownRoutines = (routines: Routine[], statusOf: (project: string) => string | null | undefined) =>
  routines.filter((r) => {
    const s = r.project ? statusOf(r.project) : null;
    return !s || s === "在做";
  });

/** start 到 end（含）里打了几天 / 共几天；起点不早于这条例行加入例行表的那天 */
export function keptDays(rec: Rec | undefined, start: string, end: string): { kept: number; total: number } {
  const from = rec && rec.added > start ? rec.added : start;
  if (from > end) return { kept: 0, total: 0 };
  const kept = rec ? [...rec.dates].filter((d) => d >= from && d <= end).length : 0;
  return { kept, total: diffDays(end, from) + 1 };
}

/** 项目结束时写进日志的那句（不带日期） */
export const keptLine = (name: string, k: { kept: number; total: number }) => `${name} 坚持 ${k.kept} 天 / 共 ${k.total} 天`;

/** 日志里这条例行最近一次「坚持」行之后又打过勾（或还没写过）才要再写 */
export function needsKeptLine(log: string | null, name: string, rec: Rec | undefined): boolean {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const written = [...(log ?? "").matchAll(new RegExp(`^- (\\d{4}-\\d{2}-\\d{2})（AI）：${esc} 坚持 `, "gm"))].map((m) => m[1]);
  if (!written.length) return true;
  const last = written.sort()[written.length - 1];
  return !!rec && [...rec.dates].some((d) => d > last);
}
