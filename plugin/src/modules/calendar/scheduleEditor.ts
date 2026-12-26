// 编辑日程：和编辑提醒、编辑待办同一种弹窗（ui/draftModal.ts）。上面灰框加一条：要做的事 / 日期（点开月历点一天，或再点一天连成一段）/ 几点（不填就是全天；选了几天的固定全天，几点那一行收起来），右边日历和添加；
// 下面列出接下来两周这台设备能改的苹果日历事件，每行能改名字、哪天、几点，能删；换日期时几点不动，点一天是整段挪过去。改动攒着，点「完成」先在本机排好，停手后再同步。
// 主页日程卡的铅笔、日历页点空白处或拖出一段（带上那天、那段时间）都开这个。
// 没连苹果日历时灰框换成一句话 +「连接」；日历页点空白处这时开「编辑待办」（排了时间就是时间块，见 index.ts）。
import { setIcon, type App } from "obsidian";
import { leave } from "../../ui/leave";
import { dateRange } from "../../ui/datePicker";
import { isSheet } from "../../ui/popup";
import { DraftModal, dayTimes, readTimeRange, timeRange } from "../../ui/draftModal";
import { addDays } from "../../day";
import { parseQuickDate } from "../todo/todofile";
import { sameCalendar, type CalEvent } from "./caldav";
import { allDayOnly, eventRange, eventRangeChange, keepSpan, lastDay, timedRange, type EventChange } from "./evedit";
import type { CalendarService } from "./service";

/** 列出几天内的事件（今天起） */
const LIST_DAYS = 14;
const TIME_ERROR = "几点写成 15:00 和 16:00，结束要晚于开始";

interface Row {
  /** 日历里原来的那一条；新加的是 null */
  orig: CalEvent | null;
  text: string;
  day: string;
  /** 最后一天（含）；只有一天的和 day 一样 */
  last: string;
  start: string;
  end: string;
  calendar: string;
  deleted: boolean;
  /** 已经提交（一次「完成」里后面的出错时，重试不重复写） */
  saved: boolean;
}

function rowOf(e: CalEvent): Row {
  const { day, last, from, to } = eventRange(e);
  return { orig: e, text: e.title, day, last, start: from, end: to, calendar: e.calendar, deleted: false, saved: false };
}

const isNew = (r: Row) => !r.orig;
function changed(r: Row) {
  if (r.saved) return false;
  const o = r.orig;
  if (!o) return true;
  if (r.deleted) return true;
  const base = rowOf(o);
  return r.text !== base.text || r.day !== base.day || r.last !== base.last || r.start !== base.start || r.end !== base.end;
}

/** 一条已有事件改成什么样；时间不对返回 null */
function changeOf(r: Row, e: CalEvent): EventChange | null {
  const ch = eventRangeChange(e, { day: r.day, last: r.last, from: r.start, to: r.end });
  if (ch && r.text !== e.title) ch.title = r.text;
  return ch;
}

/** 跨多天（固定全天）；跨夜的、日历里原来就带几点的不算 */
const multi = (r: Pick<Row, "orig" | "day" | "last" | "start" | "end">) => allDayOnly(r.orig, { day: r.day, last: r.last, from: r.start, to: r.end });

/** 新加的一条几点对不对：都不填、跨多天是全天；只填开始、看不懂、结束不晚于开始都不行（跨夜的 last 已经是第二天） */
function newRange(r: Row): "allDay" | { start: string; end: string } | null {
  if (multi(r)) return "allDay";
  if (r.last > r.day) return timedRange(r.day, r.start, r.last, r.end);
  const t = readTimeRange(r.start, r.end);
  return t === "empty" ? "allDay" : t?.end ? timedRange(r.day, t.start, r.last, t.end) : null;
}

export interface ScheduleEditorOpts {
  today: string;
  svc: CalendarService;
  /** 上次放进的日历 */
  calendar: string;
  rememberCalendar(name: string): Promise<void>;
  /** 灰框先填好（日历页点的那天、那段时间） */
  prefill?: { date: string; start?: string; end?: string };
  /** 没连苹果日历时灰框里的「连接」 */
  connect(): void;
  onDone(): void;
}

export class ScheduleEditor extends DraftModal {
  private rows: Row[] = [];
  private calendars: string[] = [];
  private loadError = "";
  private closed = false;
  /** 添加框里打了字没按「添加」的，点「完成」时先当作添加 */
  private readDraft: () => Row | null = () => null;

  constructor(app: App, private o: ScheduleEditorOpts) {
    super(app);
  }

  async onOpen() {
    this.frame("编辑日程");
    this.modalEl.addClass("lh-dated-editor");
    const { svc, today } = this.o;
    await svc.ready;
    if (this.closed) return;
    // 添加栏不等网络。先用本机的日历偏好，后台只补列表，不重画正在输入的表单。
    this.calendars = [...new Set([svc.ownName, ...svc.editable()])];
    this.paint();
    this.focusContent(this.body.querySelector<HTMLElement>(".lh-ed-name") ?? undefined);
    if (!svc.connected) return;
    const to = addDays(today, LIST_DAYS - 1);
    const fill = (events: CalEvent[]) => {
      if (this.closed) return;
      const existing = new Set(this.rows.map((r) => r.orig?.uid));
      const rows = events.filter((e) => !e.lock && e.source === "caldav" && svc.canEdit(e.calendar)
        && !e.uid.startsWith("lifesystem-block-") && e.end.slice(0, 10) >= today && !existing.has(e.uid));
      this.rows.push(...rows.sort((a, b) => a.start.localeCompare(b.start)).map(rowOf));
      this.paintList();
    };
    try {
      const result = await svc.displayEvents(today, to, false);
      fill(result.events);
      if (result.updating) {
        const events = await result.updating;
        if (this.closed || this.isDirty() || this.body.querySelector(".lh-ed-rows :focus")) return;
        this.rows = [];
        fill(events);
      }
    } catch (err) {
      if (this.closed) return;
      this.loadError = (err as Error).message;
      this.body.createDiv({ cls: "lh-ed-err lh-meta", text: "读取日历失败：" + this.loadError });
    }
  }

  onClose() {
    this.closed = true;
    this.contentEl.empty();
    this.o.onDone();
  }

  protected isDirty() {
    return this.rows.some(changed) || !!this.body?.querySelector<HTMLInputElement>(".lh-ed-name")?.value.trim();
  }

  protected async save() {
    const rows = this.rows.filter(changed);
    const draft = this.readDraft();
    if (draft) rows.push(draft); // 最后再提交输入框，其他行报错时重试不会重复新建
    const { svc } = this.o;
    // 先全部查过，再删（要等网络，可能失败），最后才排队写：中途停下时，还在列表里的都没提交，接着改照样算数
    const writes = rows.filter((r) => !r.deleted).map((r) => {
      if (!r.text.trim()) throw new Error("要做的事不能空着");
      const t = r.orig ? null : newRange(r), ch = r.orig ? changeOf(r, r.orig) : null;
      if (!t && !ch) throw new Error(`「${r.text}」：${TIME_ERROR}`);
      return { r, t, ch };
    });
    for (const r of rows) if (r.deleted && r.orig) {
      await svc.deleteEvent(r.orig);
      r.saved = true;
    }
    let calendar = "";
    for (const { r, t, ch } of writes) {
      if (t) {
        svc.queueCreate(r.calendar, {
          title: r.text, date: r.day, endDate: r.last, allDay: t === "allDay",
          ...(t === "allDay" ? {} : { start: t.start.slice(11), end: t.end.slice(11) }),
        });
        calendar ||= r.calendar;
      } else if (ch && Object.keys(ch).length) svc.queueEdit(r.orig!, ch);
      r.saved = true;
    }
    if (calendar) void this.o.rememberCalendar(calendar).catch(() => {});
  }

  private paint() {
    this.body.empty();
    if (!this.o.svc.connected) this.offline();
    else this.addRow();
    if (this.loadError) this.body.createDiv({ cls: "lh-ed-err lh-meta", text: "读取日历失败：" + this.loadError });
    this.paintList();
  }

  private paintList() {
    this.body.querySelector(".lh-ed-rows")?.remove();
    const list = this.body.createDiv({ cls: "lh-ed-rows" });
    this.foldRows(list, "schedule", this.rows.filter((r) => !r.deleted && !(r.saved && isNew(r))), (list, r) => this.row(list, r));
  }

  /** 没连苹果日历：灰框里一句话 +「连接」 */
  private offline() {
    this.foot.hide(); // 没有可以记下的东西，只留「连接」
    const add = this.body.createDiv({ cls: "lh-ed-add lh-ed-offline" });
    add.createSpan({ cls: "lh-meta", text: "未连接苹果日历" });
    const btn = add.createEl("button", { cls: "ls-btn-primary", text: "连接", attr: { type: "button" } });
    btn.onclick = () => {
      this.dismiss();
      this.o.connect();
    };
  }

  /** 灰框：要做的事 / 左边「日期」「几点」两行；右边放进哪个日历、添加 */
  private addRow() {
    const { today, prefill } = this.o;
    const add = this.body.createDiv({ cls: "lh-ed-add is-schedule" });
    const name = add.createEl("input", { cls: "lh-ed-name", attr: { type: "text", placeholder: "要做的事，如：明天 15:00-16:00 开会", enterkeyhint: "done", "aria-label": "要做的事" } });
    const fields = add.createDiv({ cls: "lh-ed-add-fields" });
    const [dayLine, timeLine] = ["日期", "几点"].map((text) => {
      const line = fields.createDiv({ cls: "lh-ed-when" });
      line.createSpan({ cls: "lh-label", text });
      return line;
    });
    const day = prefill?.date ?? today;
    const days = dateRange(dayLine, {
      start: day, end: day, today, label: "日期", cls: "lh-ed-date",
      onChange: () => (times.days(), check()),
      picked: (single) => single && !isSheet() && from.focus(), // 只有一天的接着填几点（手机上不弹键盘）
    });
    const range = timeRange(timeLine, "几点开始（不填就是全天）", "几点结束", { start: prefill?.start, end: prefill?.end });
    const { from, to } = range;
    const times = dayTimes(range, () => multi({ orig: null, day: days.start, last: days.end, start: from.value, end: to.value }), timeLine);
    let calSel: HTMLSelectElement | null = null;
    if (this.calendars.length > 1) {
      const calBox = fields.createEl("label", { cls: "lh-ed-calbox" });
      calBox.createSpan({ cls: "lh-label", text: "日历" });
      calSel = calBox.createEl("select", { cls: "dropdown lh-ed-cal", attr: { "aria-label": "放进哪个日历" } });
      for (const c of this.calendars) calSel.createEl("option", { value: c, text: c });
      calSel.value = this.calendars.includes(this.o.calendar) ? this.o.calendar : this.o.svc.ownName;
    }
    const btn = fields.createEl("button", { cls: "ls-btn", text: "添加", attr: { type: "button" } });
    const err = add.createDiv({ cls: "lh-ed-err lh-meta" });
    const draft = (): Row => {
      const q = parseQuickDate(name.value, today), start = from.value.trim(), end = to.value.trim();
      return {
        // 选了几天又在文字里写了几点：几点填不进去，留在文字里
        orig: null, text: q.time && !start ? name.value.trim() : q.text, day: days.start,
        last: days.end > days.start ? days.end : lastDay(days.start, start, end), start, end,
        calendar: calSel?.value ?? this.o.svc.ownName, deleted: false, saved: false,
      };
    };
    const check = () => {
      const r = draft();
      const bad = !newRange(r);
      err.setText(bad ? TIME_ERROR : "");
      btn.disabled = !r.text || bad;
    };
    // 要做的事里写了日子、时间段：打字时填进哪天、几点；离开输入框时从文字里去掉，只留要做的事
    name.addEventListener("input", () => {
      const q = parseQuickDate(name.value, today);
      if (q.due) days.start = q.due;
      if (q.time && days.end === days.start) [from.value, to.value] = [q.time.start, q.time.end];
      times.sync();
      check();
    });
    name.addEventListener("change", () => {
      const q = parseQuickDate(name.value, today);
      if ((q.due || q.time) && !(q.time && !from.value)) name.value = q.text;
    });
    for (const box of [from, to]) box.addEventListener("input", check);
    check();
    const submit = () => {
      if (btn.disabled) return;
      this.rows.unshift(draft());
      this.paint();
      this.body.querySelector<HTMLElement>(".lh-ed-name")?.focus(); // 接着加下一条
    };
    this.readDraft = () => {
      if (name.value.trim() && !newRange(draft())) throw new Error(TIME_ERROR);
      return btn.disabled ? null : draft();
    };
    btn.onclick = submit;
    for (const box of [name, from, to]) box.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) submit();
    });
  }

  /** 一行：要做的事、日期、几点（全天的写「全天」，填了就变成有几点的）、删除。改了只记在 row 上，「完成」时一起写 */
  private row(parent: HTMLElement, r: Row) {
    const row = parent.createDiv({ cls: "lh-ed-row" + (r.orig ? "" : " is-new") });
    const text = row.createEl("input", { cls: "lh-ed-rname", attr: { type: "text", value: r.text, "aria-label": "要做的事" } });
    text.addEventListener("input", () => (r.text = text.value.trim()));
    // 日历名跟在名字后面（手机上和名字同一行，哪天、几点在第二行）
    if (this.calendars.length > 1 || !sameCalendar(r.calendar, this.o.svc.ownName)) row.createSpan({ cls: "ls-tag lh-pill lh-ed-calname", text: r.calendar });
    const controls = row.createDiv({ cls: "lh-ed-controls" });
    const days = dateRange(controls, {
      start: r.day, end: r.last, today: this.o.today, label: `日期：${r.text}`, cls: "lh-ed-date",
      adjust: (picked, done, before) => keepSpan(picked, done, before, r.start, r.end),
      onChange: () => { [r.day, r.last] = [days.start, days.end]; times.days(); },
    });
    const range = timeRange(controls, `开始时间：${r.text}`, `结束时间：${r.text}`, { start: r.start, end: r.end });
    range.from.addEventListener("input", () => (r.start = range.from.value.trim()));
    range.to.addEventListener("input", () => (r.end = range.to.value.trim()));
    const times = dayTimes(range, () => multi(r));
    const del = row.createEl("button", { cls: "ls-btn-icon lh-ed-del", attr: { type: "button", "aria-label": `删除：${r.text}` } });
    setIcon(del, "trash-2");
    del.onclick = async () => {
      del.disabled = true;
      await leave(row);
      if (r.orig) r.deleted = true;
      else this.rows.splice(this.rows.indexOf(r), 1);
      this.paint();
    };
  }
}

