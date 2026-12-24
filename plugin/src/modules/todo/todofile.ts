// 待办（一次性的事）：整理/21 日程/待办.md，一行一条，Obsidian Tasks 的写法。
//   - [ ] 借投影仪 📅 2026-11-20        📅 是哪天要做（可以不写）
//   - [x] 买电池 ✅ 2026-11-14           打勾就结束：行尾加 ✅ 日期，第二天起主页上就看不到了
//     - 带转接头                         备注：任务下面缩进的行（可以几行），跟着任务走
// 和例行不一样：做完就没了，不会再出现。
import { F } from "../../paths";
import { addDays, dateOfWeekday } from "../../day";
import { blockOf, crOf, findCheckLine, readTime, setTime, stripBlock, toHm, type BlockInfo } from "../../blocks";

export const TODO_PATH = F.todo;
const HEADER = "---\n类型: 待办\n---\n<!-- 一次性的事，一行一条：- [ ] 要做的事 📅 哪天（可以不写）。主页上打勾就结束，行尾加 ✅ 日期。备注写在下面缩进一行：  - 备注。 -->\n";
const CHECK = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/;
const DUE = /\s*📅\s*(\d{4}-\d{2}-\d{2})/;
const DONE = /\s*✅\s*(\d{4}-\d{2}-\d{2})/;
/** 「排」的例行拖进时间轴后生成的临时待办，行里带这个记号说明来自哪条例行（#80） */
const FROM = /\s*〔例行[：:]([^〕]+)〕/u;

export interface Todo {
  /** 复选框后面的原文，不含 ✅（写回时用来找这一行） */
  raw: string;
  text: string;
  done: boolean;
  due: string | null;
  doneOn: string | null;
  /** 时间块：大小、⏳、🕐、↻ */
  block: BlockInfo;
  /** 来自哪条例行（临时待办）；普通待办是 null */
  fromRoutine: string | null;
  /** 备注：任务下面缩进的行，去掉缩进和「- 」，多行用换行连起来；没有是 "" */
  note: string;
}

/** 缩进的、不是复选框的行：上一条待办的备注（中间隔空行也算，和 Markdown 列表一样） */
const NOTE = /^[ \t]+(?:[-*]\s+)?(\S.*)$/;
/** 第 at 行的待办连同下面的备注一共几行（删待办时一起删） */
function withNotes(lines: string[], at: number): number {
  let n = 1;
  while (at + n < lines.length && NOTE.test(lines[at + n].replace(/\r$/, "")) && !CHECK.test(lines[at + n])) n++;
  return n;
}
/** 删掉满足 drop 的待办行，连同它们的备注 */
function dropTodos(text: string, drop: (box: string, rest: string) => boolean): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = CHECK.exec(lines[i].replace(/\r$/, ""));
    if (m && drop(m[1], m[2])) i += withNotes(lines, i) - 1;
    else out.push(lines[i]);
  }
  return out.join("\n");
}

/** 挪出 before 以前做完的（✅ 早于 before），连同备注（并按完成年份分组）；没有要挪的返回 null */
export function splitDoneBefore(text: string, before: string): { keep: string; moved: string[]; byYear: Map<string, string[]> } | null {
  const lines = text.split("\n");
  const keep: string[] = [];
  const moved: string[] = [];
  const byYear = new Map<string, string[]>();
  for (let i = 0; i < lines.length; i++) {
    const m = CHECK.exec(lines[i].replace(/\r$/, ""));
    const done = m && m[1] !== " " ? DONE.exec(m[2])?.[1] : undefined;
    if (done && done < before) {
      const n = withNotes(lines, i);
      const chunk = lines.slice(i, i + n).map((l) => l.replace(/\r$/, ""));
      moved.push(...chunk);
      const year = done.slice(0, 4);
      const list = byYear.get(year) ?? [];
      list.push(...chunk);
      byYear.set(year, list);
      i += n - 1;
    } else keep.push(lines[i]);
  }
  return moved.length ? { keep: keep.join("\n"), moved, byYear } : null;
}

const ARCHIVE_HEADER = "---\n类型: 待办归档\n---\n<!-- 每周回顾确认周报时，插件把那一周以前做完的待办挪到这里（连同备注），按挪的先后加在最后。主页不读这个文件。 -->\n";
/** 加到归档文件最后；没有文件就新建 */
export function appendTodoArchive(cur: string | null, moved: string[]): string {
  const base = cur === null || !cur.trim() ? ARCHIVE_HEADER : cur.replace(/\s+$/, "") + "\n";
  return base + moved.join("\n") + "\n";
}

export function parseTodos(text: string | null): Todo[] {
  const out: Todo[] = [];
  let last: Todo | null = null;
  for (const line of (text ?? "").split("\n")) {
    const l = line.replace(/\r$/, "");
    const m = CHECK.exec(l);
    if (!m) {
      const n = last && NOTE.exec(l);
      if (n) last!.note = last!.note ? `${last!.note}\n${n[1].trim()}` : n[1].trim();
      else if (!/^\s*$/.test(l)) last = null;
      continue;
    }
    const rest = m[2];
    out.push({
      raw: rest.replace(DONE, "").trim(),
      text: stripBlock(rest.replace(DONE, "").replace(DUE, "").replace(FROM, "").replace(/\s*⏳\s*\d{4}-\d{2}-\d{2}/u, "")).trim(),
      block: blockOf(rest),
      fromRoutine: FROM.exec(rest)?.[1].trim() ?? null,
      done: m[1] !== " ",
      due: DUE.exec(rest)?.[1] ?? null,
      doneOn: DONE.exec(rest)?.[1] ?? null,
      note: "",
    });
    last = out[out.length - 1];
  }
  return out;
}

/** 备注每行写成任务下面缩进的一行；以「[ ]」开头会被当成一条新待办，把开头的 [ 转义 */
const noteLines = (note: string) => note.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).map((x) => `  - ${x.replace(/^\[/, "\\[")}`);
const oneLine = (text: string) => text.replace(/\s*\r?\n\s*/g, " ").trim();

/** 加一条（加在最后）；没有文件就新建。空白不写（null）。备注每行写成下面缩进的一行 */
export function addTodo(cur: string | null, text: string, due: string | null, note = ""): string | null {
  const t = oneLine(text);
  if (!t) return null;
  const line = [`- [ ] ${t}${due ? ` 📅 ${due}` : ""}`, ...noteLines(note)].join("\n");
  const base = cur === null || !cur.trim() ? HEADER : cur.replace(/\s+$/, "") + "\n";
  return base + line + "\n";
}

/** 编辑时保留的记号：大小、⏳、🕐、↻、来自哪条例行（按原来的先后） */
const KEEP = [/\s*〔(?:大|小)〕/u, /\s*⏳\s*\d{4}-\d{2}-\d{2}/u, /\s*🕐\s*\d{1,2}:\d{2}\s*[-–~]\s*\d{1,2}:\d{2}/u, /\s*↻\d+/u, FROM];

/** 改一条：按原文找到那一行，换掉要做的事、📅 和备注；勾选状态、✅ 和别的记号照旧。
 *  time：不给 = ⏳ 🕐 照旧；给了 = 改成这天这段（时间块）；null = 去掉 ⏳ 🕐（不再是时间块）。找不到抛错 */
export function editTodo(text: string, raw: string, next: { text: string; due: string | null; note: string; time?: TimeSlot | null }): string {
  const t = oneLine(next.text);
  if (!t) throw new Error("要做的事不能空着");
  const lines = text.split("\n");
  const i = findCheckLine(lines, raw, CHECK);
  const l = lines[i].replace(/\r$/, "");
  const rest = CHECK.exec(l)![2];
  const head = l.slice(0, l.length - rest.length);
  const keep = KEEP.map((r) => r.exec(rest)).filter((m): m is RegExpExecArray => !!m).sort((a, b) => a.index - b.index).map((m) => ` ${m[0].trim()}`).join("");
  const done = DONE.exec(rest)?.[0].trim();
  let body = `${t}${next.due ? ` 📅 ${next.due}` : ""}${keep}`;
  if (next.time === null) body = body.replace(KEEP[1], "").replace(KEEP[2], "");
  else if (next.time) body = setTime(body, next.time.date, next.time.start, next.time.end);
  const line = `${head}${body}${done ? ` ${done}` : ""}${crOf(lines[i])}`;
  lines.splice(i, withNotes(lines, i), line, ...noteLines(next.note));
  return lines.join("\n");
}

/** 只换掉一条的备注，那一行本身不动；空白 = 删掉备注。找不到抛错 */
export function setTodoNote(text: string, raw: string, note: string): string {
  const lines = text.split("\n");
  const i = findCheckLine(lines, raw, CHECK);
  lines.splice(i + 1, withNotes(lines, i) - 1, ...noteLines(note));
  return lines.join("\n");
}

/** 删掉一条：按原文找到那一行（撤销刚加的待办用）；找不到抛错 */
export function removeTodo(text: string, raw: string): string {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => { const m = CHECK.exec(l.replace(/\r$/, "")); return !!m && m[2].trim() === raw.trim(); });
  if (at < 0) throw new Error("文件里找不到这一条（可能刚被改过），刷新一下再试");
  lines.splice(at, withNotes(lines, at));
  return lines.join("\n");
}

/** 打勾 / 取消：按原文找到那一行，勾上加 ✅ 今天，取消去掉 */
export function setTodoDone(text: string, raw: string, done: boolean, today: string): string {
  const lines = text.split("\n");
  const i = findCheckLine(lines, raw, CHECK);
  const base = lines[i].replace(/\r$/, "").replace(/\[[ xX]\]/, done ? "[x]" : "[ ]").replace(DONE, "").replace(/\s+$/, "");
  lines[i] = (done ? `${base} ✅ ${today}` : base) + crOf(lines[i]);
  return lines.join("\n");
}

/** 首页上怎么分：现在（没写日子的、今天和以前的、今天刚做完的）、以后（日子还没到的）；更早做完的不显示 */
/** 哪天做：📅，没有就看时间块的 ⏳（日历里加的时间块只写 ⏳） */
export const todoDay = (t: Todo) => t.due ?? t.block.date;

export function todoView(all: Todo[], today: string): { now: Todo[]; later: Todo[] } {
  const todos = all.filter((t) => !t.fromRoutine); // 例行的临时待办在例行卡和时间轴上显示，不在待办卡里重复
  const now = todos.filter((t) => (t.done ? t.doneOn === today : !todoDay(t) || todoDay(t)! <= today));
  const order = (t: Todo) => { const d = todoDay(t); return t.done ? 3 : d && d < today ? 0 : d ? 1 : 2; }; // 过期 → 今天 → 没日子 → 做完的
  now.sort((a, b) => order(a) - order(b));
  const later = todos.filter((t) => !t.done && todoDay(t) && todoDay(t)! > today).sort((a, b) => todoDay(a)!.localeCompare(todoDay(b)!));
  return { now, later };
}

/** 换到哪天：改这一行的 📅（没有就加在行尾，✅ 之前）。日历里拖动、点「换到哪天」都用它 */
export function setTodoDue(text: string, raw: string, due: string): string {
  const lines = text.split("\n");
  const i = findCheckLine(lines, raw, CHECK);
  const l = lines[i].replace(/\r$/, "");
  const body = l.replace(DONE, "").replace(/\s+$/, "");
  lines[i] = (DUE.test(body) ? body.replace(DUE, ` 📅 ${due}`) : `${body} 📅 ${due}`) + (DONE.exec(l)?.[0] ?? "") + crOf(lines[i]);
  return lines.join("\n");
}

export interface TimeSlot { date: string; start: string; end: string }

/** 时间段：15:00-16:00、9:30~10:00、15：00到16：00 */
const RANGE = String.raw`(\d{1,2}[:：]\d{2})\s*(?:-|–|—|~|～|到|至)\s*(\d{1,2}[:：]\d{2})`;
type Day = (m: RegExpExecArray, today: string) => string | null;
/** 日子的写法。word：是个词（今天、周五），写在开头时后面要空一格，免得「今天的作业」被拆开；数字的不用 */
const DAYS: { src: string; word: boolean; f: Day }[] = [
  { src: "(今天)", word: true, f: (_m, t) => t },
  { src: "(明天)", word: true, f: (_m, t) => addDays(t, 1) },
  { src: "(后天)", word: true, f: (_m, t) => addDays(t, 2) },
  { src: "(?:下周|下个星期|下星期)([一二三四五六日天])", word: true, f: (m, t) => dateOfWeekday(t, m[1], 1) },
  // 说「周六」而今天就是周六 → 下周六
  { src: "(?:周|星期)([一二三四五六日天])", word: true, f: (m, t) => dateOfWeekday(addDays(t, 1), m[1]) },
  { src: String.raw`(\d{4})-(\d{1,2})-(\d{1,2})`, word: false, f: (m) => `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` },
  { src: String.raw`(\d{1,2})(?:\/|\.|月)(\d{1,2})日?`, word: false, f: (m, t) => {
    const d = `${t.slice(0, 4)}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
    return d < t ? `${+t.slice(0, 4) + 1}${d.slice(4)}` : d; // 过去的日子 → 明年
  } },
];
const validDay = (d: string | null): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));

/** 从开头或结尾拿掉一个记号：拿掉后还剩内容才算（只写了日子就当内容） */
function take<T>(s: string, src: string, startGap: string, read: (m: RegExpExecArray) => T | null): { rest: string; v: T } | null {
  for (const re of [new RegExp(String.raw`\s*${src}$`, "u"), new RegExp(`^${src}${startGap}`, "u")]) {
    const m = re.exec(s);
    if (!m) continue;
    const rest = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).trim();
    const v = rest ? read(m) : null;
    if (v !== null) return { rest, v };
  }
  return null;
}

/** 输入框里写在开头或结尾的日子和时间段（参考 Todoist），先后随意：日子变成「哪天」；写了「15:00-16:00」就是时间块，没写日子算今天。
 *  例：「交材料 明天」「开会 明天 15:00-16:00」「明天 15:00-16:00 开会」「15:00-15:30 打电话」 */
export function parseQuickDate(input: string, today: string): { text: string; due: string | null; time: { start: string; end: string } | null } {
  let text = input.trim();
  let due: string | null = null;
  let time: { start: string; end: string } | null = null;
  for (let changed = true; changed; ) {
    changed = false;
    const t: { rest: string; v: { start: string; end: string } } | null = time ? null : take(text, RANGE, String.raw`\s*`, (m) => {
      const a = readTime(m[1]), b = readTime(m[2]);
      return a !== null && b !== null && b > a ? { start: toHm(a), end: toHm(b) } : null;
    });
    if (t) [text, time, changed] = [t.rest, t.v, true];
    if (!due) for (const d of DAYS) {
      const r = take(text, d.src, d.word ? String.raw`\s+` : String.raw`\s*`, (m) => { const v = d.f(m, today); return validDay(v) ? v : null; });
      if (r) { [text, due, changed] = [r.rest, r.v, true]; break; }
    }
  }
  return { text, due: due ?? (time ? today : null), time };
}

const slotMatch = (body: string, name: string, day: string) => FROM.exec(body)?.[1].trim() === name && blockOf(body).date === day;

/** 把「排」的例行放进时间轴：加一行临时待办（`⏳ 日期 🕐 起-止`，带来源记号）；这天已经有就只改时间 */
export function setRoutineSlot(cur: string | null, name: string, day: string, start: string, end: string): string {
  const base = cur === null || !cur.trim() ? HEADER : cur.replace(/\s+$/, "") + "\n";
  const lines = base.split("\n");
  const i = lines.findIndex((l) => {
    const m = CHECK.exec(l.replace(/\r$/, ""));
    return !!m && slotMatch(m[2], name, day);
  });
  if (i < 0) return base + `- [ ] ${name} 〔例行：${name}〕 ⏳ ${day} 🕐 ${start}-${end}\n`;
  const cr = lines[i].endsWith("\r") ? "\r" : "";
  const l = lines[i].replace(/\r$/, "");
  const done = DONE.exec(l)?.[0] ?? "";
  lines[i] = setTime(l.replace(DONE, ""), day, start, end) + done + cr;
  return lines.join("\n");
}

/** 例行和它的临时待办保持一致：把 day 那天这条例行的临时待办勾上 / 取消（没有就原样返回） */
export function syncRoutineSlotDone(text: string, name: string, day: string, done: boolean): string {
  const t = parseTodos(text).find((x) => x.fromRoutine === name && x.block.date === day);
  return t && t.done !== done ? setTodoDone(text, t.raw, done, day) : text;
}

/** 不顺延：⏳ 在今天以前、没做完的临时待办直接删掉（做完的留着当记录）。例行本身还欠着，下一个到期日回到待排 */
export function dropStaleSlots(text: string, today: string): string {
  return dropTodos(text, (box, rest) => {
    if (box !== " " || !FROM.test(rest)) return false;
    const d = blockOf(rest).date;
    return !!d && d < today;
  });
}

/** 拖回待排：临时待办直接删掉（例行本身还欠着，回到待排） */
export function removeRoutineSlot(text: string, name: string, day: string): string {
  return dropTodos(text, (box, rest) => box === " " && slotMatch(rest, name, day));
}
