import { dateRange } from "../../ui/datePicker";
import { noticeButton } from "../../ui/noticeButton";
// 日历上点已有的事：eventPopup（苹果日历事件）/ planPopup（时间块）— 编辑和只读详情。
//   新建不在这里：主页日程卡和日历页点空白处都开「编辑日程」（scheduleEditor.ts）。
import { Notice } from "obsidian";
import { dayTimes } from "../../ui/draftModal";
import { isSheet, popup } from "../../ui/popup";
import type { CalEvent } from "./caldav";
import { eventRange, eventRangeChange, keepSpan, LOCK_TEXT, spansDays, type EventChange } from "./evedit";
import type { CalendarService } from "./service";
import { cnDate, weekday, logicalToday } from "../../day";
import { readTime, toHm } from "../../blocks";

export interface CalendarPreference {
  last: string;
  remember(calendar: string): Promise<void>;
  /** 打开插件设置（打不开设置的地方没有，比如示例库） */
  openSettings?: () => void;
}

const TIME_ERROR = "请输入有效的起止时间（HH:MM），结束晚于开始，最晚 24:00";

function timeInputs(row: HTMLElement, from: string, to: string) {
  const field = (label: string, value: string) => {
    const box = row.createEl("label", { cls: "lh-ne-field" });
    box.createSpan({ cls: "lh-ne-label", text: label });
    return box.createEl("input", { cls: "lh-cal-time-input", attr: { value, type: "text", inputmode: "numeric", placeholder: "HH:MM", autocomplete: "off" } });
  };
  const start = field("开始", from);
  const end = field("结束", to);
  const read = (): [number, number] | null => {
    const s = readTime(start.value), e = readTime(end.value);
    return s !== null && e !== null && e > s ? [s, e] : null;
  };
  return { wrap: row, start, end, read };
}

function calendarField(parent: HTMLElement) {
  const row = parent.createEl("label", { cls: "lh-cal-fields" });
  row.createSpan({ cls: "lh-ne-label", text: "日历" });
  return row.createEl("select", { cls: "dropdown" });
}

async function fillCalendars(
  select: HTMLSelectElement, svc: CalendarService, preferred: string,
  warn: (message: string) => void, current?: string,
) {
  const add = (name: string) => select.createEl("option", { value: name, text: name });
  const names = new Set([svc.ownName]);
  if (current) names.add(current);
  for (const name of names) add(name);
  if (current) select.value = current;
  if (!svc.connected || !svc.editable().length) return true;
  select.disabled = true;
  try {
    const calendars = await svc.calendars();
    for (const name of new Set(calendars.map((c) => c.name)))
      if (!names.has(name) && svc.canEdit(name)) add(name);
    if ([...select.options].some((o) => o.value === preferred)) select.value = preferred;
    select.disabled = false;
    return true;
  } catch (err) {
    warn("读取日历失败：" + (err as Error).message);
    return false;
  }
}

function calendarWarning(form: HTMLElement) {
  const status = form.createDiv({ cls: "lh-ne-err", attr: { role: "status" } });
  return (message: string) => status.setText(message);
}

async function remember(preference: CalendarPreference | undefined, calendar: string) {
  if (!preference) return;
  try {
    await preference.remember(calendar);
  } catch (err) {
    new Notice("日程已记下。保存默认日历失败：" + (err as Error).message);
  }
}

function timelinePopup(anchor: HTMLElement, label: string, build: Parameters<typeof popup>[3], onClose?: () => void, point?: { x: number; y: number } | null) {
  return popup(anchor, "lh-cal-pop lh-ev-pop", label, build, { side: true, sheet: isSheet(), point, onClose });
}

function editor(el: HTMLElement, close: () => void, label: string) {
  const form = el.createEl("form", { cls: "lh-cal-editor" });
  const head = form.createDiv({ cls: "lh-ev-head" });
  const body = form.createDiv({ cls: "lh-ev-body" });
  const actions = (save: () => Promise<void>, before?: (row: HTMLElement) => void) => {
    const err = body.createDiv({ cls: "lh-ne-err", attr: { "aria-live": "polite" } });
    const row = form.createDiv({ cls: "lh-cal-editor-actions" });
    before?.(row);
    const cancel = row.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } });
    cancel.onclick = close;
    const submit = row.createEl("button", { cls: "ls-btn-primary", text: label, attr: { type: "submit" } });
    const run = async (fn: () => Promise<void>) => {
      if (submit.disabled) return;
      err.setText("");
      const buttons = [...row.querySelectorAll("button")];
      buttons.forEach((b) => b.disabled = true);
      try {
        await fn();
      } catch (e) {
        err.setText((e as Error).message);
      } finally {
        buttons.forEach((b) => b.disabled = false);
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      void run(save);
    };
    form.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing || !(e.target instanceof HTMLInputElement)) return;
      e.preventDefault();
      if (!submit.disabled) form.requestSubmit();
    });
    return run;
  };
  return { form, head, body, actions };
}

/** 浮窗顶上的日期行：「11月10日 周二」 */
function whenLine(parent: HTMLElement, text: string) {
  parent.createDiv({ cls: "lh-ev-when", text });
}
const dayText = (d: string) => `${cnDate(d)} ${weekday(d)}`;

function eventTitle(form: HTMLElement, initial = "") {
  return form.createEl("input", { cls: "lh-cal-edit-title", attr: { type: "text", value: initial, placeholder: "标题", "aria-label": "标题", autocomplete: "off", required: "" } });
}

/** 点日历事件，保持全天事件的日期语义与外部跨日事件的原始结束日期。 */
export function eventPopup(anchor: HTMLElement, e: CalEvent, svc: CalendarService, refresh: () => void, preference?: CalendarPreference, point?: { x: number; y: number } | null) {
  const { day, last: endDay, from, to } = eventRange(e);
  timelinePopup(anchor, e.title, (el, close) => {
    const when = e.allDay
      ? `${cnDate(day)}${endDay === day ? "" : "–" + cnDate(endDay)} 全天`
      : endDay === day ? dayText(day) : `${cnDate(day)}–${cnDate(endDay)}`;
    if (e.lock) {
      const card = el.createDiv({ cls: "lh-cal-editor" });
      const head = card.createDiv({ cls: "lh-ev-head" });
      head.createDiv({ cls: "lh-ev-head-title", text: e.title });
      whenLine(head, e.allDay ? when : endDay === day ? `${when} ${from}–${to}` : `${cnDate(day)} ${from}–${cnDate(endDay)} ${to}`);
      const body = card.createDiv({ cls: "lh-ev-body" });
      const cal = calendarField(body);
      cal.createEl("option", { text: e.calendar });
      cal.disabled = true;
      // 电脑同步来的快照只读；在设置里连接这台设备后就能改（主页上不放连接按钮）
      const foot = card.createDiv({ cls: "lh-ev-lock" });
      foot.createSpan({ text: LOCK_TEXT[e.lock] });
      const settings = preference?.openSettings;
      if (settings && (e.lock === "calendar" || e.lock === "snapshot")) foot.createEl("button", { cls: "ls-btn", text: "去设置", attr: { type: "button" } }).onclick = () => { close(); settings(); };
      return;
    }
    const { head, body, actions } = editor(el, close, "记下");
    whenLine(head, when);
    const title = eventTitle(body, e.title);
    // 日期：点开月历点一天是整段挪过去，再点一天连成一段；有几点的几点不动。浮层里不能再叠一层浮层（会把这个关掉），月历在下面原地展开
    const dateRow = body.createDiv({ cls: "lh-cal-fields" });
    dateRow.createSpan({ cls: "lh-ne-label", text: "日期" });
    const days = dateRange(dateRow, {
      start: day, end: endDay, today: logicalToday(), label: "日期", inlineAfter: dateRow,
      adjust: (picked, done, before) => keepSpan(picked, done, before, range.start.value, range.end.value),
      onChange: () => times.days(),
    });
    const range = timeInputs(body.createDiv({ cls: "lh-ne-times" }), from, to);
    const times = dayTimes({ wrap: range.wrap, from: range.start, to: range.end }, () => spansDays({ day: days.start, last: days.end, from: range.start.value, to: range.end.value }));
    const cal = calendarField(body);
    void fillCalendars(cal, svc, e.calendar, calendarWarning(body), e.calendar);
    const save = async () => {
      const name = title.value.trim();
      if (!name) return title.focus();
      const ch: EventChange | null = eventRangeChange(e, { day: days.start, last: days.end, from: range.start.value, to: range.end.value });
      if (!ch) throw new Error(TIME_ERROR);
      if (name !== e.title) ch.title = name;
      const calendar = cal.value;
      if (Object.keys(ch).length || calendar !== e.calendar) {
        try {
          if (calendar === e.calendar) svc.queueEdit(e, ch);
          else {
            await svc.pending.beforeRemote(e);
            await svc.editEvent(e, ch, calendar);
          }
        } catch (err) {
          close();
          refresh();
          new Notice((err as Error).message, 7000);
          return;
        }
        if (calendar !== e.calendar) await remember(preference, calendar);
        refresh();
      }
      close();
    };
    const run = actions(save, (row) => {
      const del = row.createEl("button", { cls: "ls-btn-text lh-ev-del", text: "删除…", attr: { type: "button" } });
      let confirmed = false;
      del.onclick = () => {
        if (!confirmed) {
          confirmed = true;
          del.setText("确认删除");
          del.addClass("ls-btn-danger");
          return;
        }
        void run(async () => {
          try {
            const undo = await svc.deleteEvent(e);
            const content = document.createDocumentFragment();
            content.createSpan({ text: `已删除「${e.title}」 ` });
            const button = noticeButton(content, "撤回");
            const notice = new Notice(content, 10000);
            button.onclick = async (ev) => {
              ev.stopPropagation();
              button.disabled = true;
              try {
                await undo();
                notice.hide();
              } catch (err) {
                new Notice((err as Error).message, 7000);
                button.disabled = false;
              } finally {
                refresh();
              }
            };
          } catch (err) {
            new Notice((err as Error).message, 7000);
          }
          close();
          refresh();
        });
      };
    });
  }, undefined, point);
}
export function planPopup(anchor: HTMLElement, o: {
  title: string; date: string; start: string; end: string; project?: { name: string; open(): void };
  point?: { x: number; y: number } | null;
  /** 块太短、勾不好点时的兜底（AUD-61） */
  done?: { value: boolean; toggle(): Promise<void> };
  /** 从时间轴上拿下来，回到待排 */
  unschedule(): Promise<void>;
  save(start: number, end: number): Promise<void>;
}) {
  timelinePopup(anchor, o.title, (el, close) => {
    const { head, body, actions } = editor(el, close, "记下");
    head.createDiv({ cls: "lh-ev-head-title", text: o.title });
    whenLine(head, dayText(o.date));
    const times = timeInputs(body.createDiv({ cls: "lh-ne-times" }), o.start, o.end);
    body.createDiv({ cls: "lh-meta", text: "只能排在一天里。跨几天的事加成日程" });
    if (o.project) {
      const link = body.createEl("a", { cls: "lh-ev-proj", text: o.project.name, href: "#" });
      link.onclick = (e) => {
        e.preventDefault();
        close();
        o.project!.open();
      };
    }
    const done = o.done;
    const run = actions(async () => {
      const range = times.read();
      if (!range) throw new Error(TIME_ERROR);
      if (toHm(range[0]) !== o.start || toHm(range[1]) !== o.end) await o.save(...range);
      close();
    }, (row) => {
      // 改这一块本身的两个操作靠左成一组，和右边的「取消 · 保存」分开（手机底部弹层里单独占一行）
      const side = row.createDiv({ cls: "lh-cal-editor-side" });
      const back = side.createEl("button", { cls: "ls-btn-text", text: "移回待排", attr: { type: "button" } });
      back.onclick = () => void run(async () => {
        await o.unschedule();
        close();
      });
      if (!done) return;
      const btn = side.createEl("button", { cls: "ls-btn-text", text: done.value ? "标为未完" : "标为做完", attr: { type: "button" } });
      btn.onclick = () => void run(async () => {
        await done.toggle();
        close();
      });
    });
  }, undefined, o.point);
}
