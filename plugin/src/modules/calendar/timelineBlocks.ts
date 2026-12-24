import { checkboxMark, checkboxState } from "../../ui/check";
import { tooltip } from "../../ui/tooltip";
import { Notice, setIcon } from "obsidian";
import type { CalEvent } from "./caldav";
import { blocksOn, check, flipSize, unschedule, type PlanItem } from "./plan";
import { withIcon } from "../routines/engine";
import { planPopup } from "./eventUi";
import { moveTimedEvent } from "./evedit";
import { plainText as plain, DAY_END, evColor, eventDetail, eventsOn, firstOpenSlot, layoutBlocks, minutesToPixels, SNAP, type RoutineDot } from "./layout";
import { toHm, toMin, type Span } from "../../blocks";
import { md, place, saveBlock, type PlannerDeps } from "./timelineShared";
import { takeOff } from "./timelineFly";
import { createOnBlank, dragify, keyboardPress, position, relayout, resize } from "./timelineDrag";

interface TimedBlock { start: number; end: number; title: string; event?: CalEvent; item?: PlanItem; dot?: RoutineDot }

/** 短于这么多分钟的时间块只画一行：勾、标题、时间（AUD-61：两行时勾在第二行，被块高度切掉） */
const COMPACT_BLOCK = 45;

/** 苹果日历事件：只读的只能点开看；可编辑的能拖、拖边改长短（短事件和时间块一样画一行：标题、时间、来源） */
function eventBox(col: HTMLElement, b: TimedBlock & { event: CalEvent }, day: string, d: PlannerDeps, detail: string) {
  const { start, end, title, event } = b;
  const timeLabel = (until: number) => until === end && event.start === event.end ? toHm(start) : `${toHm(start)}–${toHm(until)}`;
  const tm = `${toHm(start)}–${toHm(end)}`;
  const box = col.createDiv({ cls: "lh-busy kind-apple" + (end - start < COMPACT_BLOCK ? " is-compact" : "") + (event.lock ? " is-locked" : " is-editable") + (event.source === "subscription" ? " is-sub" : ""), attr: { "aria-label": `${tm} ${title}（${event.calendar}${event.lock ? "，只读" : ""}）`, role: "button", tabindex: "0" } });
  const heading = box.createDiv({ cls: "lh-busy-title" });
  heading.createSpan({ cls: "lh-busy-text", text: title });
  // 只读：Lucide 锁图标放在标题行最右
  if (event.lock) setIcon(heading.createSpan({ cls: "lh-cal-lock", attr: { "aria-hidden": "true" } }), "lock");
  const meta = box.createDiv({ cls: "lh-busy-meta" });
  const time = meta.createSpan({ cls: "lh-busy-time", text: timeLabel(end) });
  if (d.days.length === 1 && event.calendar) meta.createSpan({ cls: "lh-busy-src", text: event.calendar });
  const open = (point?: { x: number; y: number }) => d.openEvent(box, event, point);
  keyboardPress(box, () => open());
  if (event.lock) dragify(box, undefined, open, false, detail);
  else {
    resize(box, start, end, (e) => (time.setText(timeLabel(e)), relayout(box, e - start < COMPACT_BLOCK)), (e) => void d.moveEvent(event, { start: event.start, end: `${day}T${toHm(e)}` }));
    dragify(box, (t) => {
      if (!t || t === "pending") return;
      const change = moveTimedEvent(event, t.day, t.min);
      if (change.start !== event.start || change.end !== event.end) void d.moveEvent(event, change);
    }, open, false, detail);
  }
  return box;
}

/** 自己的时间块：勾、标题、时间、大小和来源；能拖、拖边改长短，点开改时间或标做完 */
function blockBox(col: HTMLElement, b: TimedBlock & { item: PlanItem }, day: string, d: PlannerDeps, detail: string) {
  const { ctx } = d;
  const { start, end, title, item: it } = b;
  const tm = `${toHm(start)}–${toHm(end)}`;
  const rolledToday = it.block.rolled > 0 && day === ctx.today;
  const compact = end - start < COMPACT_BLOCK;
  const box = col.createDiv({ cls: "lh-blk " + (it.kind === "action" ? "kind-project" : "kind-todo") + (compact ? " is-compact" : "") + (it.done ? " is-done" : "") + (rolledToday ? " is-rolled" : ""), attr: { "data-key": it.key, "aria-label": `编辑时间：${title} ${tm}`, tabindex: "0" } });
  // 两行版式：第一行勾和标题，第二行左边时间（和单日的「顺延」、大小）、右边来源；短块排成一行
  const top = box.createDiv({ cls: "lh-blk-top" });
  const chk = top.createEl("button", { cls: "ls-check is-compact lh-blk-check", attr: { type: "button", role: "checkbox", "aria-label": title } });
  checkboxMark(chk);
  checkboxState(chk, it.done);
  top.createSpan({ cls: "lh-blk-title", text: title });
  const meta = box.createDiv({ cls: "lh-blk-meta" });
  const time = meta.createSpan({ cls: "lh-blk-time", text: tm });
  // 周视图一列很窄：「顺延」、大小和来源不放（AUD-65），点开浮层能改
  if (d.days.length === 1) {
    if (rolledToday) meta.createSpan({ cls: "lh-blk-roll", text: "顺延" });
    const size = meta.createEl("button", { cls: "lh-blk-size", text: it.block.size, attr: { type: "button", "aria-label": `大小：${it.block.size}（点一下换）` } });
    size.onclick = () => void flipSize(ctx, it, d.set).then(() => d.refresh()).catch(change);
    if (it.label) meta.createSpan({ cls: "lh-blk-src", text: it.label });
  }
  function change(err: Error) {
    return new Notice("保存失败：" + err.message);
  }
  let state = it.done;
  const paintCheck = () => {
    box.toggleClass("is-done", state);
    checkboxState(chk, state);
  };
  const toggle = async () => {
    state = !state;
    paintCheck();
    try {
      await check(ctx, it, state);
    } catch (err) {
      state = !state;
      paintCheck();
      change(err as Error);
    }
  };
  chk.onclick = () => void toggle();
  /** 从时间轴上拿下来：只去掉时间，这件事回到待排（拖到待排、浮层「移回待排」共用） */
  const toPending = async (at?: DOMRect) => {
    const flight = takeOff(box, it.key, "pending", at);
    try {
      await unschedule(ctx, it);
    } catch (err) {
      flight.cancel();
      throw err;
    }
    d.sync(it, null);
    d.refresh();
    void flight.land();
  };
  const open = (point?: { x: number; y: number }) => planPopup(box, {
    title, date: day, start: toHm(start), end: toHm(end), point,
    project: it.kind === "action" && it.label ? { name: it.label, open: () => void ctx.app.workspace.openLinkText(it.path, "") } : undefined,
    done: { value: state, toggle },
    unschedule: () => toPending(),
    save: (s, e) => saveBlock(d, it, day, s, e),
  });
  keyboardPress(box, () => open());
  resize(box, start, end, (e) => (time.setText(`${toHm(start)}–${toHm(e)}`), relayout(box, e - start < COMPACT_BLOCK)), (e) => {
    void saveBlock(d, it, day, start, e).catch((err) => {
      position(box, start, end);
      time.setText(tm);
      relayout(box, compact);
      change(err as Error);
    });
  });
  dragify(box, (t, at) => {
    if (t === "pending") void toPending(at).catch(change);
    else if (t) void place(d, it, t.day, t.min);
  }, open, false, detail);
  return box;
}

/** 例行打勾 / 取消：没到那天的不能勾 */
async function tickRoutine(d: PlannerDeps, day: string, dot: RoutineDot) {
  if (day > d.ctx.today) return new Notice(`${md(day)} ${dot.time} ${dot.name}，到当天可打勾`);
  try {
    await d.tickDot(dot.name, day, !dot.done);
    d.refresh();
  } catch (err) {
    new Notice("保存失败：" + (err as Error).message);
  }
}

/** 例行挪到 min 开始：改例行表里的时间（有结束的长短不变） */
function moveRoutine(d: PlannerDeps, dot: RoutineDot, min: number) {
  const time = toHm(Math.min(min, DAY_END - SNAP));
  if (time !== dot.time) void d.moveDot(dot.name, time).then(() => d.refresh()).catch((err) => new Notice("保存失败：" + (err as Error).message));
}

/** 写了起止时间的例行：带勾的时间块。点勾完成；拖动改例行表里的时间（以后每次都是这个时间） */
function routineBlock(col: HTMLElement, b: TimedBlock & { dot: RoutineDot }, day: string, d: PlannerDeps, detail: string) {
  const { start, end, title, dot } = b;
  const tm = `${toHm(start)}–${toHm(end)}`;
  const compact = end - start < COMPACT_BLOCK;
  const box = col.createDiv({ cls: "lh-blk kind-todo is-routine" + (compact ? " is-compact" : "") + (dot.done ? " is-done" : "") + (dot.skipped ? " is-skipped" : ""), attr: { "aria-label": `${tm} ${title}${dot.skipped ? "（没做，点勾补上）" : ""}`, tabindex: "0" } });
  const top = box.createDiv({ cls: "lh-blk-top" });
  const chk = top.createEl("button", { cls: "ls-check is-compact lh-blk-check", attr: { type: "button", role: "checkbox", "aria-label": title } });
  checkboxMark(chk);
  checkboxState(chk, dot.done);
  top.createSpan({ cls: "lh-blk-title", text: title });
  const meta = box.createDiv({ cls: "lh-blk-meta" });
  meta.createSpan({ cls: "lh-blk-time", text: tm });
  if (d.days.length === 1) meta.createSpan({ cls: "lh-blk-src", text: dot.habit ? "习惯" : "提醒" });
  const toggle = () => void tickRoutine(d, day, dot);
  chk.onclick = (e) => {
    e.stopPropagation();
    toggle();
  };
  keyboardPress(box, toggle);
  dragify(box, (t) => {
    if (t && t !== "pending") moveRoutine(d, dot, t.min);
  }, undefined, false, detail);
  return box;
}

/** 固定时刻的例行：一条细线加右边一排胶囊，点胶囊打勾、拖动改时刻。写了起止时间的不在这里（routineBlock） */
function routineDots(col: HTMLElement, dots: RoutineDot[], day: string, d: PlannerDeps, marks: Set<number>) {
  const week = d.days.length > 1;
  const tick = (dot: RoutineDot) => tickRoutine(d, day, dot);
  const rows = new Map<number, HTMLElement>();
  for (const dot of dots) {
    if (dot.end) continue;
    const m = toMin(dot.time);
    if (!(m >= 0 && m < DAY_END)) continue;
    marks.add(m);
    let row = rows.get(m);
    if (!row) {
      const top = `${minutesToPixels(m)}px`;
      const line = col.createDiv({ cls: "lh-dot-line", attr: { "aria-hidden": "true" } });
      line.style.top = top;
      row = col.createDiv({ cls: "lh-dot-row" });
      row.style.top = top;
      rows.set(m, row);
    }
    const pill = row.createDiv({ cls: "lh-dot" + (dot.done ? " is-done" : "") + (dot.skipped ? " is-skipped" : ""), text: week && dot.icon ? dot.icon : withIcon(dot), attr: { role: "checkbox", "aria-checked": String(dot.done), "aria-label": `${dot.time} ${withIcon(dot)}`, tabindex: "0" } });
    tooltip(pill, [dot.name, `${day} ${dot.time}`, dot.done && "已完成"].filter(Boolean).join("\n"));
    const toggle = () => void tick(dot);
    keyboardPress(pill, toggle);
    dragify(pill, (t) => {
      if (t && t !== "pending") moveRoutine(d, dot, t.min);
    }, toggle, true);
  }
}

/** 一天一列：事件和时间块按重叠排版，例行让出右边一条 */
export function renderColumn(cols: HTMLElement, day: string, d: PlannerDeps, timed: { start: number; end: number; title: string; box: HTMLElement }[], marks: Set<number>, nowMinute: number) {
  const { ctx } = d;
  const dots = d.dots.get(day) ?? [];
  const col = cols.createDiv({ cls: "lh-tl-col" + (day === ctx.today ? " is-today" : "") + (dots.some((x) => !x.end) ? " has-routines" : ""), attr: { "data-day": day } });
  col.style.height = `${minutesToPixels(DAY_END)}px`;
  createOnBlank(col, day, d);
  const all: TimedBlock[] = [
    ...eventsOn(d.events, day).map(({ event, start, end }) => ({ start, end, title: event.title, event })),
    ...blocksOn(d.items, day).map((item) => ({ start: toMin(item.block.start!), end: toMin(item.block.end!), title: plain(item.text), item })),
    ...dots.filter((dot) => dot.end).map((dot) => ({ start: toMin(dot.time), end: toMin(dot.end!), title: withIcon(dot), dot })),
  ];
  const blocks = all.filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && (b.end > b.start || (b.event && b.end === b.start)));
  const placements = layoutBlocks(blocks, d.days.length > 1);
  // 例行胶囊占右边一条：只让和它同一时段（前后 20 分钟）的块让开，其余块占满列宽（AUD-17、#108）
  const dotMins = dots.filter((x) => !x.end).map((x) => toMin(x.time)).filter((m) => m >= 0);
  for (const block of blocks) {
    const { start, end, title, event, item, dot } = block;
    const detail = event ? eventDetail(event) : [title, `${day} ${toHm(start)}–${toHm(end)}`, dot ? (dot.habit ? "习惯" : "提醒") : item?.label].filter(Boolean).join("\n");
    const box = event ? eventBox(col, { ...block, event }, day, d, detail) : dot ? routineBlock(col, { ...block, dot }, day, d, detail) : blockBox(col, { ...block, item: item! }, day, d, detail);
    tooltip(box, detail, false);
    box.style.setProperty("--ev", evColor(event ? event.color : dot ? (dot.habit ? "habit" : "reminder") : item?.color));
    position(box, start, end);
    box.toggleClass("is-beside-routine", dotMins.some((m) => m >= start - 20 && m <= end + 20));
    const { left, width, layer } = placements.get(block)!;
    box.style.setProperty("--block-start", `${left / 100}`);
    box.style.setProperty("--block-end", `${1 - (left + width) / 100}`);
    box.style.zIndex = String(layer + 2);
    timed.push({ start, end, title, box });
  }
  // 虚线空档（只在日视图，今天和以后）：不进 timed、不进忙碌时段，不挡住拖动放置
  if (d.days.length === 1 && day >= ctx.today) {
    const slot = firstOpenSlot(
      blocks.map((b): Span => [b.start, b.end]),
      day === ctx.today ? nowMinute : null,
    );
    if (slot) {
      const btn = col.createEl("button", {
        cls: "lh-open-slot",
        attr: { type: "button", "aria-label": `加${d.newLabel} ${toHm(slot[0])}–${toHm(slot[1])}` },
      });
      setIcon(btn.createSpan({ cls: "lh-open-slot-icon", attr: { "aria-hidden": "true" } }), "plus");
      btn.createSpan({ text: d.newLabel });
      position(btn, slot[0], slot[1]);
      btn.toggleClass("is-beside-routine", dotMins.some((m) => m >= slot[0] - 20 && m <= slot[1] + 20));
      btn.onclick = (e) => {
        e.stopPropagation();
        d.newRange(day, slot);
      };
    }
  }
  routineDots(col, dots, day, d, marks);
  if (day === ctx.today) col.createDiv({ cls: "lh-tl-now" }).style.top = `${minutesToPixels(nowMinute)}px`;
}
