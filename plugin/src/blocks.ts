// 时间块：时间写在事情自己那一行上，AI 和别的设备都看得到。纯函数。
import { p2 } from "./day";
//   - [ ] 写首页三段 〔大〕 ⏳ 2026-11-16 🕐 10:00-11:30 ↻1 📅 2026-11-20
//   〔大〕/〔小〕：AI 写的大小（没写 = 小）；⏳ 哪天；🕐 几点到几点；↻n 连着顺延了几次（每周回顾看）。
// 参考 Amie / Akiflow 的拖进时间轴、Sunsama 的顺延、Structured 的手机时间轴；不做 Motion 那种自动排。

export type Size = "大" | "小";
export interface BlockInfo {
  size: Size;
  date: string | null;
  start: string | null;
  end: string | null;
  rolled: number;
}

const SIZE = /\s*〔(大|小)〕/u;
const SCHED = /\s*⏳\s*(\d{4}-\d{2}-\d{2})/u;
const TIME = /\s*🕐\s*(\d{1,2}:\d{2})\s*[-–~]\s*(\d{1,2}:\d{2})/u;
const ROLL = /\s*↻(\d+)/u;
const DONE = /\s*✅\s*\d{4}-\d{2}-\d{2}/u;

const hm = (s: string) => s.padStart(5, "0");
export const toMin = (t: string) => +t.slice(0, t.indexOf(":")) * 60 + +t.slice(t.indexOf(":") + 1);
export const toHm = (m: number) => `${p2(Math.floor(m / 60))}:${p2(m % 60)}`;

/** 输入框里的钟点：9:30、0930、24:00 → 分钟；不是有效钟点是 null */
export function readTime(value: string) {
  const parts = /^(\d{1,2})[:：]?(\d{2})$/.exec(value.trim());
  if (!parts) return null;
  const h = +parts[1], m = +parts[2];
  return m < 60 && (h < 24 || (h === 24 && m === 0)) ? h * 60 + m : null;
}

export function blockOf(raw: string): BlockInfo {
  const t = TIME.exec(raw);
  return {
    size: (SIZE.exec(raw)?.[1] as Size) ?? "小",
    date: SCHED.exec(raw)?.[1] ?? null,
    start: t ? hm(t[1]) : null,
    end: t ? hm(t[2]) : null,
    rolled: +(ROLL.exec(raw)?.[1] ?? 0),
  };
}

/** 显示用：去掉这些记号（〔大〕、🕐、↻n）；⏳ 📅 由各模块自己处理 */
export const stripBlock = (s: string) => s.replace(SIZE, "").replace(TIME, "").replace(ROLL, "").replace(/\s{2,}/g, " ").trim();

/** 改一行（复选框后面的内容，不含 ✅）：fn 拿到去掉 ✅ 的内容，返回新的；✅ 留在最后 */
function keepDone(body: string, fn: (b: string) => string): string {
  const done = DONE.exec(body)?.[0] ?? "";
  return fn(body.replace(DONE, "").replace(/\s+$/, "")) + done;
}

/** 放进时间轴：⏳ 改成那天（没有就加），🕐 改成这段（没有就加在 ⏳ 后面） */
export function setTime(body: string, date: string, start: string, end: string): string {
  return keepDone(body, (b) => {
    const t = ` 🕐 ${hm(start)}-${hm(end)}`;
    b = SCHED.test(b) ? b.replace(SCHED, ` ⏳ ${date}`) : `${b} ⏳ ${date}`;
    b = TIME.test(b) ? b.replace(TIME, t) : b.replace(SCHED, (m) => m + t);
    return b;
  });
}

/** 拖回待排：去掉 🕐，⏳ 改成今天（排在别的天的回到今天的待排，不会卡在哪天都看不到） */
export const clearTime = (body: string, today: string) => keepDone(body, (b) => b.replace(TIME, "").replace(SCHED, ` ⏳ ${today}`));

/** 点一下换大小：小 → 大，大 → 小（写在正文后面、日期前面） */
export function toggleSize(body: string): string {
  return keepDone(body, (b) => {
    const now = blockOf(b).size;
    const next = now === "大" ? "小" : "大";
    if (SIZE.test(b)) return b.replace(SIZE, ` 〔${next}〕`);
    const i = b.search(/\s[📅⏳🕐↻🛫➕]/u);
    return i < 0 ? `${b} 〔${next}〕` : `${b.slice(0, i)} 〔${next}〕${b.slice(i)}`;
  });
}

/** 顺延到 day：⏳ 改成那天，↻ 加一；keepTime = 那个时间还空着，🕐 留着，不然去掉 */
export function rollTo(body: string, day: string, keepTime: boolean): string {
  return keepDone(body, (b) => {
    const n = blockOf(b).rolled + 1;
    b = b.replace(SCHED, ` ⏳ ${day}`);
    if (!keepTime) b = b.replace(TIME, "");
    b = ROLL.test(b) ? b.replace(ROLL, ` ↻${n}`) : `${b} ↻${n}`;
    return b;
  });
}

/** 按复选框后面的原文（去掉 ✅ 日期再比）找那一行的行号；check 是这种文件的复选框写法（第 2 组是正文），
 *  section 给了就只在那一节（## 标题）里找；找不到抛错 */
export function findCheckLine(lines: string[], raw: string, check: RegExp, section?: string): number {
  let sec = "";
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/\r$/, "");
    if (/^##\s+/.test(l)) sec = l.replace(/^##\s+/, "").trim();
    if (section && sec !== section) continue;
    if (check.exec(l)?.[2].replace(DONE, "").trim() === raw.trim()) return i;
  }
  throw new Error("文件里找不到这一条（可能刚被改过），刷新一下再试");
}

/** 行尾的 \r（CRLF 文件）：改完一行要原样补回 */
export const crOf = (line: string) => (line.endsWith("\r") ? "\r" : "");

const LINE = /^(\s*[-*]\s+\[[ xX]\]\s+)(.*)$/;
/** 改文件里的一行：按复选框后面的原文（不含 ✅）找；section 给了就只在那一节里找 */
export function editLine(text: string, raw: string, fn: (body: string) => string, section?: string): string {
  const lines = text.split("\n");
  const i = findCheckLine(lines, raw, LINE, section);
  const m = LINE.exec(lines[i].replace(/\r$/, ""))!;
  lines[i] = m[1] + fn(m[2]) + crOf(lines[i]);
  return lines.join("\n");
}

// ---- 时间轴上的空档 ----

export type Span = [number, number]; // 分钟
export const DAY_END = 24 * 60;
export const clampMinute = (minutes: number) => Math.max(0, Math.min(DAY_END, minutes));
export const SNAP = 10;
const overlaps = (a: Span, b: Span) => a[0] < b[1] && b[0] < a[1];

/** 从 want 开始放 len 分钟：撞上了就找最近的空档；放不下返回 null。 */
export function nearestFree(busy: Span[], want: number, len: number): number | null {
  const fits = (s: number) => s >= 0 && s + len <= DAY_END && !busy.some((b) => overlaps([s, s + len], b));
  const w = Math.max(0, Math.min(DAY_END, Math.round(want / SNAP) * SNAP));
  for (let d = 0; d <= DAY_END; d += SNAP) {
    if (fits(w + d)) return w + d;
    if (d && fits(w - d)) return w - d;
  }
  return null;
}

/** 「放进最近的空档」：从 now 往后（向上取到 10 分钟）第一个放得下的 */
export function nextFree(busy: Span[], now: number, len: number): number | null {
  for (let s = Math.max(0, Math.ceil(now / SNAP) * SNAP); s + len <= DAY_END; s += SNAP) if (!busy.some((b) => overlaps([s, s + len], b))) return s;
  return null;
}

export interface RollItem {
  key: string;
  date: string | null;
  start: string | null;
  end: string | null;
  done: boolean;
}

/** 顺延：过去的日子里没勾的时间块 → 今天同一时间还空着就留着时间，不然回到待排（去掉 🕐）。先到先得，后面的不和前面留下的撞 */
export function planRollover(items: RollItem[], today: string, busy: Span[]): { key: string; keepTime: boolean }[] {
  const taken: Span[] = [...busy];
  const out: { key: string; keepTime: boolean }[] = [];
  const past = items.filter((i) => !i.done && i.date && i.date < today && i.start && i.end).sort((a, b) => a.start!.localeCompare(b.start!));
  for (const it of past) {
    const span: Span = [toMin(it.start!), toMin(it.end!)];
    const keep = !taken.some((b) => overlaps(span, b));
    if (keep) taken.push(span);
    out.push({ key: it.key, keepTime: keep });
  }
  return out;
}

/** 默认长度：大 90、小 30（设置里能改） */
export const sizeLen = (size: Size, big = 90, small = 30) => (size === "大" ? big : small);
