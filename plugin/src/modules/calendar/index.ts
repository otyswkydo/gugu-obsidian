import { tooltip } from "../../ui/tooltip";
// 日历（2026-11-15 工作台改版）：
//   日历卡：日、周、月视图，默认日视图。
//     月格内先显示三条（窄屏两条），其余用「再显示 N 条」展开；点日期打开当天详情。
//     行动和待办的小块可以拖到别的天（鼠标），或者点一下「换到哪天」（手机上也行）：行动改 ⏳，待办改 📅。
//     点一天里空着的地方：「加一件事」，在 整理/21 日程/待办.md 加一条那天的待办。不拖到钟点，没有时间块。
//   今天 · 日程：今天苹果日历上有时间的事。
import { Notice, setIcon, type Events } from "obsidian";
import type { CardContext, HomeModule } from "../../cards";
import type { Store } from "../../store";
import { isProjectFile } from "../projects/projfile";
import { TODO_PATH } from "../todo/todofile";
import { loadPlan, routinesForEdit } from "./plan";
import { renderPlanner } from "./timeline";
import { stateFor } from "../routines/service";
import { eventPopup } from "./eventUi";
import { coversDay } from "./span";
import { calendarTitle, DAY_END, dayItemCount, routineDotsOn, scheduleEvents, withoutBlockMirrors } from "./layout";
import { addDays, weekday, weekdayIndex, isoWeek, weekDays, cnDate } from "../../day";
import { F, P } from "../../paths";
import { wireSeg } from "../../ui/segSlide";
import { pageSwap, slideIn, stepDir } from "../../ui/slide";
import { debouncer } from "../../ui/debounce";
import { setScheduleSource } from "../../today";
import { toHm, toMin } from "../../blocks";

export { calendarOf, cleanCalendarPair, resetCalendar } from "./account";
export { exportCalendarWeeks, reconcileCalendarBlocks, rollCalendarBlocks } from "./reconcile";
import { calendarOf as svc, invalidateSharedCalendar, readSharedCalendar } from "./account";
import { SHARED_CALENDAR_PATH } from "./shared";
import { monthView } from "./monthView";
import { calendarPreference, load, openScheduleEditor, refreshEvents, syncFoot, syncLine } from "./syncUi";
import { todayCard } from "./todayCard";

const watches = (p: string) => isProjectFile(p) || p === F.queue || p === TODO_PATH;
/** 今天日程里有提醒行：例行表和记录变了也要刷新 */
const todayWatches = (p: string) => watches(p) || p.startsWith(P.routines + "/");
let anchor: string | null = null; // 正在看的那一周 / 那个月里的一天
const timelineScroll = new WeakMap<Store, { top?: number; left?: number }>();

/** 看哪种：日（默认）/ 周 / 月 */
/** 手机和电脑默认按日 */
let view: "日" | "周" | "月" = "日";

interface BlockSettings {
  blockBig: number;
  blockSmall: number;
  writeAppleCal: boolean;
}
const blockSet = (ctx: CardContext): BlockSettings => {
  const st: Partial<BlockSettings> = ctx.plugin.settings;
  return { blockBig: st.blockBig ?? 90, blockSmall: st.blockSmall ?? 30, writeAppleCal: !!st.writeAppleCal };
};

/** 刚点了 ‹ ›、回到今天或按日/周/月：下一次画完从这个方向滑进来（ui/slide.ts）；别的原因重画不滑 */
let slideDir = 0;
/** 这次是翻页（‹ ›、回到今天、点日期），不是换日 / 周 / 月 */
let turning = false;
/** 页面上现在这一页：翻页时把它当背影滑出去 */
let shownPage: { el: HTMLElement; view: string; day: string } | null = null;
const VIEWS = ["日", "周", "月"] as const;

/** 从别的页打开日历，直接看 day 的日视图 */
export async function openCalendarDay(ctx: CardContext, day: string) {
  view = "日";
  anchor = day === ctx.today ? null : day;
  timelineScroll.delete(ctx.store);
  const showing = !!shownPage?.el.isConnected; // 另一个窗口正开着日历：换页不会重画它
  await ctx.plugin.open("calendar");
  if (showing) ctx.plugin.refreshHomes();
}

async function calendarCard(el: HTMLElement, ctx: CardContext) {
  const dir = slideDir;
  const paging = turning;
  slideDir = 0;
  turning = false;
  const before = shownPage;
  await drawCalendar(el, ctx);
  shownPage = { el, view, day: anchor ?? ctx.today };
  // 同一种视图里翻页：旧页滑出、新页滑进。日视图的待排不跟着滑（每天都是同一份）
  if (dir && paging && before?.el.isConnected && before.view === view) {
    const page = view === "月" ? ".lh-month" : ".lh-tl-scroll";
    const old = before.el.querySelector<HTMLElement>(`${page}:not(.ls-page-out)`);
    const fresh = el.querySelector<HTMLElement>(page);
    if (old && fresh) {
      pageSwap(fresh, old, dir, { top: old.scrollTop, left: old.scrollLeft });
      glideStrip(el, before.day, shownPage.day, dir);
      return;
    }
  }
  // 工具栏、日期胶囊条、页脚不动，下面的待排+时间轴 / 月格子从翻的方向滑进来
  slideIn(
    () => Array.from(el.children).filter((c): c is HTMLElement => c instanceof HTMLElement && !c.hasClass("lh-cal-bar") && !c.hasClass("lh-date-strip") && !c.hasClass("lh-cal-legend")),
    dir,
    "calendar",
  );
}

/** 日期胶囊条：同一周里换天，黑胶囊滑过去；换了一周，整条跟着滑进来 */
function glideStrip(el: HTMLElement, from: string, to: string, dir: number) {
  const strip = el.querySelector<HTMLElement>(":scope > .lh-date-strip");
  if (!strip) return;
  if (isoWeek(from) !== isoWeek(to)) return slideIn(strip, dir);
  const thumb = createDiv({ cls: "lh-date-thumb", attr: { "aria-hidden": "true" } });
  const at = (day: string) => (weekdayIndex(day) + 6) % 7;
  thumb.style.setProperty("--from", String(at(from)));
  thumb.style.setProperty("--to", String(at(to)));
  strip.prepend(thumb);
  strip.addClass("is-gliding");
  // 到位就拿掉，换成选中那天自己的底色（同手机页签：iPhone 会把单独一层叠到字上面）
  const done = () => { thumb.remove(); strip.removeClass("is-gliding"); };
  thumb.addEventListener("animationend", done);
  thumb.addEventListener("animationcancel", done);
}

async function drawCalendar(el: HTMLElement, ctx: CardContext) {
  const at = anchor ?? ctx.today;
  const s = svc(ctx);
  el.addEventListener("pointerdown", () => s.pending.postpone(), true);
  el.addEventListener("pointermove", (ev) => { if (ev.buttons) s.pending.postpone(); });
  const bar = el.createDiv({ cls: "lh-cal-bar" });
  const left = bar.createDiv({ cls: "lh-cal-bar-left" });
  left.createSpan({ cls: "lh-cal-title", text: calendarTitle(view, at) });
  const seg = left.createDiv({ cls: "lh-seg", attr: { role: "tablist", "aria-label": "日历视图" } });
  for (const m of VIEWS) {
    const on = view === m;
    const b = seg.createEl("button", { text: m, cls: on ? "is-on" : "", attr: { type: "button", role: "tab", "aria-selected": String(on) } });
    b.onclick = () => {
      if (view === m) return;
      slideDir = stepDir(VIEWS.indexOf(view), VIEWS.indexOf(m));
      view = m;
      timelineScroll.delete(ctx.store);
      ctx.refresh();
    };
  }
  wireSeg(seg);
  const nav = (step: number) => {
    // 按最新的位置算，不按画这一页时的：连点两下、第一下还没画出来，也翻两页
    const cur = anchor ?? ctx.today;
    const d = new Date(Date.UTC(+cur.slice(0, 4), +cur.slice(5, 7) - 1, +cur.slice(8, 10)));
    if (view === "日") d.setUTCDate(d.getUTCDate() + step);
    else if (view === "周") d.setUTCDate(d.getUTCDate() + step * 7);
    else d.setUTCMonth(d.getUTCMonth() + step, 1);
    anchor = d.toISOString().slice(0, 10);
    slideDir = step;
    turning = true;
    timelineScroll.delete(ctx.store);
    ctx.refresh();
  };
  const navigation = bar.createDiv({ cls: "lh-cal-nav" });
  const today = navigation.createEl("button", { cls: "ls-btn lh-cal-today", text: "今天", attr: { type: "button", "aria-label": "回到今天" } });
  tooltip(today, "回到今天");
  today.onclick = () => {
    // 按当前视图的单位比：同一周、同一个月里回到今天，内容没换，不滑
    const unit = (d: string) => (view === "日" ? d : view === "周" ? weekDays(isoWeek(d))[0] : d.slice(0, 7));
    slideDir = Math.sign(unit(ctx.today).localeCompare(unit(anchor ?? ctx.today)));
    turning = true;
    anchor = null;
    timelineScroll.delete(ctx.store);
    ctx.refresh();
  };
  const prev = navigation.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": `上一${view === "日" ? "天" : view === "周" ? "周" : "个月"}` } });
  setIcon(prev, "chevron-left");
  tooltip(prev, prev.getAttribute("aria-label")!);
  prev.onclick = () => nav(-1);
  const next = navigation.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": `下一${view === "日" ? "天" : view === "周" ? "周" : "个月"}` } });
  setIcon(next, "chevron-right");
  tooltip(next, next.getAttribute("aria-label")!);
  next.onclick = () => nav(1);
  const refresh = navigation.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": "重新读日历" } });
  setIcon(refresh, "refresh-cw");
  tooltip(refresh, "重新读日历");
  let from: string, to: string, days: string[] = [], stripDays: string[] = [];
  if (view === "月") {
    const first = `${at.slice(0, 7)}-01`;
    from = weekDays(isoWeek(first))[0];
    to = addDays(from, 41);
  } else if (view === "日") {
    stripDays = weekDays(isoWeek(at));
    days = [at];
    [from, to] = [stripDays[0], stripDays[6]];
  } else {
    days = weekDays(isoWeek(at));
    [from, to] = [days[0], days[days.length - 1]];
  }
  let legend: HTMLElement | undefined;
  let hasReminderLine = false;
  // 后台读到相同的事件也要更新时间和错误提示，保留时间轴和滚动位置。
  const updateSync = () => {
    if (!legend) return;
    for (const line of el.querySelectorAll(":scope > .lh-cal-sync")) line.remove();
    syncLine(el, s);
    bar.after(...el.querySelectorAll(":scope > .lh-cal-sync"));
    legend.remove();
    legend = syncFoot(el, s, hasReminderLine);
  };
  const d = await load(ctx, from, to, false, refresh, updateSync, view === "月");
  syncLine(el, s);
  refresh.onclick = async () => {
    if (s.pending.size) await s.pending.flush();
    await load(ctx, from, to, true, refresh, updateSync, false);
  };
  if (view === "月") {
    await monthView(el, ctx, `${at.slice(0, 7)}-01`, d, {
      anchor,
      setAnchor: (day) => { anchor = day; },
      openDay: (day) => {
        view = "日";
        anchor = day;
        timelineScroll.delete(ctx.store);
        ctx.refresh();
      },
    });
    legend = syncFoot(el, s, false);
    return;
  }
  // 日、周：待排 + 时间轴
  const set = blockSet(ctx);
  const rs = await stateFor(ctx, false, from).catch(() => null);
  const items = await loadPlan(ctx, rs);
  const mirrorBlocks = items.flatMap(({ key, kind, block }) =>
    kind !== "routine" && block.date && block.start && block.end ? [{ key, date: block.date }] : [],
  );
  const weekEvents = withoutBlockMirrors(d.events, mirrorBlocks);
  const dotsFor = (day: string) => (rs && !rs.error ? routineDotsOn(rs.routines, rs.records, day, ctx.today) : []);
  let dots: Map<string, ReturnType<typeof routineDotsOn>>;
  if (view === "日") {
    const stripDots = new Map(stripDays.map((day) => [day, dotsFor(day)]));
    const strip = el.createDiv({ cls: "lh-date-strip", attr: { role: "group", "aria-label": "本周日期" } });
    for (const day of stripDays) {
      const cnt = dayItemCount(weekEvents, items, stripDots.get(day) ?? [], day);
      const selected = day === at;
      const isToday = day === ctx.today;
      const pill = strip.createEl("button", {
        cls: "lh-date-pill" + (isToday ? " is-today" : "") + (selected ? " is-selected" : ""),
        attr: {
          type: "button",
          "aria-pressed": String(selected),
          ...(isToday ? { "aria-current": "date" } : {}),
          "aria-label": `${cnDate(day)} ${weekday(day)}，${cnt} 件`,
        },
      });
      pill.createSpan({ cls: "lh-date-pill-wk", text: "日一二三四五六"[weekdayIndex(day)] });
      pill.createSpan({ cls: "lh-date-pill-num", text: String(+day.slice(8)) });
      pill.createSpan({ cls: "lh-date-pill-cnt", text: cnt ? `${cnt} 件` : "空" });
      pill.onclick = () => {
        if (day === at) return;
        slideDir = Math.sign(day.localeCompare(at));
        turning = true;
        anchor = day === ctx.today ? null : day;
        timelineScroll.delete(ctx.store);
        ctx.refresh();
      };
    }
    dots = new Map([[at, stripDots.get(at) ?? []]]);
  } else {
    dots = new Map(days.map((day) => [day, dotsFor(day)]));
  }
  const plannerEvents = view === "日" ? weekEvents.filter((e) => coversDay(e, at)) : weekEvents;
  hasReminderLine = days.some((day) => (dots.get(day) ?? []).some((dot) => {
    if (dot.end) return false;
    const m = toMin(dot.time);
    return m >= 0 && m < DAY_END;
  }));
  const scrollPosition = timelineScroll.get(ctx.store) ?? {};
  timelineScroll.set(ctx.store, scrollPosition);
  renderPlanner(el, {
    ctx,
    days,
    items,
    dots,
    scrollPosition,
    tickDot: async (name, day, done) => {
      const routines = await routinesForEdit(ctx);
      await routines.setDone(name, day, done, ctx.today);
      ctx.refresh("routines-today");
    },
    moveDot: async (name, time) => {
      const routines = await routinesForEdit(ctx);
      await routines.setTime(name, time, ctx.today);
      ctx.refresh("routines-today");
    },
    events: plannerEvents,
    set: { big: set.blockBig, small: set.blockSmall },
    refresh: () => ctx.refresh(),
    sync: (it, day, start, end) => {
      if (set.writeAppleCal && it.kind !== "routine") s.queueBlock(it.key, it.text, day, start, end);
    },
    // 苹果日历的事：勾了的日历里能拖、拖边、改名、删；点空白处新建
    openEvent: (anchor, e, point) => eventPopup(anchor, e, s, () => refreshEvents(ctx), calendarPreference(ctx), point),
    moveEvent: async (e, ch) => {
      try {
        s.queueEdit(e, ch);
      } catch (err) {
        new Notice((err as Error).message, 6000);
      }
      refreshEvents(ctx);
    },
    // 点空白处、拖出一段：和主页日程卡同一个「编辑日程」弹窗，灰框里填好那天、那段时间；时间轴上的临时色块关弹窗时拿掉
    newAt: (anchor, day, [start, end]) => openScheduleEditor(ctx, null, { date: day, start: toHm(start), end: toHm(end) }, () => anchor.remove()),
    newLabel: s.connected ? "日程" : "待办",
    newRange: (day, [start, end]) => openScheduleEditor(ctx, null, { date: day, start: toHm(start), end: toHm(end) }),
  });
  legend = syncFoot(el, s, hasReminderLine);
}

export const calendar: HomeModule = {
  id: "calendar",
  cards: [
    { id: "today-time", column: "events", order: 3, watches: todayWatches, render: todayCard },
    { id: "calendar", column: "calendar", order: 10, watches: todayWatches, render: calendarCard },
  ],
  onload(plugin, store) {
    // 恢复上次关闭时还没送出的日程，手机没打开主页也能继续同步。
    svc({ app: plugin.app, store, plugin });
    // 今天页提醒、待办去重的打底：本机快照或电脑同步来的快照里今天的事件名（不发网络请求；示例库不打底）
    setScheduleSource(async (ctx) => {
      if (ctx.store !== store) return null;
      const s = svc({ app: plugin.app, store, plugin });
      await s.ready;
      const events = s.hasLiveSources ? s.peek(ctx.today, ctx.today) : (await s.displayEvents(ctx.today, ctx.today, false)).events;
      return events ? scheduleEvents(events, ctx.today).map((e) => e.title) : null;
    });
    plugin.register(() => setScheduleSource(null));
    const later = debouncer(() => {
      const s = svc({ app: plugin.app, store, plugin });
      if (s.hasLiveSources) return;
      void readSharedCalendar(plugin.app).then((shared) => {
        const next = shared?.updatedAt ?? null;
        if (next === s.sharedUpdatedAt) return;
        s.sharedUpdatedAt = next;
        plugin.refreshHomes();
      });
    });
    plugin.register(later.cancel);
    plugin.registerEvent((plugin.app.vault as Events).on("raw", (path: unknown) => {
      if (path === SHARED_CALENDAR_PATH) {
        invalidateSharedCalendar(plugin.app);
        later.run(300);
      }
    }));
  },
};
