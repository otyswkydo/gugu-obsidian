import { snapWindow } from "../../ui/snapWindow";
import { tooltip } from "../../ui/tooltip";
import { setIcon } from "obsidian";
import type { CardContext } from "../../cards";
import { check, loadPlan, routinesForEdit } from "./plan";
import { stateFor } from "../routines/service";
import { todoNote } from "../todo";
import { pillView, routineRowsToday, routineDotsOn, rowPhase, scheduleEvents, todayRows, type TodayRow } from "./layout";
import { checkBox } from "../../ui/check";
import { rememberScheduleEvents } from "../../today";
import { toHm } from "../../blocks";
import { load, openScheduleEditor } from "./syncUi";

/** 今天 · 日程：今天有几点的事（苹果日历、项目行动、待办、习惯、提醒），按时间排，和日历的今天同一批 */
export async function todayCard(el: HTMLElement, ctx: CardContext) {
  const d = await load(ctx, ctx.today, ctx.today);
  // 日程里的苹果日历事件变了（第一次读到、日历有改动）：提醒、待办、项目卡重画，去掉日程里已有的同名事（AUD-13）
  // 项目卡不参与去重，不用跟着重画
  if (rememberScheduleEvents(ctx.store, ctx.today, scheduleEvents(d.events, ctx.today).map((e) => e.title)))
    for (const id of ["routines-today", "todo"]) ctx.refresh(id);
  const rs = await stateFor(ctx, false).catch(() => null);
  const routines = !rs || rs.error ? [] : routineRowsToday(routineDotsOn(rs.routines, rs.records, ctx.today, ctx.today));
  const all = todayRows(d.events, await loadPlan(ctx, rs).catch(() => []), routines, ctx.today);
  if (!all.length) return;
  ctx.action("pencil", "编辑日程", (btn) => openScheduleEditor(ctx, btn));
  // 一行：左边时间，右边一张浅底小卡（勾选圈、标题、胶囊）；放进定高的吸附小窗
  const list = snapWindow(el, "today-time", 220).content;
  list.addClass("lh-today-time");
  const timed: { row: HTMLElement; time: HTMLElement; r: TodayRow }[] = [];
  all.forEach((r) => {
    const row = list.createDiv({ cls: "lh-tt-row" });
    // 多天的「第 2/5 天」写在「全天」下面
    const [first, ...rest] = r.time.split(" ");
    const time = row.createDiv({ cls: "lh-tt-time", text: first });
    if (rest.length) time.createDiv({ cls: "lh-tt-nth", text: rest.join(" ") });
    const card = row.createDiv({ cls: "lh-tt" });
    tooltip(card, [r.title, r.end && r.end !== "24:00" ? `${r.time}–${r.end}` : r.time, r.pill].filter(Boolean).join("\n"));
    // 自己的时间块、习惯和提醒能直接打勾；苹果日历的日程画日历图标，改不了的画锁
    const { item, routine } = r;
    const v = pillView(r);
    if (item?.kind === "routine" || routine) checkBox(card, r.title, !!r.done, async (done) => {
      if (item) await check(ctx, item, done);
      else await (await routinesForEdit(ctx)).setDone(routine!, ctx.today, done, ctx.today);
      ctx.refresh("routines-habits"); // 习惯卡是同一件事，跟着亮
    });
    else if (item) checkBox(card, r.title, !!r.done, (done) => check(ctx, item, done));
    else setIcon(card.createSpan({ cls: "lh-tt-icon", attr: { "aria-hidden": "true" } }), v.icon ?? "calendar");
    card.createSpan({ cls: "lh-tt-title", text: r.title });
    const pill = card.createSpan({ cls: "ls-tag lh-pill" + (r.locked ? " ls-tag-outline" : "") });
    pill.createSpan({ text: v.text });
    if (v.aria) pill.setAttr("aria-label", v.aria);
    if (item?.kind === "todo") todoNote(card, ctx, { raw: item.raw, text: item.text, note: item.note ?? "" });
    timed.push({ row, time, r });
  });
  // 正在进行的、过去的跟着钟点变；卡片重画后旧的一份自己停
  const mark = () => {
    const d = new Date(), now = toHm(d.getHours() * 60 + d.getMinutes());
    for (const { row, time, r } of timed) {
      const phase = rowPhase(r, now);
      row.toggleClass("is-now", phase === "now");
      row.toggleClass("is-past", phase === "past" && r.done === undefined); // 能打勾的没勾就还没做完，不淡
      if (phase === "now") time.setAttribute("aria-label", `${r.time}，正在进行`);
      else time.removeAttribute("aria-label");
    }
  };
  mark();
  const tick = window.setInterval(() => (list.isConnected ? mark() : window.clearInterval(tick)), 30_000);
}
