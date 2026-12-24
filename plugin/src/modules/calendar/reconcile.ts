import { Platform } from "obsidian";
import type { CardContext } from "../../cards";
import type { Store } from "../../store";
import { stateFor } from "../routines/service";
import { CalendarService } from "./service";
import { loadPlan, roll } from "./plan";
import { eventSpan } from "./layout";
import { addDays, isoWeek, weekDays } from "../../day";
import { planRollover, toMin, type Span } from "../../blocks";
import { calendarOf as svc } from "./account";

export async function exportCalendarWeeks(s: CalendarService, today: string) {
  // 只让电脑写周日程：手机、iPad 也连上时，几台设备同时写同一个文件会在 iCloud 里出冲突副本
  if (!Platform.isDesktopApp || !s.hasLiveSources) return;
  const days = weekDays(isoWeek(today));
  const events = await s.events(days[0], addDays(days[6], 7));
  await s.exportWeeks(today, events);
}

const reconciling = new WeakMap<Store, Promise<void>>();
const reconciledAt = new WeakMap<Store, number>();
/** 打开主页时的对账只是兜底（改时间块时已经即时写日历），成功后 10 分钟内不重复跑；
 *  每日顺延用 force：正在跑的那一轮读的是顺延前的计划，等它跑完再跑一轮 */
const RECONCILE_GAP = 10 * 60_000;
export async function reconcileCalendarBlocks(ctx: Pick<CardContext, "app" | "store" | "today" | "plugin">, { force = false } = {}): Promise<void> {
  if (!Platform.isDesktopApp || ctx.plugin.lock || !ctx.plugin.settings.writeAppleCal) return;
  const s = svc(ctx);
  if (!s.connected) return;
  let running = reconciling.get(ctx.store);
  if (running && !force) return running;
  const last = reconciledAt.get(ctx.store);
  if (!force && last !== undefined && Date.now() - last < RECONCILE_GAP) return;
  while ((running = reconciling.get(ctx.store))) await running.catch(() => {});
  const run = (async () => {
    const today = ctx.today;
    const to = addDays(today, 13);
    // 对账只同步项目行动和待办时间块，不涉及例行：不读例行文件
    const items = await loadPlan(ctx, null);
    const blocks = items
      .filter((i) => i.kind !== "routine" && i.block.date && i.block.start && i.block.end && i.block.date >= today && i.block.date <= to)
      .map((i) => ({ key: i.key, title: i.text, date: i.block.date!, start: i.block.start!, end: i.block.end! }));
    await s.reconcileBlocks(today, to, blocks);
    reconciledAt.set(ctx.store, Date.now());
  })().finally(() => reconciling.delete(ctx.store));
  reconciling.set(ctx.store, run);
  return run;
}

export async function rollCalendarBlocks(ctx: Pick<CardContext, "app" | "store" | "today" | "plugin">) {
  if (!Platform.isDesktopApp) return;
  const today = ctx.today;
  const rs = await stateFor(ctx, false);
  const items = await loadPlan(ctx, rs);
  const events = await svc(ctx).events(today, today);
  const busy: Span[] = events.filter((e) => !e.allDay && e.start.slice(0, 10) === today).map(eventSpan);
  for (const { block } of items) {
    if (block.date === today && block.start && block.end) busy.push([toMin(block.start), toMin(block.end)]);
  }
  const blocks = items.filter((i) => i.kind !== "routine").map((i) => ({ key: i.key, ...i.block, done: i.done }));
  for (const r of planRollover(blocks, today, busy)) {
    const it = items.find((i) => i.key === r.key)!;
    await roll(ctx, it, r.keepTime).catch((e) => console.error("[咕咕] 顺延", e));
  }
  await reconcileCalendarBlocks(ctx, { force: true }).catch((e) => console.error("[咕咕] 对账时间块", e));
}
