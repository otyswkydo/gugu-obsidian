import { checkboxMark, checkboxState, checkRow } from "../../ui/check";
import { isSheet, popup } from "../../ui/popup";
import { snapList } from "../../ui/snapWindow";
import { tooltip } from "../../ui/tooltip";
import { Notice, setIcon } from "obsidian";
import type { CalEvent } from "./caldav";
import { blocksOn, check, flipSize, unschedule, type PlanItem } from "./plan";
import { withIcon } from "../routines/engine";
import { planPopup } from "./eventUi";
import { moveTimedEvent } from "./evedit";
import { eventDays } from "./span";
import { beside, layoutBlocks, type Fold, type Place } from "./overlap";
import { plainText as plain, DAY_END, paintEv, eventDetail, eventsOn, firstOpenSlot, foldDots, minutesToPixels, SNAP, type RoutineDot } from "./layout";
import { toHm, toMin, type Span } from "../../blocks";
import { cnDate } from "../../day";
import { md, place, saveBlock, type PlannerDeps } from "./timelineShared";
import { takeOff } from "./timelineFly";
import { createOnBlank, dragify, keyboardPress, position, relayout, resize } from "./timelineDrag";

interface TimedBlock { start: number; end: number; title: string; event?: CalEvent; item?: PlanItem; dot?: RoutineDot }

/** 短于这么多分钟的时间块只画一行：勾、标题、时间（AUD-61：两行时勾在第二行，被块高度切掉） */
const COMPACT_BLOCK = 45;
/** 长过这么多分钟的（跨天的一段），名字跟着滚动停在看得见的地方 */
const LONG_BLOCK = 360;
/** 一格最多左右错开几件（cap）、每件至少多宽（min，窄过它名字一个字都写不下）；再多的收成「+N」。nest 和 calendar.css 的 --nest 一致 */
const BESIDE = { day: { cap: 6, min: 44, nest: 16 }, week: { cap: 3, min: 27, nest: 10 } };
/** 周视图一格窄过这么多：左右错开的事旁边，提醒并成一个「+N」，只占 TIGHT_LANE 宽（calendar.css 的 .is-tight） */
const TIGHT_COL = 154;
const TIGHT_LANE = 30;
/** 一格能左右错开几件：lane 是旁边提醒占的宽（几个收起来的至少 54，和 calendar.css 一致），depth 是往里缩了几层 */
function fits(width: number, week: boolean, lane: "none" | "dot" | "folded", depth: number) {
  const { cap, min, nest } = week ? BESIDE.week : BESIDE.day;
  if (!width) return cap;
  const taken = lane === "none" ? 0 : week && width < TIGHT_COL ? TIGHT_LANE : Math.min(94, Math.max(lane === "folded" ? 54 : 0, width * .28));
  return beside(width - taken - depth * nest, min, cap);
}
/** 列宽变了，排法会不会跟着变：前后一样就不用重画 */
export const fitKey = (width: number, week: boolean) =>
  [width > 0 && width < TIGHT_COL, ...(["none", "dot", "folded"] as const).flatMap((lane) => [0, 1, 2, 3, 4, 5].map((depth) => fits(width, week, lane, depth)))].join();

/** 画在「+N」浮层里的：点了先关这个浮层，编辑浮层贴着「+N」开；不能拖 */
interface Listed { anchor: HTMLElement; close: () => void }

/** 起止时间：放不下时先省掉结束 */
function paintTime(el: HTMLElement, text: string) {
  const [from, to] = text.split("–");
  el.empty();
  el.createSpan({ text: from });
  if (to) el.createSpan({ text: "–" + to });
}

/** 苹果日历事件：只读的只能点开看；可编辑的能拖、拖边改长短（短事件和时间块一样画一行：标题、时间、来源） */
function eventBox(col: HTMLElement, b: TimedBlock & { event: CalEvent }, day: string, d: PlannerDeps, detail: string, listed?: Listed) {
  const { start, end, title, event } = b;
  const timeLabel = (until: number) => until === end && event.start === event.end ? toHm(start) : `${toHm(start)}–${toHm(until)}`;
  const tm = `${toHm(start)}–${toHm(end)}`;
  const box = col.createDiv({ cls: "lh-busy kind-apple" + (end - start < COMPACT_BLOCK ? " is-compact" : "") + (event.lock ? " is-locked" : " is-editable") + (event.source === "subscription" ? " is-sub" : ""), attr: { "aria-label": `${tm} ${title}（${event.calendar}${event.lock ? "，只读" : ""}）`, role: "button", tabindex: "0" } });
  const words = box.createDiv({ cls: "lh-tl-text" });
  const heading = words.createDiv({ cls: "lh-busy-title" });
  heading.createSpan({ cls: "lh-busy-text", text: title });
  // 只读：Lucide 锁图标放在标题行最右
  if (event.lock) setIcon(heading.createSpan({ cls: "lh-cal-lock", attr: { "aria-hidden": "true" } }), "lock");
  const meta = words.createDiv({ cls: "lh-busy-meta" });
  const time = meta.createSpan({ cls: "lh-busy-time" });
  paintTime(time, timeLabel(end));
  if (d.days.length === 1 && event.calendar) meta.createSpan({ cls: "lh-busy-src", text: event.calendar });
  const open = (point?: { x: number; y: number }) => (listed?.close(), d.openEvent(listed?.anchor ?? box, event, listed ? undefined : point));
  keyboardPress(box, () => open());
  if (event.lock || listed) dragify(box, undefined, open, false, detail);
  else {
    // 跨天的事只有最后一段能拖底边：前面几段的底边是午夜，不是它的结束，一拖就把后面几天丢了
    if (day === eventDays(event).last) resize(box, start, end, (e) => (paintTime(time, timeLabel(e)), relayout(box, e - start < COMPACT_BLOCK)), (e) => void d.moveEvent(event, { start: event.start, end: `${day}T${toHm(e)}` }));
    dragify(box, (t) => {
      if (!t || t === "pending") return;
      const change = moveTimedEvent(event, t.day, t.min, day);
      if (change.start !== event.start || change.end !== event.end) void d.moveEvent(event, change);
    }, open, false, detail);
  }
  return box;
}

/** 自己的时间块：勾、标题、时间、大小和来源；能拖、拖边改长短，点开改时间或标做完 */
function blockBox(col: HTMLElement, b: TimedBlock & { item: PlanItem }, day: string, d: PlannerDeps, detail: string, listed?: Listed) {
  const { ctx } = d;
  const { start, end, title, item: it } = b;
  const tm = `${toHm(start)}–${toHm(end)}`;
  const rolledToday = it.block.rolled > 0 && day === ctx.today;
  const compact = end - start < COMPACT_BLOCK;
  const box = col.createDiv({ cls: "lh-blk " + (it.kind === "action" ? "kind-project" : "kind-todo") + (compact ? " is-compact" : "") + (it.done ? " is-done" : "") + (rolledToday ? " is-rolled" : ""), attr: { "data-key": it.key, "aria-label": `编辑时间：${title} ${tm}`, tabindex: "0" } });
  // 两行版式：第一行勾和标题，第二行左边时间（和单日的「顺延」、大小）、右边来源；短块排成一行
  const words = box.createDiv({ cls: "lh-tl-text" });
  const top = words.createDiv({ cls: "lh-blk-top" });
  const chk = top.createEl("button", { cls: "ls-check is-compact lh-blk-check", attr: { type: "button", role: "checkbox", "aria-label": title } });
  checkboxMark(chk);
  checkboxState(chk, it.done);
  top.createSpan({ cls: "lh-blk-title", text: title });
  const meta = words.createDiv({ cls: "lh-blk-meta" });
  const time = meta.createSpan({ cls: "lh-blk-time" });
  paintTime(time, tm);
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
    const flight = listed ? null : takeOff(box, it.key, "pending", at);
    try {
      await unschedule(ctx, it);
    } catch (err) {
      flight?.cancel();
      throw err;
    }
    d.sync(it, null);
    d.refresh();
    void flight?.land();
  };
  const open = (point?: { x: number; y: number }) => (listed?.close(), planPopup(listed?.anchor ?? box, {
    title, date: day, start: toHm(start), end: toHm(end), point: listed ? undefined : point,
    project: it.kind === "action" && it.label ? { name: it.label, open: () => void ctx.app.workspace.openLinkText(it.path, "") } : undefined,
    done: { value: state, toggle },
    unschedule: () => toPending(),
    save: (s, e) => saveBlock(d, it, day, s, e),
  }));
  keyboardPress(box, () => open());
  if (listed) {
    dragify(box, undefined, open, false, detail);
    return box;
  }
  resize(box, start, end, (e) => (paintTime(time, `${toHm(start)}–${toHm(e)}`), relayout(box, e - start < COMPACT_BLOCK)), (e) => {
    void saveBlock(d, it, day, start, e).catch((err) => {
      position(box, start, end);
      paintTime(time, tm);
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
function routineBlock(col: HTMLElement, b: TimedBlock & { dot: RoutineDot }, day: string, d: PlannerDeps, detail: string, listed?: Listed) {
  const { start, end, title, dot } = b;
  const tm = `${toHm(start)}–${toHm(end)}`;
  const compact = end - start < COMPACT_BLOCK;
  const box = col.createDiv({ cls: "lh-blk kind-todo is-routine" + (compact ? " is-compact" : "") + (dot.done ? " is-done" : "") + (dot.skipped ? " is-skipped" : ""), attr: { "aria-label": `${tm} ${title}${dot.skipped ? "（没做，点勾补上）" : ""}`, tabindex: "0" } });
  const words = box.createDiv({ cls: "lh-tl-text" });
  const top = words.createDiv({ cls: "lh-blk-top" });
  const chk = top.createEl("button", { cls: "ls-check is-compact lh-blk-check", attr: { type: "button", role: "checkbox", "aria-label": title } });
  checkboxMark(chk);
  checkboxState(chk, dot.done);
  top.createSpan({ cls: "lh-blk-title", text: title });
  const meta = words.createDiv({ cls: "lh-blk-meta" });
  paintTime(meta.createSpan({ cls: "lh-blk-time" }), tm);
  if (d.days.length === 1) meta.createSpan({ cls: "lh-blk-src", text: dot.habit ? "习惯" : "提醒" });
  const toggle = () => (listed?.close(), void tickRoutine(d, day, dot));
  chk.onclick = (e) => {
    e.stopPropagation();
    toggle();
  };
  keyboardPress(box, toggle);
  dragify(box, listed ? undefined : (t) => {
    if (t && t !== "pending") moveRoutine(d, dot, t.min);
  }, () => { if (!chk.offsetParent) toggle(); }, false, detail); // 块太窄，勾收起来了：点块就是打勾
  return box;
}

/** 固定时刻的例行：一条细线加右边一排胶囊，点胶囊打勾、拖动改时刻。写了起止时间的不在这里（routineBlock） */
function routineDots(col: HTMLElement, dots: RoutineDot[], day: string, d: PlannerDeps, marks: Set<number>, tight: (minute: number) => boolean) {
  const week = d.days.length > 1;
  const tick = (dot: RoutineDot) => tickRoutine(d, day, dot);
  const pillOf = (row: HTMLElement, dot: RoutineDot) => {
    const pill = row.createDiv({ cls: "lh-dot" + (dot.done ? " is-done" : "") + (dot.skipped ? " is-skipped" : ""), text: week && dot.icon ? dot.icon : withIcon(dot), attr: { role: "checkbox", "aria-checked": String(dot.done), "aria-label": `${dot.time} ${withIcon(dot)}`, tabindex: "0" } });
    tooltip(pill, [dot.name, `${day} ${dot.time}`, dot.done && "已完成"].filter(Boolean).join("\n"));
    const toggle = () => void tick(dot);
    keyboardPress(pill, toggle);
    dragify(pill, (t) => {
      if (t && t !== "pending") moveRoutine(d, dot, t.min);
    }, toggle, true);
  };
  const rows = new Map<number, RoutineDot[]>();
  for (const dot of dots) {
    if (dot.end) continue;
    const m = toMin(dot.time);
    if (!(m >= 0 && m < DAY_END)) continue;
    marks.add(m);
    const at = rows.get(m);
    if (at) at.push(dot);
    else rows.set(m, [dot]);
  }
  for (const [m, all] of rows) {
    const top = `${minutesToPixels(m)}px`;
    const line = col.createDiv({ cls: "lh-dot-line", attr: { "aria-hidden": "true" } });
    line.style.top = top;
    const row = col.createDiv({ cls: "lh-dot-row" });
    row.style.top = top;
    const crowded = tight(m);
    row.toggleClass("is-tight", crowded);
    const { shown, more } = crowded && all.length > 1 ? { shown: [], more: all.length } : week ? foldDots(all) : { shown: all, more: 0 };
    for (const dot of shown) pillOf(row, dot);
    if (more) moreDots(row, all, more, day, d);
  }
}

/** 收起来的提醒：「+2」点开列出这一刻的全部，在里面打勾；关上再重画 */
function moreDots(row: HTMLElement, all: RoutineDot[], more: number, day: string, d: PlannerDeps) {
  row.addClass("has-more");
  const when = `${cnDate(day)} ${all[0].time}`;
  const btn = row.createEl("button", { cls: "lh-dot lh-dot-more", text: `+${more}`, attr: { type: "button", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-label": `${when}${more < all.length ? "还" : ""}有 ${more} 个提醒` } });
  btn.onclick = () => {
    let changed = false;
    popup(btn, "lh-dot-pop", when, (body) => {
      body.createDiv({ cls: "lh-popup-title", text: when });
      const list = body.createDiv({ cls: "lh-dot-pop-list" });
      snapList(list, all, (parent, dot) => {
        // 没到那天的不能勾，只列名字
        if (day > d.ctx.today) return void parent.createDiv({ cls: "lh-item", text: withIcon(dot) });
        checkRow(parent, withIcon(dot), dot.done, async (done) => {
          await d.tickDot(dot.name, day, done);
          changed = true;
        });
      });
    }, { side: true, sheet: isSheet(), onClose: () => { if (changed) d.refresh(); } });
  };
}

/** 同一时刻挤不下的几件：收成一块「+N」，点开列出来，每件照样点开改、打勾 */
function foldBox(col: HTMLElement, fold: Fold<TimedBlock>, day: string, draw: (parent: HTMLElement, block: TimedBlock, listed?: Listed) => HTMLElement) {
  const when = `${cnDate(day)} ${toHm(fold.start)}`;
  const btn = col.createEl("button", { cls: "lh-tl-fold", text: `+${fold.blocks.length}`, attr: { type: "button", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-label": `${when}还有 ${fold.blocks.length} 件` } });
  btn.onclick = () => popup(btn, "lh-tl-fold-pop", when, (body, close) => {
    body.createDiv({ cls: "lh-popup-title", text: when });
    snapList(body.createDiv({ cls: "lh-tl-fold-list" }), fold.blocks, (parent, block) => void draw(parent, block, { anchor: btn, close: () => close(false) }));
  }, { side: true, sheet: isSheet() });
  return btn;
}

/** 一天一列：事件和时间块按重叠排版，例行让出右边一条 */
export function renderColumn(cols: HTMLElement, day: string, d: PlannerDeps, timed: { start: number; end: number; title: string; box: HTMLElement }[], marks: Set<number>, nowMinute: number, width: number) {
  const { ctx } = d;
  const dots = d.dots.get(day) ?? [];
  const col = cols.createDiv({ cls: "lh-tl-col" + (day === ctx.today ? " is-today" : "") + (dots.some((x) => !x.end) ? " has-routines" : ""), attr: { "data-day": day } });
  col.style.height = `${minutesToPixels(DAY_END)}px`;
  createOnBlank(col, day, d);
  const week = d.days.length > 1;
  const all: TimedBlock[] = [
    ...eventsOn(d.events, day).map(({ event, start, end }) => ({ start, end, title: event.title, event })),
    ...blocksOn(d.items, day).map((item) => ({ start: toMin(item.block.start!), end: toMin(item.block.end!), title: plain(item.text), item })),
    ...dots.filter((dot) => dot.end).map((dot) => ({ start: toMin(dot.time), end: toMin(dot.end!), title: withIcon(dot), dot })),
  ];
  const blocks = all.filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && (b.end > b.start || (b.event && b.end === b.start)));
  // 例行胶囊占右边一条：只让和它同一时段（前后 20 分钟）的块让开，其余块占满列宽（AUD-17、#108）；左右错开的一组一起让，不然会错位
  const dotMins = dots.filter((x) => !x.end).map((x) => toMin(x.time)).filter((m) => m >= 0);
  const nearDot = ({ start, end }: { start: number; end: number }) => dotMins.some((m) => m >= start - 20 && m <= end + 20);
  const tight = week && width > 0 && width < TIGHT_COL;
  const folded = week && dotMins.some((m) => dotMins.filter((x) => x === m).length > 2);
  const { places, folds } = layoutBlocks(blocks, (group, depth) => fits(width, week, !group.some(nearDot) ? "none" : folded ? "folded" : "dot", depth));
  const squeezed = new Set([
    ...[...places].filter(([b]) => nearDot(b)).map(([, p]) => p.group),
    ...folds.filter(nearDot).map((f) => f.place.group),
  ]);
  // 左右错开的几组：旁边的提醒在窄列里要并起来
  const parted = [...[...places].filter(([, p]) => p.from > 0 || p.to < 1).map(([b, p]) => ({ ...b, group: p.group })), ...folds.map((f) => ({ start: f.start, end: f.end, group: f.place.group }))];
  const partedGroups = new Set(parted.map((b) => b.group));
  const put = (box: HTMLElement, start: number, end: number, p: Place) => {
    position(box, start, end, end - start > LONG_BLOCK ? null : p.cover);
    box.toggleClass("is-long", end - start > LONG_BLOCK);
    box.toggleClass("is-beside-routine", squeezed.has(p.group));
    box.toggleClass("is-tight", tight && partedGroups.has(p.group));
    box.toggleClass("is-stacked", p.layer > 0);
    // 名字只有一格的一半、三分之一、更窄：列本身也窄时 calendar.css 收紧边距
    const share = p.text - p.from;
    if (share < .9) box.addClass(share > .4 ? "is-half" : share > .3 ? "is-third" : "is-sliver");
    for (const [name, value] of Object.entries({ from: p.from, to: p.to, text: p.text, depth: p.depth, layer: p.layer + 2 })) box.style.setProperty(`--${name}`, String(value));
  };
  const draw = (parent: HTMLElement, block: TimedBlock, listed?: Listed) => {
    const { start, end, title, event, item, dot } = block;
    const detail = event ? eventDetail(event) : [title, `${day} ${toHm(start)}–${toHm(end)}`, dot ? (dot.habit ? "习惯" : "提醒") : item?.label].filter(Boolean).join("\n");
    const box = event ? eventBox(parent, { ...block, event }, day, d, detail, listed) : dot ? routineBlock(parent, { ...block, dot }, day, d, detail, listed) : blockBox(parent, { ...block, item: item! }, day, d, detail, listed);
    tooltip(box, detail, false);
    paintEv(box, event ? event.color : dot ? (dot.habit ? "habit" : "reminder") : item?.color);
    return box;
  };
  for (const block of blocks) {
    const place = places.get(block);
    if (!place) continue;
    const { start, end, title } = block;
    const box = draw(col, block);
    put(box, start, end, place);
    timed.push({ start, end, title, box });
  }
  for (const fold of folds) {
    const box = foldBox(col, fold, day, draw);
    put(box, fold.start, fold.end, { ...fold.place, cover: null });
    for (const { start, end, title } of fold.blocks) timed.push({ start, end, title, box });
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
  routineDots(col, dots, day, d, marks, (m) => tight && parted.some((b) => m >= b.start - 20 && m <= b.end + 20));
  if (day === ctx.today) col.createDiv({ cls: "lh-tl-now" }).style.top = `${minutesToPixels(nowMinute)}px`;
}
