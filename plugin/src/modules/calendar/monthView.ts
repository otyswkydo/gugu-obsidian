import { disclosure } from "../../ui/disclosure";
import { snapList } from "../../ui/snapWindow";
import { dateGrid } from "../../ui/datePicker";
import { tooltip } from "../../ui/tooltip";
import { Notice, Platform, setIcon } from "obsidian";
import type { CardContext } from "../../cards";
import { mustBeLocal } from "../../store";
import { setDue, setScheduled } from "../projects/projfile";
import { setTodoDue } from "../todo/todofile";
import { isSheet, popup } from "../../ui/popup";
import { isMonthItem, type Item } from "./items";
import { pageScroller } from "./timeline";
import { stateFor } from "../routines/service";
import type { CalEvent } from "./caldav";
import { eventPopup } from "./eventUi";
import { shifted } from "./evedit";
import { coversDay, eventDays, layoutBars } from "./span";
import { evColor, eventDetail, monthDots, monthReminders } from "./layout";
import { addDays, weekday, isoWeek, weekDays, slashDate, cnDate } from "../../day";
import { calendarOf as svc } from "./account";
import { calendarPreference, openScheduleEditor, refreshEvents, type Data } from "./syncUi";

let monthNarrow: boolean | null = null; // 月视图上次量到的宽窄状态（≤ 560 为手机圆点模式）
let monthNarrowForHome: boolean | null = null;

const KIND_LABEL: Record<Item["kind"], string> = { 阶段开始: "开始", 阶段结束: "结束", 计划做: "", 截止: "截止", 待办: "" };

/** 换天：行动（计划做）改 ⏳，行动（截止）改 📅，待办改 📅。拖动和「换到哪天」都走这里（AUD-37） */
export function applyMoveDate(cur: string, it: Pick<Item, "kind" | "raw">, day: string): string {
  if (!it.raw) return cur;
  if (it.kind === "待办") return setTodoDue(cur, it.raw, day);
  if (it.kind === "截止") return setDue(cur, it.raw, day);
  return setScheduled(cur, it.raw, day);
}

let dragging: Item | null = null;
async function moveTo(ctx: CardContext, it: Item, day: string) {
  if (!it.raw || !day || day === it.date) return;
  try {
    await mustBeLocal(ctx.store, it.path, "文件尚未下载");
    await ctx.store.update(it.path, (cur) => {
      if (cur === null) throw new Error("找不到文件");
      return applyMoveDate(cur, it, day);
    });
    new Notice(`「${it.title}」换到 ${slashDate(day)} ${weekday(day)}`);
    ctx.refresh();
    ctx.refresh("todo");
    if (it.kind === "截止") ctx.refresh("projects");
  } catch (e) {
    new Notice("保存失败：" + (e as Error).message);
  }
}

/** 点一个小块：「换到哪天」，月历点一天就换过去 */
function pickDay(anchor: HTMLElement, ctx: CardContext, it: Item) {
  const hint = it.kind === "待办" ? "改到期日" : it.kind === "截止" ? "改截止日" : "改计划日期";
  let first: HTMLElement | null = null;
  popup(anchor, "lh-cal-pop", "换到哪天", (el, close) => {
    el.createDiv({ cls: "lh-popup-title", text: it.title });
    el.createDiv({ cls: "lh-meta", text: hint });
    first = dateGrid(el, { value: it.date, today: ctx.today, onPick: (d) => {
      close();
      if (d !== it.date) void moveTo(ctx, it, d);
    } });
  }, { sheet: isSheet(), get initialFocus() { return first; } });
}

/** 月视图点一天里空着的地方：今天从下一个整点起，别的日子 9 点起，一小时 */
function addOnDay(ctx: CardContext, day: string) {
  const hour = day === ctx.today ? Math.min(new Date().getHours() + 1, 22) : 9;
  const hm = (h: number) => `${String(h).padStart(2, "0")}:00`;
  openScheduleEditor(ctx, null, { date: day, start: hm(hour), end: hm(hour + 1) });
}

/** 月视图里拖动苹果日历的事件到另一天（勾了的日历里、不重复、不是邀请）：时间不变 */
let draggingEvent: CalEvent | null = null;
async function moveEventTo(ctx: CardContext, e: CalEvent, day: string) {
  if (day === e.start.slice(0, 10)) return;
  const to = shifted(e.start, e.end, e.allDay ? day : `${day}T${e.start.slice(11)}`);
  try {
    svc(ctx).queueEdit(e, to);
    new Notice(`「${e.title}」换到 ${slashDate(day)} ${weekday(day)}`);
  } catch (err) {
    new Notice((err as Error).message, 6000);
  }
  refreshEvents(ctx);
}

function dropZone(cell: HTMLElement, ctx: CardContext, day: string, isNarrow?: () => boolean, onNarrowClick?: () => void) {
  // 点空着的地方（不是点在某个小块上）：加一件事；窄屏点格子任何地方都是选中这一天
  cell.addEventListener("click", (e) => {
    if (isNarrow?.()) {
      onNarrowClick?.();
      return;
    }
    if ((e.target as HTMLElement).closest(".lh-chip, .lh-month-num, .lh-month-more, button, a, input, select, textarea")) return;
    addOnDay(ctx, day);
  });
  cell.addEventListener("dragover", (e) => {
    if (!dragging && !draggingEvent) return;
    e.preventDefault();
    cell.addClass("is-drop");
  });
  cell.addEventListener("dragleave", () => cell.removeClass("is-drop"));
  cell.addEventListener("drop", (e) => {
    cell.removeClass("is-drop");
    const ev = draggingEvent;
    draggingEvent = null;
    if (ev) {
      e.preventDefault();
      e.stopPropagation();
      void moveEventTo(ctx, ev, day);
      return;
    }
    const it = dragging;
    dragging = null;
    if (!it) return;
    e.preventDefault();
    e.stopPropagation();
    void moveTo(ctx, it, day);
  });
}

function itemChip(parent: HTMLElement, ctx: CardContext, it: Item, anchor?: HTMLElement) {
  const label = KIND_LABEL[it.kind];
  const text = label ? `${label}　${it.title}` : it.title;
  const c = parent.createDiv({ cls: `lh-chip is-${it.kind === "截止" ? "due" : it.kind === "待办" ? "todo" : it.raw ? "item" : "stage"}` + (it.done ? " is-done" : ""), attr: { "aria-label": text } });
  c.style.setProperty("--ev", evColor(it.color));
  c.createSpan({ cls: "lh-chip-text", text });
  tooltip(c, [text, it.date, it.kind, it.done ? "已完成" : ""].filter(Boolean).join("\n"));
  if (it.raw && !it.done) {
    c.setAttr("draggable", "true");
    c.setAttr("role", "button");
    c.setAttr("tabindex", "0");
    c.addClass("is-draggable");
    c.onclick = (e) => {
      e.stopPropagation();
      pickDay(anchor ?? c, ctx, it);
    };
    c.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") (e.preventDefault(), pickDay(anchor ?? c, ctx, it));
    };
    c.addEventListener("dragstart", (e) => {
      dragging = it;
      e.dataTransfer?.setData("text/plain", it.title);
    });
    c.addEventListener("dragend", () => (dragging = null));
  }
}
/** 苹果日历的一件事：点了看 / 改名 / 删；能改的能拖到别的天 */
function eventChip(parent: HTMLElement, ctx: CardContext, e: CalEvent, text: string, anchor?: HTMLElement) {
  const c = parent.createDiv({ cls: "lh-chip is-event" + (e.lock ? " is-locked" : " is-editable") + (e.source === "subscription" ? " is-sub" : ""), attr: { "aria-label": text + (e.source === "subscription" ? "（订阅，只读）" : e.lock ? "（只读）" : ""), role: "button", tabindex: "0" } });
  c.style.setProperty("--ev", evColor(e.color));
  c.createSpan({ cls: "lh-chip-text", text });
  if (e.lock) setIcon(c.createSpan({ cls: "lh-cal-lock", attr: { "aria-hidden": "true" } }), "lock");
  tooltip(c, eventDetail(e));
  const open = (ev: Event) => {
    ev.stopPropagation();
    eventPopup(anchor ?? c, e, svc(ctx), () => refreshEvents(ctx), calendarPreference(ctx), null);
  };
  c.onclick = open;
  c.onkeydown = (k) => (k.key === "Enter" || k.key === " ") && (k.preventDefault(), open(k));
  if (!e.lock) {
    c.setAttr("draggable", "true");
    c.addEventListener("dragstart", (d) => {
      draggingEvent = e;
      d.dataTransfer?.setData("text/plain", e.title);
    });
    c.addEventListener("dragend", () => (draggingEvent = null));
  }
}

/** 宽屏月视图跨天条（以及「+N」弹层里复用） */
function monthBar(parent: HTMLElement, ctx: CardContext, e: CalEvent, cls = "", anchor?: HTMLElement) {
  const bar = parent.createDiv({
    cls: "lh-month-bar" + (e.lock ? " is-locked" : " is-editable") + (e.source === "subscription" ? " is-sub" : "") + cls,
    attr: { "aria-label": e.title + (e.source === "subscription" ? "（订阅，只读）" : e.lock ? "（只读）" : ""), role: "button", tabindex: "0" },
  });
  bar.style.setProperty("--ev", evColor(e.color));
  bar.createSpan({ cls: "lh-month-bar-text", text: e.title });
  if (e.lock) setIcon(bar.createSpan({ cls: "lh-cal-lock", attr: { "aria-hidden": "true" } }), "lock");
  tooltip(bar, eventDetail(e));
  const open = (ev: Event) => {
    ev.stopPropagation();
    eventPopup(anchor ?? bar, e, svc(ctx), () => refreshEvents(ctx), calendarPreference(ctx), null);
  };
  bar.onclick = open;
  bar.onkeydown = (k) => (k.key === "Enter" || k.key === " ") && (k.preventDefault(), open(k));
  if (!e.lock) {
    bar.setAttr("draggable", "true");
    bar.addEventListener("dragstart", (d) => {
      draggingEvent = e;
      d.dataTransfer?.setData("text/plain", e.title);
    });
    bar.addEventListener("dragend", () => (draggingEvent = null));
  }
  return bar;
}

/** 电脑上整月一屏放下（同日、周视图）：页面要滑时把每周的格子压矮（最矮 72px），格子里放不下的条目收进「再显示 N 条」。
 *  手机、窄屏是圆点模式，本来就短，不管 */
function fitMonth(box: HTMLElement, grid: HTMLElement, cells: { cell: HTMLElement; slots: HTMLElement; count: number; drawSlots: (shown: number) => void }[]) {
  if (!box.isConnected || box.ownerDocument.body.hasClass("ls-compact")) return;
  const scroller = pageScroller(box);
  if (!scroller) return;
  const over = scroller.scrollHeight - scroller.clientHeight;
  if (over <= 0) return;
  const weeks = Array.from(grid.querySelectorAll<HTMLElement>(".lh-month-week"));
  if (!weeks.length) return;
  const total = weeks.reduce((sum, w) => sum + w.offsetHeight, 0);
  const h = Math.max(72, Math.floor((total - over) / weeks.length));
  grid.style.setProperty("--lh-month-day-h", `${h}px`);
  const chip = grid.querySelector<HTMLElement>(".lh-month-entries > :not(.lh-month-more)");
  if (!chip) return;
  const gap = parseFloat(getComputedStyle(chip.parentElement!).rowGap) || 0;
  const line = chip.offsetHeight + gap;
  for (const c of cells) {
    const top = c.slots.getBoundingClientRect().top - c.cell.getBoundingClientRect().top;
    const fit = Math.max(1, Math.floor((h - top - 4 + gap) / line));
    // 放得下的行数里，「再显示 N 条」自己也占一行
    if (c.count > fit) c.drawSlots(Math.max(0, fit - 1));
    else if (c.count > 3) c.drawSlots(c.count);
  }
}

export async function monthView(
  el: HTMLElement,
  ctx: CardContext,
  first: string,
  d: Data,
  nav: { anchor: string | null; setAnchor: (day: string) => void; openDay: (day: string) => void },
) {
  const month = first.slice(0, 7);
  const start = weekDays(isoWeek(first))[0];
  const routines = await stateFor(ctx, false, start).catch(() => null);
  const preferred = nav.anchor ?? ctx.today;
  let selected = preferred.slice(0, 7) === month ? preferred : first;
  const box = el.createDiv({ cls: "lh-month-box" });
  // 窄屏（≤ 560px，calendar.css @container）是圆点模式，.lh-month-entries 和 .lh-month-bars 都是 display: none，跳过创建
  const homeNarrow = Platform.isPhone || !!el.ownerDocument?.querySelector(".lh-home.is-narrow");
  if (monthNarrowForHome !== homeNarrow) {
    monthNarrowForHome = homeNarrow;
    monthNarrow = null;
  }
  const dotMode = monthNarrow ?? homeNarrow;
  let narrowNow = dotMode;
  const isNarrow = () => (box.clientWidth > 0 ? box.clientWidth <= 560 : narrowNow);
  if (typeof ResizeObserver !== "undefined") {
    let mounted = false;
    const ro = new ResizeObserver(([entry]) => {
      if (!box.isConnected) {
        if (mounted) ro.disconnect();
        return;
      }
      mounted = true;
      const w = entry.contentRect.width;
      if (w <= 0) return;
      const nextNarrow = w <= 560;
      narrowNow = nextNarrow;
      monthNarrow = nextNarrow;
      monthNarrowForHome = Platform.isPhone || !!box.ownerDocument?.querySelector(".lh-home.is-narrow");
      if (dotMode && !nextNarrow) {
        ro.disconnect();
        ctx.refresh();
      }
    });
    ro.observe(box);
  }
  const grid = box.createDiv({ cls: "lh-month" });
  for (const w of ["一", "二", "三", "四", "五", "六", "日"]) grid.createDiv({ cls: "lh-month-head lh-meta", text: w });
  interface MonthEntry {
    time: string;
    color: string;
    rank: number;
    multi?: boolean;
    draw: (parent: HTMLElement, anchor?: HTMLElement) => void;
  }
  const dayMap = new Map<string, { cell: HTMLElement; num: HTMLButtonElement; entries: MonthEntry[] }>();
  const cellFits: { cell: HTMLElement; slots: HTMLElement; count: number; drawSlots: (shown: number) => void }[] = [];
  const detail = box.createDiv({ cls: "lh-month-detail" });
  const renderDetail = (day: string) => {
    detail.empty();
    const entries = dayMap.get(day)?.entries ?? [];
    const head = detail.createDiv({ cls: "lh-month-detail-head" });
    head.createDiv({ cls: "lh-month-detail-title", text: `${cnDate(day)} ${weekday(day)}` });
    const actions = head.createDiv({ cls: "lh-month-detail-actions" });
    const dayBtn = actions.createEl("button", { cls: "ls-btn-text", text: "按日", attr: { type: "button" } });
    dayBtn.onclick = () => nav.openDay(day);
    const addBtn = actions.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": "加一件事" } });
    setIcon(addBtn, "plus");
    tooltip(addBtn, "加一件事");
    addBtn.onclick = () => addOnDay(ctx, day);
    const list = detail.createDiv({ cls: "lh-month-detail-list" });
    if (!entries.length) {
      list.createDiv({ cls: "ls-empty", text: "还没有日程" });
      return;
    }
    snapList(list, entries, (list, entry) => entry.draw(list));
  };
  const selectDay = (day: string) => {
    if (day === selected) return;
    const prev = dayMap.get(selected);
    prev?.cell.removeClass("is-selected");
    prev?.num.setAttr("aria-pressed", "false");
    selected = day;
    nav.setAnchor(day);
    const next = dayMap.get(day);
    next?.cell.addClass("is-selected");
    next?.num.setAttr("aria-pressed", "true");
    renderDetail(day);
  };
  // 单趟按天分桶，避免 42 天循环里每天重复 filter 全部事件和事项
  const allDates = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const gridFrom = allDates[0], gridTo = allDates[41];
  const multiEvents: CalEvent[] = [];
  const eventsByDay = new Map<string, { event: CalEvent; first: string; last: string; multi: boolean }[]>();
  for (const e of d.events) {
    const { first: f, last: l } = eventDays(e);
    const multi = f < l;
    if (multi) multiEvents.push(e);
    if (l < gridFrom || f > gridTo || f > l) continue;
    const lo = f < gridFrom ? gridFrom : f;
    const hi = l > gridTo ? gridTo : l;
    const rec = { event: e, first: f, last: l, multi };
    let cur = lo;
    while (true) {
      let bucket = eventsByDay.get(cur);
      if (!bucket) eventsByDay.set(cur, (bucket = []));
      bucket.push(rec);
      if (cur >= hi) break;
      cur = addDays(cur, 1);
    }
  }
  const itemsByDay = new Map<string, Item[]>();
  for (const it of d.items) {
    if (!isMonthItem(it) || it.date < gridFrom || it.date > gridTo) continue;
    let bucket = itemsByDay.get(it.date);
    if (!bucket) itemsByDay.set(it.date, (bucket = []));
    bucket.push(it);
  }
  for (let w = 0; w < 6; w++) {
    const weekDates = allDates.slice(w * 7, w * 7 + 7);
    const weekEl = grid.createDiv({ cls: "lh-month-week" });
    const barLayout = dotMode ? null : layoutBars(multiEvents, weekDates, eventDays, 2);
    const bars = barLayout?.bars ?? [];
    const hiddenDays = barLayout ? Object.entries(barLayout.hidden).filter(([, n]) => n > 0) : [];
    const barLanes = bars.length ? Math.max(...bars.map((b) => b.lane)) + 1 : 0;
    const barRows = barLanes + (hiddenDays.length ? 1 : 0);
    if (barRows > 0) weekEl.style.setProperty("--bar-rows", String(barRows));
    for (const day of weekDates) {
      const entries: MonthEntry[] = [
        ...(eventsByDay.get(day) ?? []).map(({ event: e, first: f, last: l, multi }) => {
          const time = multi || e.allDay ? "" : e.start.slice(11, 16);
          const label = multi ? `${slashDate(f)}–${slashDate(l)} ${e.title}` : time ? `${time} ${e.title}` : e.title;
          return { time, color: evColor(e.color), rank: 1, multi, draw: (parent: HTMLElement, anchor?: HTMLElement) => eventChip(parent, ctx, e, label, anchor) };
        }),
        ...(routines && !routines.error ? monthReminders(routines.routines, routines.records, day, ctx.today) : []).map(({ time, title, done, skipped }) => ({
          time,
          color: evColor("reminder"),
          rank: 3,
          draw: (parent: HTMLElement) => {
            const chip = parent.createDiv({ cls: "lh-chip is-reminder" + (done ? " is-done" : "") + (skipped ? " is-skipped" : "") });
            chip.createSpan({ cls: "lh-chip-text", text: time ? `${time} ${title}` : title });
            tooltip(chip, [title, time, done && "已完成", skipped && "未做"].filter(Boolean).join("\n"));
          },
        })),
        ...(itemsByDay.get(day) ?? []).map((it) => ({
          time: "",
          color: evColor(it.color),
          rank: it.kind === "截止" ? 0 : 2,
          draw: (parent: HTMLElement, anchor?: HTMLElement) => itemChip(parent, ctx, it, anchor),
        })),
      ].sort((a, b) => a.time.localeCompare(b.time));
      const isSel = day === selected;
      const cell = weekEl.createDiv({ cls: "lh-month-day" + (day.slice(0, 7) !== month ? " is-other" : "") + (day === ctx.today ? " is-today" : "") + (isSel ? " is-selected" : "") });
      const dateLabel = cnDate(day);
      const showDay = (button: HTMLButtonElement) => {
        const sheet = isSheet();
        popup(button, "lh-month-pop", dateLabel, (body, close) => {
          body.createDiv({ cls: "lh-popup-title", text: dateLabel });
          for (const entry of entries) entry.draw(body, button);
          if (!entries.length) body.createDiv({ cls: "lh-meta", text: "还没有日程" });
          body.createEl("button", { cls: "ls-btn-text", text: "加一件事", attr: { type: "button" } }).onclick = () => { close(false); addOnDay(ctx, day); };
        }, { sheet });
      };
      const num = cell.createEl("button", { cls: "lh-month-num", text: String(+day.slice(8)), attr: {
        type: "button", "aria-label": `${dateLabel}，${entries.length} 件事`, "aria-haspopup": "dialog", "aria-pressed": String(isSel),
      } });
      if (day === ctx.today) num.setAttr("aria-current", "date");
      num.onclick = (e) => {
        if (isNarrow()) {
          e.stopPropagation();
          selectDay(day);
          return;
        }
        showDay(num);
      };
      const dots = cell.createDiv({ cls: "lh-month-dots", attr: { "aria-hidden": "true" } });
      for (const color of monthDots(entries)) {
        const dot = dots.createSpan({ cls: "lh-month-dot" });
        dot.style.setProperty("--ev", color);
      }
      if (!dotMode) {
        const cellEntries = entries.filter((entry) => !entry.multi);
        const slots = cell.createDiv({ cls: "lh-month-entries" });
        // 先露 shown 条，其余「再显示 N 条」；电脑上整月放不下一屏时 fitMonth 按格子高度少露几条重画
        const drawSlots = (shown: number) => {
          slots.empty();
          cellEntries.slice(0, shown).forEach((entry) => entry.draw(slots));
          if (cellEntries.length <= shown) return;
          const more = slots.createDiv({ cls: "lh-month-more" });
          disclosure(more, cellEntries.length - shown, (inner) => {
            for (const entry of cellEntries.slice(shown)) entry.draw(inner);
          }, { fit: false });
        };
        drawSlots(3);
        cellFits.push({ cell, slots, count: cellEntries.length, drawSlots });
      }
      dayMap.set(day, { cell, num, entries });
      dropZone(cell, ctx, day, isNarrow, () => selectDay(day));
    }
    if (!dotMode && barRows > 0) {
      const barLayer = weekEl.createDiv({ cls: "lh-month-bars" });
      const shown = new Set<CalEvent>();
      for (const b of bars) {
        shown.add(b.item);
        const cont = (b.continuesBefore ? " is-cont-before" : "") + (b.continuesAfter ? " is-cont-after" : "");
        const bar = monthBar(barLayer, ctx, b.item, cont);
        bar.style.gridColumn = `${b.startCol + 1} / ${b.endCol + 2}`;
        bar.style.gridRow = String(b.lane + 1);
      }
      for (const [day, count] of hiddenDays) {
        const col = weekDates.indexOf(day);
        if (col < 0) continue;
        const more = barLayer.createEl("button", {
          cls: "ls-btn-text lh-month-bar-more",
          text: `+${count}`,
          attr: { type: "button", "aria-label": `${cnDate(day)}还有 ${count} 个多天日程` },
        });
        more.style.gridColumn = String(col + 1);
        more.style.gridRow = String(barLanes + 1);
        more.onclick = (e) => {
          e.stopPropagation();
          const concealed = multiEvents.filter((ev) => coversDay(ev, day) && !shown.has(ev));
          popup(more, "lh-allday-pop", cnDate(day), (body, close) => {
            body.createDiv({ cls: "lh-popup-title", text: cnDate(day) });
            const list = body.createDiv({ cls: "lh-allday-pop-list" });
            for (const ev of concealed) {
              const bar = monthBar(list, ctx, ev, "", more);
              const origClick = bar.onclick;
              bar.onclick = (ce) => { close(false); origClick?.call(bar, ce); };
            }
          }, { sheet: isSheet() });
        };
      }
    }
  }
  renderDetail(selected);
  if (!dotMode) window.requestAnimationFrame(() => fitMonth(box, grid, cellFits));
}
