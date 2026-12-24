import { unquote } from "./frontmatter";

// ---- 日期（全部用 YYYY-MM-DD 字符串，按 UTC 算，避开时区） ----
const DAY_MS = 86400000;
const toUTC = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const fromUTC = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => fromUTC(toUTC(d) + n * DAY_MS);
export const diffDays = (a: string, b: string) => Math.round((toUTC(a) - toUTC(b)) / DAY_MS);
export const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fromUTC(toUTC(d)) === d;
export const weekdayIndex = (d: string) => new Date(toUTC(d)).getUTCDay();
export const weekday = (d: string) => "周" + "日一二三四五六"[weekdayIndex(d)];

/** 数字左侧补零到两位。 */
export const p2 = (n: number): string => String(n).padStart(2, "0");

/** 设备本地日期 YYYY-MM-DD，以本地午夜为界。 */
export const localDate = (d: Date): string => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

/** 把 YYYY-MM-DD 显示为 M/D，月和日省去前导零。 */
export const slashDate = (d: string): string => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;

/** 列表里的日期：今年的写 M/D，别的年份前面带年 */
export const shortDate = (d: string, today: string): string => (d.slice(0, 4) === today.slice(0, 4) ? slashDate(d) : `${d.slice(0, 4)}/${slashDate(d)}`);

/** 把 YYYY-MM-DD 显示为 M月D日，月和日省去前导零。 */
export const cnDate = (d: string): string => `${+d.slice(5, 7)}月${+d.slice(8, 10)}日`;

/** 一天从凌晨 4 点开始（和原来 04:00 生成今天一致），凌晨熬夜打的勾算前一天 */
const DAY_START_HOUR = 4;
export function logicalToday(now: Date = new Date(), startHour = DAY_START_HOUR): string {
  // 看钟面几点，不按毫秒减：夏令时换钟那两天，减 4 小时会早换或晚换一小时
  const today = localDate(now);
  return now.getHours() < startHour ? addDays(today, -1) : today;
}

/** 这一周的周一 */
export function weekStart(today: string): string {
  const d = new Date(toUTC(today));
  return addDays(today, -((d.getUTCDay() + 6) % 7));
}

/** 从 1970-01-05（周一）那周起数的第几周：跨年也连续，按周轮换用 */
export function weekSerial(day: string): number {
  return Math.floor((toUTC(weekStart(day)) - toUTC("1970-01-05")) / (7 * DAY_MS));
}

/** 2026-W47 → 那一周的周一 */
export function mondayOf(week: string): string {
  const m = /^(\d{4})-W(\d{2})$/.exec(week)!;
  return addDays(weekStart(`${m[1]}-01-04`), 7 * (+m[2] - 1));
}

/** ISO 周（周一开始）：2026-11-14 → 2026-W46 */
export function isoWeek(day: string): string {
  const d = new Date(toUTC(day));
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const y = d.getUTCFullYear();
  const w = Math.ceil(((d.getTime() - Date.UTC(y, 0, 1)) / DAY_MS + 1) / 7);
  return `${y}-W${p2(w)}`;
}
export function weekDays(week: string): string[] {
  const [y, w] = [+week.slice(0, 4), +week.slice(6)];
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const mon = jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * DAY_MS + (w - 1) * 7 * DAY_MS;
  const first = fromUTC(mon);
  return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}

/** 周一 = 0 … 周日 = 6 */
export const dow = (d: string) => (new Date(toUTC(d)).getUTCDay() + 6) % 7;

/** 周几：不指定周就从当天起找最近的一天；指定偏移则从对应的 ISO 周算。 */
export function dateOfWeekday(today: string, day: string, weekOffset?: number): string {
  const target = "一二三四五六日".indexOf(day === "天" ? "日" : day);
  const delta = target - dow(today);
  return addDays(today, weekOffset === undefined ? (delta + 7) % 7 : delta + weekOffset * 7);
}
/** YYYY-MM 往后（负数往前）挪 n 个月 */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${p2((t % 12) + 1)}`;
}
/** 月历的 42 格（6 周）：从这个月 1 号所在周的周一开始 */
export function monthCells(month: string): string[] {
  const start = addDays(`${month}-01`, -dow(`${month}-01`));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/** 截止日规范成 YYYY-MM-DD 或 YYYY-MM：认引号、`/` 和 `.` 分隔、不补零的月日、后面带的钟点；认不出的当没写 */
export function normDue(raw: string | undefined): string | null {
  const m = /^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?|月)?(?:[ T].*)?$/u.exec(unquote(raw ?? "").trim());
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], m[3] ? +m[3] : 0];
  if (mo < 1 || mo > 12 || (m[3] && (d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()))) return null;
  const ym = `${m[1]}-${String(mo).padStart(2, "0")}`;
  return m[3] ? `${ym}-${String(d).padStart(2, "0")}` : ym;
}
