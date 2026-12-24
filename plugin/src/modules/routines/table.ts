// 在主页上增删改例行事项：只改例行表里那一行，标题、说明文字、分组都原样保留。
import { cadenceCol, checkName, extraCols, isIcon, HABIT_GROUP, MIN_REMINDER_INTERVAL, minInterval, parseRoutineTime, timeCol, parseTable, weekdaysLabel, type Cadence, type Routine } from "./engine";
import { readTime, toHm } from "../../blocks";
export { MIN_REMINDER_INTERVAL };
export { cadenceLabel } from "./engine";

/** 只改例行行的第三段项目名；保留行内空白、CRLF 和其他所有字节。 */
export function renameProjectInTable(text: string, from: string, to: string): string {
  if (!from || from === to) return text;
  return text.replace(/[^\n]*/g, (line) => {
    const cr = line.endsWith("\r") ? "\r" : "";
    const body = cr ? line.slice(0, -1) : line;
    if (!/^\s*[-*]\s/.test(body)) return line;
    const first = body.indexOf("|");
    if (first < 0) return line;
    const second = body.indexOf("|", first + 1);
    if (second < 0) return line;
    // 间隔后面的栏里，项目那一栏（不是时间、不是「排」）等于旧名才改
    const tail = body.slice(second + 1).split("|");
    const at = tail.findIndex((seg) => seg.trim() === from);
    if (at < 0) return line;
    const seg = tail[at];
    tail[at] = /^\s*/.exec(seg)![0] + to + /\s*$/.exec(seg)![0];
    return body.slice(0, second + 1) + tail.join("|") + cr;
  });
}

/** 每一行解析出来的例行（看不懂的行是 null） */
type Projects = Pick<ReadonlySet<string>, "has">;
function itemAt(line: string, projects?: Projects): Routine | null {
  const t = line.trim();
  if (!t || t.startsWith("#") || t.startsWith("<!--")) return null;
  const r = parseTable(t, projects);
  return r.routines[0] ?? null;
}
const headingAt = (line: string) => {
  const t = line.trim();
  return t.startsWith("#") ? t.replace(/^#+\s*/, "").trim() : null;
};

function inHabitGroup(lines: string[], index: number) {
  for (let i = index - 1; i >= 0; i--) {
    const heading = headingAt(lines[i]);
    if (heading !== null) return heading === HABIT_GROUP;
  }
  return false;
}

function checkInterval(n: number, min: number) {
  if (!Number.isInteger(n) || n < min) throw new Error(min > 1 ? `提醒的间隔要是 ${min} 或更大的整数（天），每天的事请建成习惯` : "间隔要是正整数（天）");
}

type NewRoutine = Cadence & { name: string; habit?: boolean; project?: string; time?: string; icon?: string; slot?: true };
type Changes = Partial<Cadence> & { name?: string; time?: string; icon?: string };

function cadenceColumn(change: Cadence, habit: boolean, project?: string): string {
  if (change.weekdays) {
    if (change.interval !== undefined || !change.weekdays.length ||
        change.weekdays.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new Error("请选择有效的周几");
    if (habit) throw new Error("习惯每天做，不按周几");
    if (!project && new Set(change.weekdays).size === 7) throw new Error("每天的事请放进「# 习惯」");
    return weekdaysLabel(change.weekdays);
  }
  if (habit) return "1";
  checkInterval(change.interval, minInterval({ project }));
  return String(change.interval);
}

function timeAndIcon(r: { time?: string; icon?: string }) {
  const t = r.time ? parseRoutineTime(r.time) : {};
  if (!t) throw new Error(TIME_ERROR);
  if (r.icon && !isIcon(r.icon)) throw new Error("图标只能放一个 emoji");
  return { ...t, icon: r.icon };
}

function lineOf(lines: string[], name: string) {
  const i = lines.findIndex((l) => itemAt(l)?.name === name);
  if (i < 0) throw new Error(`例行表里没有「${name}」`);
  return i;
}

function ensureNew(text: string, name: string) {
  const bad = checkName(name);
  if (bad) throw new Error(bad);
  if (parseTable(text).routines.some((r) => r.name === name)) throw new Error(`已经有「${name}」了`);
}

export function addRoutine(text: string, r: NewRoutine): string {
  const name = r.name.trim();
  ensureNew(text, name);
  const project = r.project?.trim();
  const habit = r.habit && !project; // 挂了项目的一律是提醒
  const cadence = cadenceColumn(r, !!habit, project);
  const row = `- ${name} | ${cadence}${extraCols({ project, slot: r.slot, ...timeAndIcon(r) })}`;
  const lines = text.split("\n");
  const first = lines.findIndex((l) => headingAt(l) !== null);
  const h = habit ? lines.findIndex((l) => headingAt(l) === HABIT_GROUP) : -1;
  if (h < 0 && habit) {
    // 还没有「# 习惯」（第一次加习惯）：在最后建一个；写提醒时从不新增分组
    const body = text.replace(/\n+$/, "");
    return (body ? body + "\n\n" : "") + `# ${HABIT_GROUP}\n` + row + "\n";
  }
  if (h < 0 && first >= 0) {
    // 提醒：放在第一个标题前面，排在已有的提醒后面
    lines.splice(afterItems(lines, 0, first, first), 0, row);
    return lines.join("\n");
  }
  if (h < 0) {
    const body = text.replace(/\n+$/, "");
    return (body ? body + "\n" : "") + row + "\n";
  }
  let end = lines.findIndex((l, i) => i > h && headingAt(l) !== null);
  if (end < 0) end = lines.length;
  lines.splice(afterItems(lines, h + 1, end, h + 1), 0, row);
  return lines.join("\n");
}

/** [from, to) 里最后一条例行的下一行；一条都没有就是 fallback */
function afterItems(lines: string[], from: number, to: number, fallback: number): number {
  for (let i = to - 1; i >= from; i--) if (itemAt(lines[i])) return i + 1;
  return fallback;
}

export function removeRoutine(text: string, name: string): string {
  const lines = text.split("\n");
  lines.splice(lineOf(lines, name), 1);
  return lines.join("\n");
}

export function editRoutine(text: string, name: string, change: Changes, projects?: Projects): string {
  const lines = text.split("\n");
  const i = lineOf(lines, name);
  const old = itemAt(lines[i], projects)!;
  const next = (change.name ?? name).trim();
  if (next !== name) ensureNew(text, next);
  const inHabits = inHabitGroup(lines, i);
  if (inHabits && change.weekdays) throw new Error("习惯每天做，不按周几");
  const habit = inHabits && !old.project;
  const cadence = change.weekdays || change.interval !== undefined
    ? cadenceColumn(change as Cadence, habit, old.project)
    : cadenceCol(old);
  const indent = /^\s*/.exec(lines[i])![0];
  const bullet = lines[i].trim()[0] === "*" ? "*" : "-";
  const cr = lines[i].endsWith("\r") ? "\r" : "";
  const tail = change.time === undefined && change.icon === undefined
    ? (/^[^|｜]*[|｜][^|｜]*?(\s*[|｜].*)$/u.exec(lines[i].trimEnd())?.[1] ?? "")
    : extraCols({ project: old.project, slot: old.slot, ...timeAndIcon({ time: change.time ?? timeCol(old), icon: change.icon ?? old.icon }) });
  lines[i] = `${indent}${bullet} ${next} | ${cadence}${tail}${cr}`;
  return lines.join("\n");
}

export const TIME_ERROR = "时间写成 HH:MM 或 HH:MM-HH:MM（结束晚于开始）";

/** 拖动时刻点或时间块：改例行表里这条例行的常用时间，有结束的一起挪（长短不变），别的栏原样保留 */
export function setRoutineTime(text: string, name: string, time: string): string {
  const start = readTime(time);
  if (start === null || start >= 24 * 60) throw new Error(TIME_ERROR);
  const old = itemAt(text.split("\n")[lineOf(text.split("\n"), name)])!;
  if (!old.time || !old.end) return editRoutine(text, name, { time: toHm(start) });
  const end = Math.min(start + readTime(old.end)! - readTime(old.time)!, 24 * 60);
  return editRoutine(text, name, { time: `${toHm(start)}-${toHm(end)}` });
}

/** 编辑器里攒着的改动：点「完成」才一次写进例行表，取消就丢掉这个对象 */
export type RoutineOp =
  | ({ kind: "add" } & NewRoutine)
  | ({ kind: "reminder" } & NewRoutine)
  | { kind: "remove"; name: string }
  | { kind: "edit"; name: string; change: Changes };

/** 确认题写提醒时，在最新的表上按名字新增或改频率、时间和图标。 */
export function upsertReminder(text: string, r: NewRoutine, projects?: Projects): string {
  const lines = text.split("\n");
  const i = lines.findIndex(line => itemAt(line, projects)?.name === r.name);
  if (i < 0) return addRoutine(text, r);
  const old = itemAt(lines[i], projects)!;
  if (inHabitGroup(lines, i) && (!old.project || r.weekdays)) {
    return addRoutine(removeRoutine(text, r.name), { ...r, slot: old.slot, project: old.project });
  }
  return editRoutine(text, r.name, { ...r, time: r.time ?? "", icon: r.icon ?? "" }, projects);
}

export function applyOp(text: string, op: RoutineOp, projects?: Projects): string {
  switch (op.kind) {
    case "add": return addRoutine(text, op);
    case "reminder": return upsertReminder(text, op, projects);
    case "remove": return removeRoutine(text, op.name);
    case "edit": return editRoutine(text, op.name, op.change, projects);
  }
}

export class RoutineDraft {
  readonly ops: RoutineOp[] = [];
  private cur: string;
  constructor(original: string) {
    this.cur = original;
  }
  get text() {
    return this.cur;
  }
  private push(op: RoutineOp) {
    this.cur = applyOp(this.cur, op); // 先试写，不合规会抛错，ops 不脏
    this.ops.push(op);
  }
  add(r: NewRoutine) { this.push({ kind: "add", ...r }); }
  remove(name: string) { this.push({ kind: "remove", name }); }
  edit(name: string, change: Changes) { this.push({ kind: "edit", name, change }); }
}
