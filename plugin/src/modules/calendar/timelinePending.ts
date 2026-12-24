import { tooltip } from "../../ui/tooltip";
import { Notice, setIcon } from "obsidian";
import { pending, type PlanItem } from "./plan";
import { evColor, plainText as plain } from "./layout";
import { nextFree } from "../../blocks";
import { dropClaimed } from "../../today";
import { busyOn, lenOf, md, place, type PlannerDeps } from "./timelineShared";
import { dragify } from "./timelineDrag";
import { takeOff } from "./timelineFly";

/** 待排（只在日视图）：昨天没做完的在前，不折叠。宽屏放在时间轴左边一栏，和时间轴一样高、超出上下滑；
 *  窄屏在时间轴上面占三分之一屏（fitToView 定高），行放进一个上下滑、停下吸到行顶的小窗（同工作台项目卡）；长条目截成两行，点了看全文 */
export function renderPending(wrap: HTMLElement, d: PlannerDeps) {
  const { ctx } = d;
  const pend = wrap.createDiv({ cls: "lh-pending" });
  // 和今天页同一条规矩：当天日历里已经有同名事件的，不再进待排（AUD-13）
  const eventTitles = d.events.filter((e) => e.start.slice(0, 10) === d.days[0]).map((e) => e.title);
  const list = dropClaimed(pending(d.items, ctx.today, d.days[0]).filter((it) => it.kind !== "routine" || d.days.includes(ctx.today)), (it) => it.text, eventTitles);
  const rolled = list.filter((i) => i.block.rolled > 0);
  const rest = list.filter((i) => !i.block.rolled);
  const head = pend.createDiv({ cls: "lh-pending-head" });
  head.createDiv({ cls: "lh-label", text: `待排 · ${list.length}` });
  if (!list.length) return void pend.createDiv({ cls: "lh-empty", text: "今天没有待排的事" });
  const rows = pend.createDiv({ cls: "lh-pending-list" });
  const edge = () => {
    rows.toggleClass("has-more", rows.scrollTop + rows.clientHeight < rows.scrollHeight - 1);
    rows.toggleClass("has-prev", rows.scrollTop > 1);
  };
  rows.addEventListener("scroll", edge, { passive: true });
  new ResizeObserver(edge).observe(rows);
  const group = (title: string, xs: PlanItem[]) => {
    if (!xs.length) return;
    if (title) rows.createDiv({ cls: "lh-pending-group", text: title });
    for (const it of xs) pendingRow(rows, it, d);
  };
  group(rolled.length ? "昨天没做完" : "", rolled);
  group(rolled.length ? (d.days[0] === ctx.today ? "今天" : "待排") : "", rest);
}

function pendingRow(parent: HTMLElement, it: PlanItem, d: PlannerDeps) {
  const { ctx } = d;
  const mins = lenOf(it, d.set);
  const row = parent.createDiv({ cls: "lh-pi " + (it.kind === "action" ? "kind-project" : "kind-todo"), attr: { "data-key": it.key } });
  row.style.setProperty("--ev", evColor(it.color));
  const detail = [plain(it.text), it.label, `${mins} 分钟`, it.block.rolled && `顺延 ${it.block.rolled} 次`].filter(Boolean).join("\n");
  tooltip(row, detail, false);
  const content = row.createDiv({ cls: "lh-pi-content" });
  const textEl = content.createDiv({ cls: "lh-pi-text", text: plain(it.text) });
  const sub = [it.label, `${mins} 分钟`, it.block.rolled ? `顺延 ${it.block.rolled} 次` : ""].filter(Boolean).join(" · ");
  content.createDiv({ cls: "lh-meta lh-pi-label", text: sub });
  const right = row.createDiv({ cls: "lh-pi-right" });
  right.createSpan({ cls: "lh-pi-size", text: it.block.size });
  const go = right.createEl("button", { cls: "ls-btn-icon lh-pi-place", attr: { type: "button", "aria-label": "放进最近的空档" } });
  setIcon(go, "calendar-plus");
  tooltip(go, "放进最近的空档");
  go.onclick = async () => {
    const now = new Date();
    const len = lenOf(it, d.set);
    const day = d.days[0];
    const from = day === ctx.today ? now.getHours() * 60 + now.getMinutes() : 0;
    const start = nextFree(busyOn(d, day), from, len);
    if (start === null) return new Notice(`${md(day)} 放不下 ${len} 分钟了`);
    go.disabled = true;
    const flight = takeOff(row, it.key, "timeline");
    if (await place(d, it, day, start)) void flight.land();
    else {
      flight.cancel();
      go.disabled = false;
    }
  };
  dragify(
    row,
    (t) => {
      if (t && t !== "pending") void place(d, it, t.day, t.min);
    },
    () => {
      // 长条目截成两行（电脑、手机一样），点一下看全文、再点收回
      if (!row.hasClass("is-expanded") && textEl.scrollHeight <= textEl.clientHeight + 1) return;
      row.toggleClass("is-expanded", !row.hasClass("is-expanded"));
    },
    false, detail,
  );
  return row;
}
