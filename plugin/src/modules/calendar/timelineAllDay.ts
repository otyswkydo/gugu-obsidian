import { isSheet, popup } from "../../ui/popup";
import { tooltip } from "../../ui/tooltip";
import { setIcon } from "obsidian";
import type { CalEvent } from "./caldav";
import { paintEv, eventDetail } from "./layout";
import { coversDay, eventDays, isMultiDay, layoutBars } from "./span";
import { cnDate } from "../../day";
import type { PlannerDeps } from "./timelineShared";
import { keyboardPress } from "./timelineDrag";

/** 全天条里的一根条（日 / 周视图顶部，以及「+N」弹层里复用） */
function allDayBar(parent: HTMLElement, e: CalEvent, onOpen: (el: HTMLElement, point?: { x: number; y: number }) => void, cls = "") {
  const bar = parent.createDiv({
    cls: "lh-allday-bar" + (e.source === "subscription" ? " is-sub" : "") + cls,
    attr: { "aria-label": `${e.title}（${e.calendar}${e.lock ? "，只读" : ""}）`, role: "button", tabindex: "0" },
  });
  paintEv(bar, e.color);
  bar.createSpan({ cls: "lh-allday-text", text: e.title });
  if (e.lock) setIcon(bar.createSpan({ cls: "lh-cal-lock", attr: { "aria-hidden": "true" } }), "lock");
  tooltip(bar, eventDetail(e));
  // 鼠标和手指点（detail 是点了几下）；键盘和读屏触发的点击是 0，归 keyboardPress
  bar.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (ev.detail) onOpen(bar, { x: ev.clientX, y: ev.clientY });
  });
  keyboardPress(bar, () => onOpen(bar));
  return bar;
}

/** 顶部「全天」条：放全天事件和跨天定时事件，最多 2 层，超出显示「+N」；没有时不出现 */
export function renderAllDay(sticky: HTMLElement, d: PlannerDeps) {
  const allDay = d.events.filter((e) => e.allDay || isMultiDay(e));
  const { bars, hidden } = layoutBars(allDay, d.days, eventDays, 2);
  const hiddenDays = Object.entries(hidden).filter(([, n]) => n > 0);
  if (!bars.length && !hiddenDays.length) return;
  const row = sticky.createDiv({ cls: "lh-tl-allday" });
  row.createDiv({ cls: "lh-tl-allday-label lh-meta", text: "全天" });
  const grid = row.createDiv({ cls: "lh-tl-allday-grid" });
  const shown = new Set<CalEvent>();
  for (const b of bars) {
    shown.add(b.item);
    const cont = (b.continuesBefore ? " is-cont-before" : "") + (b.continuesAfter ? " is-cont-after" : "");
    const el = allDayBar(grid, b.item, (anchor, point) => d.openEvent(anchor, b.item, point), cont);
    el.style.gridColumn = `${b.startCol + 1} / ${b.endCol + 2}`;
    el.style.gridRow = String(b.lane + 1);
  }
  const moreRow = (bars.length ? Math.max(...bars.map((b) => b.lane)) + 1 : 0) + 1;
  for (const [day, count] of hiddenDays) {
    const col = d.days.indexOf(day);
    if (col < 0) continue;
    const more = grid.createEl("button", {
      cls: "ls-btn-text lh-allday-more",
      text: `+${count}`,
      attr: { type: "button", "aria-label": `${cnDate(day)}还有 ${count} 个全天日程` },
    });
    more.style.gridColumn = String(col + 1);
    more.style.gridRow = String(moreRow);
    more.onclick = () => {
      const concealed = allDay.filter((e) => coversDay(e, day) && !shown.has(e));
      popup(more, "lh-allday-pop", cnDate(day), (body, close) => {
        body.createDiv({ cls: "lh-popup-title", text: cnDate(day) });
        const list = body.createDiv({ cls: "lh-allday-pop-list" });
        for (const e of concealed) {
          allDayBar(list, e, () => {
            close(false);
            d.openEvent(more, e);
          });
        }
      }, { sheet: isSheet() });
    };
  }
}
