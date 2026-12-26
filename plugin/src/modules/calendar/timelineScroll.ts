import { setIcon } from "obsidian";
import { defaultScroll, hiddenBlocks, minutesToPixels, pixelsToMinutes } from "./layout";
import { toHm } from "../../blocks";
import type { PlannerDeps } from "./timelineShared";

/** 更早 / 更晚提示和首屏定位（AUD-31） */
export function placeScroll(
  { scroll, head, hours, earlier, later }: { scroll: HTMLElement; head: HTMLElement; hours: HTMLElement; earlier: HTMLButtonElement; later: HTMLButtonElement },
  timed: { start: number; end: number; title: string; box: HTMLElement }[], d: PlannerDeps, nowMinute: number | null,
) {
  let headerHeight = 0;
  let hoursWidth = 0;
  let clientHeight = 0;
  let lastHeaderHeight = -1;
  let lastHoursWidth = -1;

  /** 表头高度、钟点列宽与视口高只在首屏和 ResizeObserver 时量，滚动时直接用缓存 */
  const measure = () => {
    const nextHeader = head.offsetHeight;
    const nextHours = hours.offsetWidth;
    const nextClient = scroll.clientHeight;
    const changed = nextHeader !== headerHeight || nextHours !== hoursWidth || nextClient !== clientHeight;
    headerHeight = nextHeader;
    hoursWidth = nextHours;
    clientHeight = nextClient;
    return changed;
  };

  const updateHints = () => {
    const topPx = scroll.scrollTop;
    const range = hiddenBlocks(timed, pixelsToMinutes(topPx), pixelsToMinutes(topPx + clientHeight - headerHeight));
    const update = (hint: HTMLButtonElement, direction: "up" | "down", { count, nearest }: typeof range.above) => {
      hint.hidden = !nearest;
      if (!nearest) return;
      const label = `${count} 件${direction === "up" ? "更早" : "更晚"}　${toHm(nearest.start)} ${nearest.title}`;
      if (hint.dataset.label !== label) {
        hint.dataset.label = label;
        hint.empty();
        setIcon(hint.createSpan({ attr: { "aria-hidden": "true" } }), `arrow-${direction}`);
        hint.createSpan({ text: label });
      }
      hint.onclick = () => {
        const viewport = scroll.getBoundingClientRect();
        const rect = nearest.box.getBoundingClientRect();
        const leftEdge = viewport.left + hoursWidth;
        const horizontalDelta = rect.left < leftEdge ? rect.left - leftEdge : Math.max(0, rect.right - viewport.right);
        scroll.scrollTo({
          top: Math.max(0, minutesToPixels(nearest.start) - 16),
          left: scroll.scrollLeft + horizontalDelta,
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
      };
    };
    update(earlier, "up", range.above);
    update(later, "down", range.below);
    // 「更早」浮在日期表头下面，「更晚」浮在底边上，都从时刻列右边开始；没变就不重写 style
    if (headerHeight !== lastHeaderHeight) {
      lastHeaderHeight = headerHeight;
      earlier.style.top = `${headerHeight + 6}px`;
      scroll.style.setProperty("--tl-head", `${headerHeight}px`); // 很长的块，名字停在表头下面
    }
    if (hoursWidth !== lastHoursWidth) {
      lastHoursWidth = hoursWidth;
      for (const hint of [earlier, later]) hint.style.left = `${hoursWidth + 8}px`;
    }
  };
  // 首屏定位（AUD-31）：时间轴还没排版（高度 0）时设 scrollTop 会被夹成 0，所以等它有了高度再定位；
  // 定位之前的滚动事件不算用户滚的，不记，免得把 0 记下来以后每次都停在凌晨
  let placed = false;
  let hintRaf = 0;
  const scheduleHints = () => {
    if (hintRaf) return;
    hintRaf = window.requestAnimationFrame(() => {
      hintRaf = 0;
      if (!placed || !scroll.isConnected) return;
      updateHints();
    });
  };
  scroll.addEventListener("scroll", () => {
    if (!placed) return;
    d.scrollPosition.top = scroll.scrollTop;
    d.scrollPosition.left = scroll.scrollLeft;
    scheduleHints();
  }, { passive: true });
  const placeFirst = () => {
    if (placed || !scroll.isConnected || !scroll.clientHeight) return placed;
    const firstTime = d.scrollPosition.top === undefined;
    fitToView(scroll);
    measure();
    scroll.scrollTop = d.scrollPosition.top ?? defaultScroll(nowMinute, timed, headerHeight);
    scroll.scrollLeft = d.scrollPosition.left ?? todayLeft(scroll, head, hoursWidth);
    if (firstTime) showNow(scroll);
    placed = true;
    updateHints();
    return true;
  };
  window.requestAnimationFrame(() => {
    if (!scroll.isConnected) return;
    placeFirst();
    const ro = new ResizeObserver(() => {
      if (!scroll.isConnected) {
        ro.disconnect();
        return;
      }
      if (!placed) {
        placeFirst();
        return;
      }
      // 窗口变了大小：重新按一屏定高
      const view = pageScroller(scroll);
      const size = view ? `${view.clientWidth}x${view.clientHeight}` : "";
      if (size !== viewSize) {
        viewSize = size;
        fitToView(scroll);
      }
      if (measure()) scheduleHints();
    });
    let viewSize = "";
    const view = pageScroller(scroll);
    if (view) {
      viewSize = `${view.clientWidth}x${view.clientHeight}`;
      ro.observe(view);
    }
    ro.observe(scroll);
    ro.observe(head);
    ro.observe(hours);
  });
}

/** 周视图放不下 7 天时（手机一屏两天）：第一次打开让今天排在最左一列 */
function todayLeft(scroll: HTMLElement, head: HTMLElement, hoursWidth: number) {
  const today = head.querySelector<HTMLElement>(".lh-tl-day.is-today");
  if (!today || scroll.scrollWidth <= scroll.clientWidth) return 0;
  return today.getBoundingClientRect().left - scroll.getBoundingClientRect().left + scroll.scrollLeft - hoursWidth;
}

/** 窄屏第一次打开：「现在」那条线落在屏幕外（比如晚上，它在一屏高的时间轴下半截），页面直接滑到吸附的位置 */
function showNow(scroll: HTMLElement) {
  const now = scroll.querySelector<HTMLElement>(".lh-tl-now");
  const view = pageScroller(scroll);
  if (!now || !view || !scroll.hasClass("is-fit")) return;
  const { top, bottom } = visibleBand(view);
  if (now.getBoundingClientRect().top <= bottom - 24) return;
  view.scrollTop += snapTarget(scroll).getBoundingClientRect().top - top - 8;
}

/** 页面上下滑的那一层：宽屏左栏固定、右边 .lh-main 自己滚；窄屏整个 .view-content 滚 */
export function pageScroller(scroll: HTMLElement) {
  const main = scroll.closest<HTMLElement>(".lh-main");
  if (main && getComputedStyle(main).overflowY !== "visible") return main;
  return scroll.closest<HTMLElement>(".view-content");
}

/** 页面吸附到哪：待排叠在时间轴上面（窄屏日视图）时吸到待排顶，否则吸到时间轴顶 */
function snapTarget(scroll: HTMLElement) {
  const planner = scroll.closest<HTMLElement>(".lh-planner");
  return planner?.hasClass("is-stacked") ? planner.querySelector<HTMLElement>(".lh-pending") ?? scroll : scroll;
}

/** 页面里真正看得见的一段：去掉吸顶的示例库横幅、浮在底部的手机导航栏 */
function visibleBand(view: HTMLElement) {
  const box = view.getBoundingClientRect();
  const visibleRect = (el: HTMLElement | null) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? r : null;
  };
  const banner = visibleRect(view.querySelector<HTMLElement>(".lh-guide-banner"));
  const nav = visibleRect(view.ownerDocument.querySelector<HTMLElement>(".mobile-navbar"));
  return {
    top: banner ? Math.max(box.top, banner.bottom) : box.top,
    bottom: nav ? Math.min(box.bottom, nav.top) : box.bottom,
  };
}

/** 时间轴的高度（AUD-31）：一屏能看全，不用在页面和时间轴之间来回滑。
 *  手机（.ls-compact）：时间轴（窄屏日视图连同上面的待排）正好一屏高（扣掉吸顶的示例库横幅、浮在底部的手机导航栏），
 *  页面往下滑一点就吸附到它的顶（styles/calendar.css .is-fit），之后只在里面上下滑。
 *  电脑：页面放得下就只占标题、工具栏下面剩的高度，整页一屏、页面不用滑；窗口太矮（剩不到 420）才同手机。
 *  窄屏日视图待排叠在时间轴上面：待排占三分之一、时间轴三分之二；宽屏待排在左栏，跟着时间轴一样高。 */
function fitToView(scroll: HTMLElement) {
  const view = pageScroller(scroll);
  if (!view) return;
  const planner = scroll.closest<HTMLElement>(".lh-planner");
  const pend = planner?.querySelector<HTMLElement>(".lh-pending") ?? null;
  const stacked = !!pend && pend.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().top + 1;
  planner?.toggleClass("is-stacked", stacked);
  const gap = stacked && planner ? parseFloat(getComputedStyle(planner).rowGap) || 0 : 0;
  const split = (total: number) => {
    // 待排没有行（只一行「今天没有待排的事」）就按自然高度，剩下的都给时间轴
    const hasRows = !!pend?.querySelector(".lh-pending-list");
    const top = stacked && pend ? (hasRows ? Math.round(total / 3) : pend.offsetHeight) : 0;
    if (stacked && pend && hasRows) pend.style.height = `${top}px`;
    else if (pend) pend.style.height = "";
    scroll.style.height = scroll.style.maxHeight = `${Math.max(240, total - top - (stacked ? gap : 0))}px`;
  };
  const box = view.getBoundingClientRect();
  const band = visibleBand(view);
  const screen = Math.max(320, Math.floor(band.bottom - band.top - 16));
  split(screen);
  if (!view.ownerDocument.body.hasClass("ls-compact")) {
    const over = view.scrollHeight - view.clientHeight;
    if (over > 0 && screen - over >= 420) split(screen - over);
  }
  const target = snapTarget(scroll);
  target.style.scrollMarginTop = `${Math.round(band.top - box.top) + 8}px`;
  scroll.addClass("is-fit");
}
