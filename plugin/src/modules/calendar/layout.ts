import { isOwnCalendar } from "./caldav";
import { blockUid } from "./service";
import type { CalEvent } from "./caldav";
import type { PlanItem } from "./plan";
import { calendarDue, due as dueNow, withIcon, type Rec, type Routine } from "../routines/engine";
import { clampMinute, DAY_END, SNAP, toMin, type Span } from "../../blocks";
import { withinHoldSlop } from "../../ui/touchHold";
import { plainText } from "../../today";
import { diffDays, isoWeek, weekDays } from "../../day";
import { coversDay, eventDays, isMultiDay } from "./span";
import { domainColors, PALETTE } from "../../domains";

export { plainText };

export { DAY_END, SNAP };
const HOUR_HEIGHT = 48;
export const minutesToPixels = (minutes: number) => minutes * HOUR_HEIGHT / 60;
export const pixelsToMinutes = (pixels: number) => pixels * 60 / HOUR_HEIGHT;
export const snapMinute = (minutes: number) => clampMinute(Math.round(minutes / SNAP) * SNAP);
export const floorMinute = (minutes: number) => clampMinute(Math.floor(minutes / SNAP) * SNAP);
export const pointerIntent = (distance: number, armed: boolean) =>
  armed && distance >= 5 ? "drag" : withinHoldSlop(distance) ? "tap" : "cancel";

export function eventDetail(e: CalEvent): string {
  const format = (dateTime: string) => dateTime.replace("T", " ");
  const end = !e.allDay && e.end.slice(0, 10) === e.start.slice(0, 10) ? e.end.slice(11) : format(e.end);
  const when = e.start === e.end ? format(e.start) : `${format(e.start)}–${end}`;
  return [e.title, e.allDay && "全天", when, e.calendar, e.lock && "只读"].filter(Boolean).join("\n");
}

export function eventSpan(e: { start: string; end: string }): Span {
  return [toMin(e.start.slice(11)), e.end.slice(0, 10) === e.start.slice(0, 10) ? toMin(e.end.slice(11)) : DAY_END];
}

/** 落在 day 的定时事件，按当天 00:00–24:00 裁切起止（跨午夜事件在次日从 00:00 到结束） */
export function eventsOn(events: CalEvent[], day: string): { event: CalEvent; start: number; end: number }[] {
  return events
    .filter((e) => !e.allDay && coversDay(e, day))
    .map((event) => {
      const { first } = eventDays(event);
      const start = first < day ? 0 : toMin(event.start.slice(11));
      const end = event.end.slice(0, 10) > day ? DAY_END : toMin(event.end.slice(11));
      return { event, start, end };
    });
}

export interface RoutineDot {
  name: string;
  time: string;
  /** 写了起止时间的（HH:MM-HH:MM）：画成带勾的时间块，不是细线 */
  end?: string;
  skipped?: true;
  habit: boolean;
  done: boolean;
  icon?: string;
}

/** today：这天是今天时，过期没做的提醒也画上（和今天页提醒卡一致），不然只在到期那天出现 */
export function routineDotsOn(routines: Routine[], records: Map<string, Rec>, day: string, today?: string): RoutineDot[] {
  const due = new Set([...calendarDue(routines, records, day), ...(day === today ? dueNow(routines, records, today) : [])]);
  return routines.flatMap((r) => {
    if (!r.time) return [];
    const checked = records.get(r.name)?.dates.has(day) ?? false;
    const present = r.habit ? (records.get(r.name)?.added ?? day) <= day : due.has(r);
    return checked || present ? [{ name: r.name, time: r.time, ...(r.end ? { end: r.end } : {}), habit: !!r.habit, done: checked, ...(r.weekdays && today && day < today && !checked ? { skipped: true as const } : {}), ...(r.habit && r.icon ? { icon: r.icon } : {}) }] : [];
  });
}

/** 周视图一格只有这么宽：同一时刻 3 个以上只露 1 个（先露没做的），其余收进「+N」，不然会盖到隔壁那天 */
export function foldDots<T extends { done: boolean }>(dots: T[]): { shown: T[]; more: number } {
  return dots.length < 3 ? { shown: dots, more: 0 } : { shown: [dots.find((x) => !x.done) ?? dots[0]], more: dots.length - 1 };
}

/** 今天页日程里的例行行：写了几点的习惯和提醒，和日历时间轴画的同一批 */
export const routineRowsToday = (dots: RoutineDot[]) =>
  dots.map((d) => ({ time: d.time, title: withIcon(d), name: d.name, done: d.done, habit: d.habit }));

export function monthReminders(routines: Routine[], records: Map<string, Rec>, day: string, today: string) {
  const due = new Set(calendarDue(routines, records, day));
  const done = (r: Routine) => records.get(r.name)?.dates.has(day) ?? false;
  return routines.filter((r) => !r.habit && (due.has(r) || done(r)))
    .map((r) => ({ time: r.time ?? "", title: r.name, done: done(r), ...(r.weekdays && day < today && !done(r) ? { skipped: true as const } : {}) }));
}

/** 月视图窄屏每格圆点取色：按优先级（rank 越小越优先）先取不同颜色，不够 max 个再按同样顺序补重复色。
 *  same 把颜色换成比较用的：两件事算不算同色，两种样式不一样 */
export function monthDots(entries: readonly { color: string; rank: number }[], max = 3, same: (color: string) => string = (c) => c): string[] {
  if (!entries.length || max <= 0) return [];
  const sorted = [...entries].sort((a, b) => a.rank - b.rank);
  const picked: string[] = [];
  const rest: string[] = [];
  const seen = new Set<string>();
  for (const { color } of sorted) {
    if (!seen.has(same(color))) {
      seen.add(same(color));
      picked.push(color);
      if (picked.length === max) return picked;
    } else {
      rest.push(color);
    }
  }
  for (const color of rest) {
    if (picked.length === max) break;
    picked.push(color);
  }
  return picked;
}

/** 样式「淡色」里一件事的颜色：项目、待办、例行用 --lh-c-* 变量；
 *  苹果日历自己的颜色常常很鲜艳，往灰里压一压，和低饱和的分类色放在一起不跳 */
export const evColor = (color?: string) =>
  !color || color === "default" ? "var(--ls-cat-slate)"
    : /^#[0-9a-f]{6}$/i.test(color) ? `color-mix(in oklab, ${color} 60%, var(--ls-cat-slate))`
      : `var(--lh-c-${color}, var(--ls-cat-slate))`;

/** 8 个颜色名各自的色相（OKLCH，度）。只用来归类，不是画出来的颜色：换色卡（styles/palette.css）时别动，动了日历会换格 */
const HUES: Record<string, number> = { pink: 5, red: 33, orange: 63, yellow: 98, green: 147, cyan: 200, blue: 255, purple: 312 };
/** 彩度低于这个算黑白灰，归没分类（系统灰 .007、石板灰 .031；最淡的彩色如棕褐 .064） */
const GRAY = 0.04;

/** 苹果日历的任意颜色归到色相最近的一格。只看它自己的颜色：同一个颜色永远同一格，增删别的日历不影响它，两个日历相近时同色 */
function nearestColor(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  if (Math.hypot(x, y) < GRAY) return "none";
  const hue = (Math.atan2(y, x) * 180) / Math.PI;
  const away = (h: number) => Math.abs(((hue - h + 540) % 360) - 180);
  return Object.keys(HUES).reduce((best, name) => (away(HUES[name]) < away(HUES[best]) ? name : best));
}

/** 样式「色块」里一件事用色卡的哪一格：8 个颜色名、todo、none。
 *  苹果日历按它自己的颜色归格，项目按颜色名（写领域名的按那个领域的颜色）；习惯、提醒和没颜色的是 none */
export function evCell(color?: string): string {
  if (!color) return "none";
  if (/^#[0-9a-f]{6}$/i.test(color)) return nearestColor(color);
  const name = domainColors.get(color) ?? color;
  return name === "todo" || PALETTE.includes(name) ? name : "none";
}

/** 给一件事上色（日、周、月、待排、全天条、浮层都用它）：两种样式要的都写上，用哪个由样式表定，切样式不用重画 */
export function paintEv(el: HTMLElement, color?: string) {
  el.style.setProperty("--ev", evColor(color));
  el.setAttribute("data-ev", evCell(color));
}

export interface TodayRow {
  /** 排序用的开始时间 HH:MM */
  t: string;
  time: string;
  /** 结束时间 HH:MM（到第二天的写 24:00）；全天和只有一个时刻的没有 */
  end?: string;
  title: string;
  /** 胶囊文字：苹果日历名 / 项目（项目行动）/ 顺延 / 时间块 / 习惯 / 提醒 */
  pill: string;
  locked: boolean;
  /** 全天事件：时间写「全天」，排在最上面 */
  allDay?: boolean;
  /** 能在日程里打勾的：自己的时间块（item）和提醒（routine 是例行名）；苹果日历事件没有 */
  done?: boolean;
  item?: PlanItem;
  routine?: string;
}


/** 今天日程里出现的苹果日历事件：盖住今天的事件 */
export const scheduleEvents = (events: CalEvent[], today: string) =>
  events.filter((e) => coversDay(e, today));

/** 只隐藏同一天已有本地时间块的同步副本。独立日程可能恰好同名同时间。 */
export function withoutBlockMirrors(events: CalEvent[], blocks: { key: string; date: string }[]) {
  const mirrors = new Set(blocks.map((b) => b.date + ":" + blockUid(b.key)));
  return events.filter((e) => e.allDay || !isOwnCalendar(e.calendar) || !mirrors.has(e.start.slice(0, 10) + ":" + e.uid));
}

/**
 * 今天页日程：只写开始时间；全天事件置顶，其后写了几点的习惯和提醒（同一时刻排在前面，照原型）、苹果日历事件（胶囊写日历名，只读加锁）、今天排了时间的行动 / 待办 / 例行（项目、顺延、时间块、习惯、提醒）。和日历的今天是同一批。
 * 插件自己的日历里 UID 等于某个今天时间块的 blockUid 的事件是那个块的镜像，只留本地那条。时间块、习惯和提醒带 done，能在日程里打勾，做完的留在原处打上勾。
 */
export function todayRows(events: CalEvent[], plan: PlanItem[], routines: { time: string; title: string; name?: string; done?: boolean; habit?: boolean }[], today: string): TodayRow[] {
  const placed = plan.filter((i) => i.block.date === today && i.block.start && i.block.end);
  const shown = withoutBlockMirrors(scheduleEvents(events, today), placed.map(({ key }) => ({ key, date: today })));
  return [
    ...shown.filter((e) => e.allDay).map((e) => {
      const { first, last } = eventDays(e);
      const time = isMultiDay(e) ? `全天 第 ${diffDays(today, first) + 1}/${diffDays(last, first) + 1} 天` : "全天";
      return { t: "", time, title: e.title, pill: e.calendar, locked: !!e.lock, allDay: true };
    }),
    ...routines.map((r) => ({ t: r.time, time: r.time, title: r.title, pill: r.habit ? "习惯" : "提醒", locked: false, done: r.done, routine: r.name })),
    ...shown.filter((e) => !e.allDay).map((e) => {
      const { first, last } = eventDays(e);
      const start = e.start.slice(11);
      return { t: first < today ? "00:00" : start, time: first < today ? "接昨天" : start, end: last > today ? "24:00" : e.end.slice(11), title: e.title, pill: e.calendar, locked: !!e.lock };
    }),
    ...placed.map((b) => ({ t: b.block.start!, time: b.block.start!, end: b.block.end!, title: plainText(b.text), pill: b.block.rolled > 0 ? "顺延" : b.kind === "action" ? "项目" : b.kind === "routine" ? b.label : "时间块", locked: false, done: b.done, item: b })),
  ].sort((a, b) => a.t.localeCompare(b.t));
}

/** 这件事现在是正在进行还是已经过去（now 是 HH:MM）；全天的、只有一个时刻的不分 */
export const rowPhase = (r: Pick<TodayRow, "t" | "end">, now: string): "now" | "past" | null =>
  !r.end || now < r.t ? null : now < r.end ? "now" : "past";

/** 今天日程里胶囊的样子：只读用 Lucide 锁图标（不用 emoji），读屏读「（只读）」 */
export const pillView = (r: { pill: string; locked: boolean }) => ({ text: r.pill, icon: r.locked ? "lock" : null, aria: r.locked ? `${r.pill}（只读）` : null });

export function initialRange(minute: number): [number, number] {
  const start = Math.min(snapMinute(minute), DAY_END - 30);
  return [start, start + 30];
}

/** 画出来至少这么多分钟高（20px）：10 分钟的块也放得下一行勾和标题（AUD-61） */
const MIN_VISIBLE = 25;
export function visibleSpan(start: number, end: number): Span {
  const top = Math.min(clampMinute(start), DAY_END - MIN_VISIBLE);
  return [top, Math.max(top + MIN_VISIBLE, clampMinute(end))];
}

export function blockPixels(start: number, end: number) {
  const [top, bottom] = visibleSpan(start, end);
  return { top: minutesToPixels(top), height: minutesToPixels(bottom - top) };
}

export function defaultScroll(now: number | null, spans: { start: number; end: number }[], stickyHeight: number) {
  let minute = now !== null ? Math.max(420, Math.floor(now / 60) * 60 - 60) : spans.length ? Math.min(...spans.map((s) => s.start)) - 60 : 420;
  // 起点落在某件事中间：改从这件事开始前 30 分钟起，免得块被切掉一半、时间又被「更早」提示条盖住
  for (let moved = true; moved; ) {
    moved = false;
    for (const s of spans) if (s.start < minute && s.end > minute) (minute = s.start - 30), (moved = true);
  }
  return Math.max(0, minutesToPixels(clampMinute(minute)) - stickyHeight - 16);
}

interface Timed { start: number; end: number }

export function hiddenBlocks<T extends Timed>(blocks: T[], top: number, bottom: number) {
  const above = { count: 0, nearest: undefined as T | undefined };
  const below = { count: 0, nearest: undefined as T | undefined };
  for (const block of blocks) {
    const [first, last] = visibleSpan(block.start, block.end);
    if (last <= top) {
      above.count++;
      if (!above.nearest || block.end > above.nearest.end) above.nearest = block;
    } else if (first >= bottom) {
      below.count++;
      if (!below.nearest || block.start < below.nearest.start) below.nearest = block;
    }
  }
  return { above, below };
}

/** 工具栏大标题：三种视图统一「YYYY年 M月」，跨月的周用周四所在的月 */
export function calendarTitle(view: "日" | "周" | "月", day: string): string {
  const ref = view === "周" ? weekDays(isoWeek(day))[3] : day;
  return `${ref.slice(0, 4)}年 ${+ref.slice(5, 7)}月`;
}

/** 某天时间轴上看得到的事（日期胶囊条计数）：苹果日历事件（含全天、跨天，去掉时间块副本）+ 有起止时间的时间块 + 写了起止时间的例行；固定时刻提醒短标签不算。 */
export function dayItemCount(
  events: readonly CalEvent[],
  items: readonly Pick<PlanItem, "key" | "kind" | "block">[],
  dots: readonly RoutineDot[],
  day: string,
): number {
  const timedItems = items.filter((i) => i.block.date === day && i.block.start && i.block.end && toMin(i.block.end) > toMin(i.block.start));
  const mirrorBlocks = timedItems.filter((i) => i.kind !== "routine").map(({ key }) => ({ key, date: day }));
  const shownEvents = withoutBlockMirrors(events as CalEvent[], mirrorBlocks).filter((e) => coversDay(e, day));
  const timedRoutines = dots.filter((d) => !!d.end && toMin(d.end) > toMin(d.time));
  return shownEvents.length + timedItems.length + timedRoutines.length;
}

const OPEN_SLOT_START = 8 * 60;
const OPEN_SLOT_END = 22 * 60;
const OPEN_SLOT_LEN = 60;

/** 在 08:00–22:00 之间找第一个 ≥ 60 分钟的空档（返回开头的 60 分钟 [start, start + 60]）；
 *  当天至少已有一件有时间的事才推荐；今天从 now 往后向上取整到 10 分钟起找。没有返回 null。 */
export function firstOpenSlot(busy: readonly Span[], now: number | null = null): Span | null {
  const valid = busy.filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e >= s);
  if (!valid.length) return null;
  let cursor = now === null ? OPEN_SLOT_START : Math.max(OPEN_SLOT_START, Math.ceil(now / SNAP) * SNAP);
  if (cursor + OPEN_SLOT_LEN > OPEN_SLOT_END) return null;
  const sorted = valid
    .filter(([s, e]) => e > s)
    .map(([s, e]): Span => [Math.max(cursor, s), Math.min(OPEN_SLOT_END, e)])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [s, e] of sorted) {
    if (s - cursor >= OPEN_SLOT_LEN) return [cursor, cursor + OPEN_SLOT_LEN];
    if (e > cursor) cursor = e;
    if (cursor + OPEN_SLOT_LEN > OPEN_SLOT_END) return null;
  }
  return OPEN_SLOT_END - cursor >= OPEN_SLOT_LEN ? [cursor, cursor + OPEN_SLOT_LEN] : null;
}
