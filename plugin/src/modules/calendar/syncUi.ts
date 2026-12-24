import { Notice } from "obsidian";
import type { CardContext } from "../../cards";
import { projectService } from "../projects/service";
import { TODO_PATH, parseTodos } from "../todo/todofile";
import { CalendarService } from "./service";
import { calendarItems, type Item } from "./items";
import { renderLegend } from "./legend";
import type { CalEvent } from "./caldav";
import type { CalendarPreference } from "./eventUi";
import { ScheduleEditor } from "./scheduleEditor";
import { TodoEditor } from "../todo/editor";
import { withoutBlockMirrors } from "./layout";
import { slashDate, localDate } from "../../day";
import { infoTip } from "../../ui/info";
import { calendarOf as svc } from "./account";
import { openConnectCalendar } from "./connectUi";

export function calendarPreference(ctx: CardContext): CalendarPreference {
  const plugin = ctx.plugin;
  const setting = (ctx.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
  return {
    ...(setting ? { openSettings: () => { setting.open(); setting.openTabById(plugin.manifest.id); } } : {}),
    last: plugin.settings.lastEventCalendar ?? svc(ctx).ownName,
    remember: async (name) => {
      if (plugin.settings.lastEventCalendar === name) return;
      plugin.settings.lastEventCalendar = name;
      await plugin.saveSettings();
    },
  };
}

export function refreshEvents(ctx: CardContext) {
  ctx.refresh();
  ctx.refresh("today-time");
}

let errorShown = "";

export interface Data {
  events: CalEvent[];
  items: Item[];
}

/** 比较展示用字段（忽略 raw / href / etag）：本机快照已剥离原文，后台刷新读回内容一致时不触发整卡重画 */
function sameDisplayEvents(a: CalEvent[], b: CalEvent[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x.uid !== y.uid || x.title !== y.title || x.start !== y.start || x.end !== y.end
      || x.allDay !== y.allDay || x.calendar !== y.calendar || x.color !== y.color
      || x.own !== y.own || x.source !== y.source || x.lock !== y.lock) return false;
  }
  return true;
}

export async function load(ctx: CardContext, from: string, to: string, fresh = false, button?: HTMLElement, onSync?: () => void, needItems = false): Promise<Data> {
  let events: CalEvent[] = [];
  const failed = (e: unknown) => {
    const msg = (e as Error).message;
    if (msg !== errorShown) new Notice("日历：" + msg, 8000);
    errorShown = msg;
  };
  try {
    const result = await svc(ctx).displayEvents(from, to, fresh);
    events = result.events;
    if (result.updating) {
      button?.addClass("is-syncing");
      void result.updating.then((updated) => {
        errorShown = "";
        if (!sameDisplayEvents(updated, events)) refreshEvents(ctx);
      }, failed).finally(() => {
        button?.removeClass("is-syncing");
        onSync?.();
      });
    } else {
      errorShown = "";
      if (fresh) refreshEvents(ctx);
    }
  } catch (e) { failed(e); onSync?.(); }
  // 只有月视图需要任务点（items）；日 / 周视图和今天日程卡走 loadPlan，不读项目和待办
  if (!needItems) return { events, items: [] };
  const [{ doing }, todoText] = await Promise.all([
    projectService(ctx.store).load(),
    ctx.store.read(TODO_PATH).catch(() => null),
  ]);
  const todos = parseTodos(todoText);
  const items = calendarItems(doing, from, to, todos);
  const blocks = items.flatMap((i) => i.blockKey ? [{ key: i.blockKey, date: i.date }] : []);
  return { events: withoutBlockMirrors(events, blocks), items };
}

/** 加日程：连了苹果日历开「编辑日程」，没连开「编辑待办」（排了时间就是时间块）。主页日程卡的铅笔、日历页点空白处、拖出一段都走这里 */
export function openScheduleEditor(ctx: CardContext, trigger?: HTMLElement | null, prefill?: { date: string; start?: string; end?: string }, onClose?: () => void) {
  const s = svc(ctx);
  const done = () => (refreshEvents(ctx), ctx.refresh("todo"), onClose?.());
  if (prefill && !s.connected) return new TodoEditor(ctx.app, ctx.store, ctx.today, done, prefill).open(trigger);
  const pref = calendarPreference(ctx);
  new ScheduleEditor(ctx.app, {
    today: ctx.today, svc: s, calendar: pref.last, rememberCalendar: pref.remember, prefill, onDone: done,
    connect: () => openConnectCalendar(ctx, null, () => openScheduleEditor(ctx, null, prefill)),
  }).open(trigger);
}

/** 日历卡片上的一行：没连上、读不到时才有（正常的同步时间在页脚） */
export function syncLine(el: HTMLElement, s: CalendarService) {
  const t = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
  const subLine = () => {
    const subs = s.subStatus();
    const bad = subs.filter((x) => x.error);
    const skipped = subs.flatMap((x) => x.skipped);
    if (!bad.length && !skipped.length) return;
    const sl = el.createDiv({ cls: "lh-cal-sync is-error" });
    for (const x of bad) sl.createDiv({ text: `${x.error}${x.lastOk ? `。显示 ${t(x.lastOk)} 的数据` : ""}` });
    if (skipped.length) sl.createDiv({ text: `订阅日历里有 ${skipped.length} 个重复规则展开不了，没有显示：${skipped.slice(0, 3).join("、")}${skipped.length > 3 ? "…" : ""}` });
  };
  // 没连接苹果日历：日历页不提示、不放连接按钮，连接在设置 → 日历（和「开始」同步日历那一步）
  if (!s.connected) {
    subLine();
    return;
  }
  // 正常时不占一行：上次同步写在页脚（syncFoot）
  if (s.lastError) {
    el.createDiv({ cls: "lh-cal-sync is-error" }).createSpan({ text: `读取苹果日历失败：${s.lastError}` });
  } else if (s.lastSources === 0) {
    el.createDiv({ cls: "lh-cal-sync is-error" }).createSpan({ text: "已连上，但没找到日历" });
  }
  subLine();
}

const SHARED_STALE_MS = 48 * 3600_000;
export function sharedFootText(updatedAt: number, now = Date.now()): string {
  const d = new Date(updatedAt);
  if (now - updatedAt > SHARED_STALE_MS) return `电脑上次同步于 ${slashDate(localDate(d))}，可能不是最新`;
  return `电脑上次同步于 ${d.toTimeString().slice(0, 5)}`;
}

/** 日历卡片页脚：图例（仅当天有固定时刻提醒线时出现）+ 右边同步时间，能改哪些日历收进 ①（界面规则：更新时间只在页脚出现一次） */
export function syncFoot(el: HTMLElement, s: CalendarService, showReminder = false) {
  const legend = renderLegend(el, showReminder);
  if (!s.connected) {
    if (s.sharedUpdatedAt === null) return legend;
    // 只读快照：在设置里给这台设备也连上，就能在这里新建、修改（多端各自连接）
    legend.createSpan({ cls: "lh-cal-synced", text: sharedFootText(s.sharedUpdatedAt) });
    return legend;
  }
  if (s.lastError || s.lastSources === 0) return legend;
  const foot = legend.createSpan({ cls: "lh-cal-synced" });
  const label = foot.createSpan();
  const status = () => s.pending.size
    ? (s.pending.error ? "同步失败，点刷新重试" : `待同步 ${s.pending.size} 条`)
    : s.lastSync ? `上次同步 ${new Date(s.lastSync).toTimeString().slice(0, 5)}` : "正在读苹果日历…";
  label.appendText(status());
  if (s.pending.size) s.pending.changed = () => {
    label.setText(status());
    if (!s.pending.size) s.pending.changed = () => {};
  };
  const ed = s.editable();
  infoTip(foot, ed.length ? `能改：${ed.join("、")}，别的日历只读` : "苹果日历只读；在设置里勾了的日历能改", "哪些日历能改");
  return legend;
}
