import { Notice } from "obsidian";
import type { CardContext } from "../../cards";
import type { CalEvent } from "./caldav";
import { blocksOn, schedule, type PlanItem, type PlanSettings } from "./plan";
import { eventsOn, type RoutineDot } from "./layout";
import { nearestFree, sizeLen, toHm, toMin, type Span } from "../../blocks";

export const md = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;

export interface PlannerDeps {
  ctx: CardContext;
  dots: ReadonlyMap<string, RoutineDot[]>;
  tickDot(name: string, day: string, done: boolean): Promise<unknown>;
  moveDot(name: string, time: string): Promise<unknown>;
  days: string[];
  items: PlanItem[];
  events: CalEvent[];
  set: PlanSettings;
  refresh(): void;
  sync(it: PlanItem, day: string | null, start?: string, end?: string): void;
  openEvent(anchor: HTMLElement, e: CalEvent, point?: { x: number; y: number }): void;
  moveEvent(e: CalEvent, ch: { start: string; end: string }): Promise<void>;
  newAt(anchor: HTMLElement, day: string, range: Span, preview: (s: number, e: number) => void, point?: { x: number; y: number }): void;
  newRange(day: string, range: Span): void;
  /** 点空档新建的是什么：连了苹果日历是「日程」，没连是「待办」（和打开的弹窗标题对上） */
  newLabel: "日程" | "待办";
  scrollPosition: { top?: number; left?: number };
}

export const lenOf = (it: PlanItem, set: PlanSettings) =>
  it.block.start && it.block.end ? toMin(it.block.end) - toMin(it.block.start) : sizeLen(it.block.size, set.big, set.small);

export function busyOn(d: PlannerDeps, day: string, except?: PlanItem): Span[] {
  return [
    ...eventsOn(d.events, day).map(({ start, end }): Span => [start, end]),
    ...blocksOn(d.items, day).filter((b) => b !== except).map((b): Span => [toMin(b.block.start!), toMin(b.block.end!)]),
    ...(d.dots.get(day) ?? []).filter((x) => x.end).map((x): Span => [toMin(x.time), toMin(x.end!)]),
  ];
}

const PAST = "过去的日子不能排，只能排今天和以后";

export async function saveBlock(d: PlannerDeps, it: PlanItem, day: string, start: number, end: number) {
  if (day < d.ctx.today) throw new Error(PAST);
  await schedule(d.ctx, it, day, start, end - start);
  d.sync(it, day, toHm(start), toHm(end));
  d.refresh();
}

/** 排到离 want 最近的空档；排上了返回 true，没排上已经提示过 */
export async function place(d: PlannerDeps, it: PlanItem, day: string, want: number): Promise<boolean> {
  const fail = (text: string) => (new Notice(text), false);
  if (day < d.ctx.today) return fail(PAST);
  const len = lenOf(it, d.set);
  const start = nearestFree(busyOn(d, day, it), want, len);
  if (start === null) return fail(`${md(day)} 放不下 ${len} 分钟了`);
  try {
    await saveBlock(d, it, day, start, start + len);
    return true;
  } catch (e) {
    return fail("排期失败：" + (e as Error).message);
  }
}
