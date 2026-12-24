// 完成记录的文件格式。
//   按月文件 整理/22 例行/记录/YYYY-MM.md：每行一天「- 2026-11-12 周四：浇菜、喂鱼」
//   加入日期 整理/22 例行/记录/加入日期.md：每行一条「- 浇菜 | 2026-11-12」
// 看不懂的行原样保留，不会因为插件写入而丢失。
import { SEP, type Rec, type Routine } from "./engine";
import { isDate, weekday } from "../../day";

export const MONTH_HEADER = `<!-- 例行的完成记录：每行一天，名字用「${SEP}」隔开。主页打勾时自动写入，也可以手动改。 -->`;
const JOINS_HEADER = "<!-- 每条例行第一次出现在例行表的日期，用来错开从没做过的事项。主页自动维护。 -->";

export const MONTH_FILE = /^(\d{4}-\d{2})\.md$/;
export const MONTH_COPY = /^(\d{4}-\d{2}) \d+\.md$/; // iCloud 冲突副本：「2026-11 2.md」
export const JOINS_FILE = "加入日期.md";
export const JOINS_COPY = /^加入日期 \d+\.md$/;
/** 记录/ 里不是按月文件、加入日期、冲突副本的 .md（比如 Python 脚本时代每条一个文件的旧记录）：有它就先不读写 */
export const isStrayRecordFile = (n: string) =>
  n.endsWith(".md") && !n.startsWith(".") && !MONTH_FILE.test(n) && !MONTH_COPY.test(n) && n !== JOINS_FILE && !JOINS_COPY.test(n);
export const monthOf = (day: string) => day.slice(0, 7);

const DAY_LINE = /^-\s+(\d{4}-\d{2}-\d{2})(?:\s*周[一二三四五六日天])?\s*[：:]\s*(.*?)\s*$/;
const JOIN_LINE = /^-\s+(.+?)\s*[|｜]\s*(\d{4}-\d{2}-\d{2})\s*$/;
const isListItem = (l: string) => /^[-*]\s/.test(l) || l === "-" || l === "*";

export interface Bad {
  n: number;
  text: string;
}

export interface Month {
  head: string[];
  days: Map<string, string[]>;
  bad: Bad[];
}

export function parseMonth(text: string): Month {
  const m: Month = { head: [], days: new Map(), bad: [] };
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const d = DAY_LINE.exec(line);
    if (d && isDate(d[1])) {
      const names = m.days.get(d[1]) ?? [];
      for (const n of d[2].split(SEP).map((s) => s.trim())) if (n && !names.includes(n)) names.push(n);
      m.days.set(d[1], names);
    } else if (isListItem(line)) m.bad.push({ n: i + 1, text: raw });
    else m.head.push(raw);
  });
  return m;
}

export function renderMonth(m: Month): string {
  const lines = [...m.head];
  for (const day of [...m.days.keys()].sort()) {
    const names = m.days.get(day)!;
    if (names.length) lines.push(`- ${day} ${weekday(day)}：${names.join(SEP)}`);
  }
  for (const b of m.bad) lines.push(b.text);
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** 把一个名字在某天标成做了 / 没做；返回新的文件内容 */
export function setInMonth(text: string | null, name: string, day: string, done: boolean): string {
  const m = parseMonth(text ?? MONTH_HEADER);
  const names = m.days.get(day) ?? [];
  const has = names.includes(name);
  if (done && !has) names.push(name);
  if (!done && has) names.splice(names.indexOf(name), 1);
  m.days.set(day, names);
  return renderMonth(m);
}

/** 把 extra 里的完成合并进 base（只加不减，用于冲突副本） */
export function mergeMonth(base: string | null, extra: string): string {
  const m = parseMonth(base ?? MONTH_HEADER);
  const e = parseMonth(extra);
  for (const [day, names] of e.days) {
    const cur = m.days.get(day) ?? [];
    for (const n of names) if (!cur.includes(n)) cur.push(n);
    m.days.set(day, cur);
  }
  for (const b of e.bad) if (!m.bad.some((x) => x.text.trim() === b.text.trim())) m.bad.push(b);
  return renderMonth(m);
}

export interface Joins {
  head: string[];
  joins: Map<string, string>;
  bad: Bad[];
}

export function parseJoins(text: string): Joins {
  const j: Joins = { head: [], joins: new Map(), bad: [] };
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const m = JOIN_LINE.exec(line);
    if (m && isDate(m[2])) {
      const old = j.joins.get(m[1]);
      if (!old || m[2] < old) j.joins.set(m[1], m[2]);
    } else if (isListItem(line)) j.bad.push({ n: i + 1, text: raw });
    else j.head.push(raw);
  });
  return j;
}

/** 合并记录并补齐加入日期；返回需要写回的新增日期。 */
export function buildRecords(months: string[], joinsText: string | null, routines: Routine[], today: string): { records: Map<string, Rec>; added: Map<string, string> } {
  const records = new Map<string, Rec>();
  for (const text of months) for (const [day, names] of parseMonth(text).days) {
    for (const name of names) {
      const rec = records.get(name) ?? { added: "", dates: new Set<string>() };
      rec.dates.add(day); records.set(name, rec);
    }
  }
  const joins = joinsText === null ? new Map<string, string>() : parseJoins(joinsText).joins;
  const added = new Map<string, string>();
  for (const r of routines) if (!joins.has(r.name)) {
    const dates = [...(records.get(r.name)?.dates ?? [])].sort();
    added.set(r.name, dates[0] && dates[0] < today ? dates[0] : today);
  }
  for (const [name, date] of [...joins, ...added]) {
    const rec = records.get(name) ?? { added: "", dates: new Set<string>() };
    rec.added = date; records.set(name, rec);
  }
  for (const rec of records.values()) if (!rec.added) rec.added = [...rec.dates].sort()[0] ?? today;
  return { records, added };
}

function renderJoins(j: Joins): string {
  const lines = [...j.head, ...[...j.joins].map(([n, d]) => `- ${n} | ${d}`), ...j.bad.map((b) => b.text)];
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** 合并加入日期：同名取更早的一天 */
export function mergeJoins(base: string | null, add: Map<string, string>): string {
  const j = parseJoins(base ?? JOINS_HEADER);
  for (const [n, d] of add) {
    const old = j.joins.get(n);
    if (!old || d < old) j.joins.set(n, d);
  }
  return renderJoins(j);
}

/** 改名：按月文件里把旧名字换成新名字（同一天已经有新名字的不重复） */
export function renameInMonth(text: string, from: string, to: string): string {
  const m = parseMonth(text);
  for (const [day, names] of m.days) {
    if (!names.includes(from)) continue;
    const out: string[] = [];
    for (const n of names) {
      const v = n === from ? to : n;
      if (!out.includes(v)) out.push(v);
    }
    m.days.set(day, out);
  }
  return renderMonth(m);
}

/** 改名：加入日期跟着改（新旧都有的取更早的一天） */
export function renameInJoins(text: string, from: string, to: string): string {
  const j = parseJoins(text);
  const d = j.joins.get(from);
  if (d === undefined) return text;
  const joins = new Map<string, string>();
  for (const [n, v] of j.joins) {
    if (n === from) {
      const other = j.joins.get(to);
      joins.set(to, other && other < d ? other : d);
    } else if (n !== to) joins.set(n, v);
  }
  j.joins = joins;
  return renderJoins(j);
}
