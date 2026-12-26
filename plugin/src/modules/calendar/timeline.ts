import { minutesToPixels } from "./layout";
import { toHm } from "../../blocks";
import { weekday } from "../../day";
import { md, type PlannerDeps } from "./timelineShared";
import { renderPending } from "./timelinePending";
import { fitKey, renderColumn } from "./timelineBlocks";
import { renderAllDay } from "./timelineAllDay";
import { placeScroll } from "./timelineScroll";

export type { PlannerDeps } from "./timelineShared";
export { pageScroller } from "./timelineScroll";

export function renderPlanner(el: HTMLElement, d: PlannerDeps) {
  const { ctx } = d;
  const wrap = el.createDiv({ cls: "lh-planner" + (d.days.length > 1 ? " is-week" : "") });
  // 触摸开始前就注册非 passive 监听；只拦截已经长按的触点，其余交给 WebView 滚动。
  wrap.addEventListener("touchmove", (e) => {
    if (e.cancelable && e.touches.length === 1 && (e.target as Element).closest(".is-touch-held")) e.preventDefault();
  }, { passive: false });
  if (d.days.length === 1) renderPending(wrap, d); // 周视图和月视图一样只看，不放待排

  // ---- 时间轴 ----
  const tl = wrap.createDiv({ cls: "lh-tl" });
  tl.style.setProperty("--days", String(d.days.length));
  tl.style.setProperty("--hour-height", `${minutesToPixels(60)}px`);
  const earlier = tl.createEl("button", { cls: "lh-tl-hint is-up", attr: { type: "button", hidden: "" } });
  const scroll = tl.createDiv({ cls: "lh-tl-scroll", attr: { role: "region", "aria-label": "全天时间轴", tabindex: "0" } });
  const later = tl.createEl("button", { cls: "lh-tl-hint is-down", attr: { type: "button", hidden: "" } });
  const sticky = scroll.createDiv({ cls: "lh-tl-sticky" });
  // 日视图顶部已有日期胶囊条，不再画单日表头；周视图保留 7 天表头
  if (d.days.length > 1) {
    const head = sticky.createDiv({ cls: "lh-tl-head" });
    head.createDiv({ cls: "lh-tl-corner" });
    for (const day of d.days) {
      const h = head.createDiv({ cls: "lh-tl-day" + (day === ctx.today ? " is-today" : "") });
      h.createSpan({ cls: "lh-meta", text: weekday(day) });
      h.createSpan({ cls: "lh-tl-date", text: +day.slice(8) === 1 ? md(day) : String(+day.slice(8)), attr: day === ctx.today ? { "aria-current": "date" } : {} });
    }
  }
  renderAllDay(sticky, d);
  const body = scroll.createDiv({ cls: "lh-tl-body" });
  const hours = body.createDiv({ cls: "lh-tl-hours" });
  for (let h = 0; h <= 24; h++) hours.createDiv({ cls: "lh-tl-hour lh-meta", text: toHm(h * 60) }).style.top = `${minutesToPixels(h * 60)}px`;
  const cols = body.createDiv({ cls: "lh-tl-cols" });
  const timed: { start: number; end: number; title: string; box: HTMLElement }[] = [];
  const marks = new Set<number>();
  const now = new Date();
  const nowMinute = now.getHours() * 60 + now.getMinutes();
  // 一格能左右错开几件要看列宽：先按现在的宽画，宽度变得排法不一样了（转屏、开关侧栏、刚放进页面）就地重画
  const week = d.days.length > 1;
  let drawn = "";
  const draw = () => {
    const width = (cols.clientWidth || 0) / d.days.length;
    drawn = fitKey(width, week);
    for (const day of d.days) renderColumn(cols, day, d, timed, marks, nowMinute, width);
  };
  draw();
  if (typeof ResizeObserver !== "undefined") {
    let mounted = false;
    const ro = new ResizeObserver(([entry]) => {
      if (!cols.isConnected) return void (mounted && ro.disconnect());
      mounted = true;
      const width = entry.contentRect.width / d.days.length;
      if (width > 0 && fitKey(width, week) !== drawn && !cols.querySelector(".is-dragging, .is-resizing")) {
        cols.empty();
        timed.length = 0;
        draw();
      }
    });
    ro.observe(cols);
  }
  for (const m of marks) {
    const mark = hours.createSpan({ cls: "lh-dot-mark", attr: { "aria-hidden": "true" } });
    mark.style.top = `${minutesToPixels(m)}px`;
  }
  placeScroll({ scroll, head: sticky, hours, earlier, later }, timed, d, d.days.includes(ctx.today) ? nowMinute : null);
}
