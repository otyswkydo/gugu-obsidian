// 日历的「待排」和时间块：从哪儿来、怎么写回。
//   来源：在做的项目当前阶段的行动（下一条，和已经排了时间的）、待办、到期的「排」例行。流程台的卡片不进待排：要排时间先记成待办。
//   时间写在那一行上（blocks.ts）。
import { actionKey, todoKey } from "./items";
import type { CardContext } from "../../cards";
import { mustBeLocal } from "../../store";
import { colorOf, currentStage, shortName } from "../projects/projfile";
import { projectService } from "../projects/service";
import { TODO_PATH, parseTodos, setTodoDone } from "../todo/todofile";
import { checkProjectAction } from "../projects/actionUi";
import { routineService } from "../routines/service";
import type { RoutineState } from "../routines/service";
import { calendarDue } from "../routines/engine";
import { clampMinute, clearTime, editLine, rollTo, setTime, sizeLen, toHm, toMin, toggleSize, type BlockInfo } from "../../blocks";

export interface PlanItem {
  key: string;
  kind: "action" | "todo" | "routine";
  path: string;
  /** 复选框后面的原文（不含 ✅）；流程卡片没有 */
  raw: string;
  text: string;
  /** 属于哪个项目（短名），待办是空 */
  label: string;
  color: string;
  block: BlockInfo;
  done: boolean;
  /** 待办的备注；没有是 ""（别的没有这一项） */
  note?: string;
  /** 例行（待排里的「排」例行，或它在时间轴上的临时待办）：例行名 */
  routine?: string;
}

export interface PlanSettings {
  big: number;
  small: number;
}

/** 调用方传入已读的例行状态，和时间轴共用。 */
export async function loadPlan(ctx: Pick<CardContext, "app" | "store" | "today">, rs: RoutineState | null): Promise<PlanItem[]> {
  const out: PlanItem[] = [];
  const today = ctx.today;
  // 在做的项目：当前阶段的下一条，和排了日子 / 时间的那些
  for (const { path, project: p } of (await projectService(ctx.store).load()).doing) {
    const st = currentStage(p);
    if (!st) continue;
    const next = st.actions.find((a) => !a.done);
    for (const a of st.actions) {
      const scheduled = !!a.block.date;
      if (a !== next && !scheduled) continue;
      if (a.done && !(a.block.start && a.block.date)) continue;
      out.push({ key: actionKey(path, a.text), kind: "action", path, raw: a.raw, text: a.text, label: shortName(p.title), color: colorOf(p), block: a.block, done: a.done });
    }
  }
  // 待办：没做完的（今天、过期、没日子、⏳ 排了的），和今天做完、排了时间的（同一份解析结果顺便给下面例行临时待办用，不重读 待办.md）
  const allTodos = parseTodos(await ctx.store.read(TODO_PATH).catch(() => null));
  for (const t of allTodos) {
    if (t.fromRoutine) continue; // 例行的临时待办在下面单独处理
    if (t.done && !(t.doneOn === today && t.block.start)) continue;
    if (!t.done && t.due && t.due > today && !t.block.date) continue;
    out.push({ key: todoKey(t.text), kind: "todo", path: TODO_PATH, raw: t.raw, text: t.text, label: "待办", color: "todo", block: t.block, done: t.done, note: t.note });
  }
  // 例行：「排」的例行到期了还没排 → 待排；已经排进时间轴的 → 它的临时待办（不顺延，只看今天）
  if (rs && !rs.error) {
    const kindOf = (name: string) => (rs.routines.find((r) => r.name === name)?.habit ? "habit" : "reminder");
    // 待排卡上的小灰字和项目名一样写来源：习惯 / 提醒 / 待办
    const kindLabel = (name: string) => (kindOf(name) === "habit" ? "习惯" : "提醒");
    const slots = allTodos.filter((t) => t.fromRoutine && t.block.date === today);
    for (const t of slots) out.push({ key: `routine:${t.fromRoutine}`, kind: "routine", path: TODO_PATH, raw: t.raw, text: t.text, label: kindLabel(t.fromRoutine!), color: kindOf(t.fromRoutine!), block: t.block, done: t.done, routine: t.fromRoutine! });
    const dueNow = new Set(calendarDue(rs.routines, rs.records, today));
    for (const r of rs.routines) {
      if (!r.slot || r.time || !dueNow.has(r) || rs.records.get(r.name)?.dates.has(today) || slots.some((t) => t.fromRoutine === r.name)) continue;
      out.push({ key: `routine:${r.name}`, kind: "routine", path: "", raw: "", text: r.name, label: kindLabel(r.name), color: kindOf(r.name), block: { size: "小", date: null, start: null, end: null, rolled: 0 }, done: false, routine: r.name });
    }
  }
  return out;
}

/** 用户开始编辑时才处理例行冲突副本，让写回以合并后的记录为准。 */
export async function routinesForEdit(ctx: Pick<CardContext, "store" | "today">) {
  const service = routineService(ctx.store);
  await service.load(ctx.today);
  return service;
}

/** 某一天时间轴上的块 */
export const blocksOn = (items: PlanItem[], day: string) => items.filter((i) => i.block.date === day && i.block.start && i.block.end);

/** 「待排」：今天要做、还没排时间的（昨天没做完顺延过来的在最上面）；看别的天时，计划那天做的也在 */
export function pending(items: PlanItem[], today: string, day = today): PlanItem[] {
  return items
    .filter((i) => !i.done && !i.block.start && (!i.block.date || i.block.date <= today || i.block.date === day))
    .sort((a, b) => Number(b.kind === "routine") - Number(a.kind === "routine") || b.block.rolled - a.block.rolled); // 例行回到最上面
}

async function editFile(ctx: Pick<CardContext, "store">, path: string, fn: (cur: string) => string) {
  await mustBeLocal(ctx.store, path, "iCloud 文件还没下载下来");
  await ctx.store.update(path, (cur) => {
    if (cur === null) throw new Error(`找不到 ${path}`);
    return fn(cur);
  });
}

/** 改这一条自己那一行 */
async function editItem(ctx: Pick<CardContext, "store">, it: PlanItem, fn: (body: string) => string) {
  await editFile(ctx, it.path, (cur) => editLine(cur, it.raw, fn, it.kind === "action" ? "阶段" : undefined));
}

/** 放进时间轴（或者移动）：day 那天 start 开始，len 分钟 */
export async function schedule(ctx: CardContext, it: PlanItem, day: string, start: number, len: number) {
  const s = toHm(start);
  const e = toHm(clampMinute(start + len));
  if (it.kind === "routine") {
    if (day !== ctx.today) throw new Error("例行只能排在今天，当天没做不顺延");
    const routines = await routinesForEdit(ctx);
    await routines.scheduleSlot(it.routine!, day, s, e);
    return;
  }
  await editItem(ctx, it, (b) => setTime(b, day, s, e));
}

export const unschedule = (ctx: CardContext, it: PlanItem) =>
  it.kind === "routine" ? routineService(ctx.store).unscheduleSlot(it.routine!, ctx.today) : editItem(ctx, it, (b) => clearTime(b, ctx.today));

/** 点一下换大小：长度跟着变成那个大小的默认长度（开始不变） */
export async function flipSize(ctx: CardContext, it: PlanItem, set: PlanSettings) {
  const next = it.block.size === "大" ? "小" : "大";
  await editItem(ctx, it, (b) => {
    const t = toggleSize(b);
    if (!it.block.start || !it.block.date) return t;
    const st = toMin(it.block.start);
    return setTime(t, it.block.date, it.block.start, toHm(clampMinute(st + sizeLen(next, set.big, set.small))));
  });
}

export async function check(ctx: CardContext, it: PlanItem, done: boolean) {
  if (it.kind === "routine") {
    const routines = await routinesForEdit(ctx);
    await routines.checkSlot(it.raw, it.routine!, done, ctx.today);
  } else if (it.kind === "action") await checkProjectAction(ctx, it.path, it.raw, done);
  else await editFile(ctx, it.path, (cur) => setTodoDone(cur, it.raw, done, ctx.today));
}

export async function roll(ctx: Pick<CardContext, "store" | "today">, it: PlanItem, keepTime: boolean) {
  await editItem(ctx, it, (b) => rollTo(b, ctx.today, keepTime));
}
