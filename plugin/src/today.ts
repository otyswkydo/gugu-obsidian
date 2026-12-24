import { linkText } from "./frontmatter";
// 今天页「同一件事只出现一次」（spec #40 第 33 条）：
// 顺序 日程 → 到期提醒 → 待办，同一件事只留在最靠前的那一卡。项目卡和工作台同一张，不参与去重。
/** 去掉 [文字](链接) 和 [[链接]] 的括号，只留显示的字 */
export const plainText = (t: string) => linkText(t.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"));

/** 比较用的键：链接只看显示的字（日程里就是这么显示的），去掉行首时间（09:30）、多余空白，不分大小写 */
export const todayKey = (text: string) => plainText(text).replace(/^\d{1,2}:\d{2}\s*/, "").replace(/\s+/g, " ").trim().toLowerCase();

/** 去掉 claimed（更靠前的卡片已经显示了的）里已有的，其余按原顺序留下；不改 claimed */
export function dropClaimed<T>(items: T[], text: (t: T) => string, claimed: Iterable<string>): T[] {
  const seen = new Set([...claimed].map(todayKey));
  return items.filter((t) => !seen.has(todayKey(text(t))));
}

/** 日程里已经显示的：今天排了起止时间的行动 / 待办的名字，做完的也在（打着勾，和 todayRows 的条件一致） */
export const scheduledToday = (items: { text: string; block: { date: string | null; start: string | null; end: string | null } }[], today: string): string[] =>
  items.filter((i) => i.block.date === today && i.block.start && i.block.end).map((i) => i.text);

/** 日程卡上次画出来的苹果日历事件名（每个库一份）：提醒、待办、项目卡去重时算进日程，不为此再请求日历（AUD-13） */
const shownEvents = new WeakMap<object, { today: string; titles: string[] }>();
/** 提醒、待办卡上次去重时用的是哪份事件名（没人用过就不用为它重画） */
const readAs = new WeakMap<object, { today: string; key: string }>();
/** 记下这次日程卡显示的苹果日历事件；提醒、待办卡已经按另一份事件名去过重时返回 true，它们要重画 */
export function rememberScheduleEvents(store: object, today: string, titles: string[]): boolean {
  shownEvents.set(store, { today, titles });
  const used = readAs.get(store);
  return used?.today === today && used.key !== titles.join("\n");
}
/** 日历模块注册：不发网络请求就能拿到的今天的事件名（本机快照、电脑同步来的共享快照）；没有就 null */
type ScheduleSource = (ctx: { store: object; today: string }) => Promise<string[] | null>;
let scheduleSource: ScheduleSource | null = null;
export const setScheduleSource = (f: ScheduleSource | null) => void (scheduleSource = f);
const priming = new WeakMap<object, { today: string; p: Promise<void> }>();
/** 提醒、待办卡去重前先用快照里的事件名打底：日程卡读到的和它一样就不用整卡重画第二遍 */
export function primeScheduleEvents(ctx: { store: object; today: string }): Promise<void> {
  if (shownEvents.get(ctx.store)?.today === ctx.today || !scheduleSource) return Promise.resolve();
  const cur = priming.get(ctx.store);
  if (cur?.today === ctx.today) return cur.p;
  const p = scheduleSource(ctx).then((titles) => {
    if (titles && shownEvents.get(ctx.store)?.today !== ctx.today) shownEvents.set(ctx.store, { today: ctx.today, titles });
  }).catch(() => {});
  priming.set(ctx.store, { today: ctx.today, p });
  return p;
}
export const scheduleEventsShown = (store: object, today: string): string[] => {
  const s = shownEvents.get(store);
  const titles = s?.today === today ? s.titles : [];
  readAs.set(store, { today, key: titles.join("\n") });
  return titles;
};

/** 日程 → 提醒 → 待办依次去重；每组内部本来就有的重复不动。返回提醒卡、待办卡要显示的 */
export function dedupToday<T extends { text: string }>(input: { scheduled: string[]; reminders: string[]; todos: T[] }) {
  const reminders = dropClaimed(input.reminders, (r) => r, input.scheduled);
  const front = [...input.scheduled, ...reminders];
  const todos = dropClaimed(input.todos, (t) => t.text, front);
  return { reminders, todos };
}
