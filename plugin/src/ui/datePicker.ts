import { setIcon } from "obsidian";
import { addDays, cnDate, diffDays, dow, isDate, logicalToday, monthCells, p2, shiftMonth, weekday } from "../day";
import { popup, isSheet } from "./popup";
import { slideIn } from "./slide";
// 选日期（参考 shadcn/ui Calendar + React Aria Calendar/DatePicker，MIT / Apache-2.0）：
// 一个月的格子（周一开头），上面左右翻月。可以不选的（待办），再点一下选中的那天就清掉。
// 待办、日历「换到哪天」、新建事件都用这一个，不用系统的 date 输入（各平台长得不一样，手机上是滚轮）。
// 日程用一格「日期」（dateRange）：点开一次月历，上面「开始」「结束」两格写着现在是哪几天、正在选哪一格。点一天是开始，接着点的是结束；
// 只想往后延，点「结束」那格再点一天；已经是几天的只想改开头，点「开始」那格再点一天，结束不变。选结束时点了更早的就从它重新开始。
// 键盘：方向键挪一天/一周，PageUp/PageDown 翻月，Shift+PageUp/PageDown 翻年，Home/End 到本周头尾，Enter/空格选中。

export interface DateGridOpts {
  value: string;
  today?: string;
  /** 可以不选：再点一下选中的那天，回调空串 */
  allowEmpty?: boolean;
  onPick: (day: string) => void;
}

export interface DateSpan {
  start: string;
  /** 最后一天（含） */
  end: string;
}

interface SpanGridOpts {
  span: DateSpan;
  today?: string;
  /** done：选完了（点了结束那天，或同一天点了两下）；false 是刚点第一下，先当只有这一天。返回实际算哪几天（有几点的整段挪），写在两格上 */
  onSpan: (span: DateSpan, done: boolean) => DateSpan;
}

/** 选一段日子的先后：先开始、再结束。at 是正在选哪一格，aim 是点了某一格 */
export function spanPicker(initial: DateSpan) {
  let sel = initial, at: "start" | "end" = "start";
  /** 点了「开始」那格、原来就是几天的：只改开头，结束不动 */
  let onlyStart = false;
  return {
    get sel() { return sel; },
    get at() { return at; },
    get hint() { return onlyStart ? "点新的开始那天，结束不变" : at === "start" ? "先点开始那天，再点结束那天" : "再点结束那天"; },
    aim(which: "start" | "end") { at = which; onlyStart = which === "start" && sel.end > sel.start; },
    /** 点了一天；返回选完没有 */
    pick(d: string): boolean {
      if (onlyStart && d <= sel.end) {
        sel = { start: d, end: sel.end };
        onlyStart = false;
        return true;
      }
      onlyStart = false;
      const done = at === "end" && d >= sel.start;
      sel = { start: done ? sel.start : d, end: d };
      at = done ? "start" : "end";
      return done;
    },
    /** 指到、按到这天时会选中哪几天；还在选开始时没有 */
    preview: (d: string): DateSpan | null => (at === "end" ? { start: sel.start, end: d > sel.start ? d : sel.start } : null),
  };
}

const monthOf = (d: string) => d.slice(0, 7);
const firstOf = (m: string) => `${m}-01`;

let gridSeq = 0;

/** 画在 parent 里的月历；返回要先聚焦的那一格 */
export function dateGrid(parent: HTMLElement, o: DateGridOpts | SpanGridOpts): HTMLElement {
  const today = o.today ?? logicalToday();
  const picker = "span" in o ? spanPicker(o.span) : null;
  let sel: DateSpan = "span" in o ? o.span : { start: o.value, end: o.value };
  let focus = isDate(sel.start) ? sel.start : today;
  let month = monthOf(focus);
  const pick = (d: string) => {
    if (!("span" in o)) return o.onPick(o.allowEmpty && d === o.value ? "" : d);
    const done = picker!.pick(d);
    sel = picker!.sel;
    focus = d;
    for (const c of cellsShown()) c.tabIndex = c.dataset.day === d ? 0 : -1;
    mark(sel);
    showEnds(o.onSpan(sel, done));
  };
  const cellsShown = () => Array.from(grid.querySelectorAll<HTMLElement>("button[data-day]"));
  /** 画上选中：一天是实底，一段是两头实底、中间连条 */
  const mark = ({ start, end }: DateSpan) => {
    for (const c of cellsShown()) {
      const d = c.dataset.day!;
      const on = !!start && d >= start && d <= end;
      const band = on && start < end;
      c.toggleClass("is-on", on);
      c.toggleClass("is-band", band);
      c.toggleClass("is-range-start", band && d === start);
      c.toggleClass("is-range-end", band && d === end);
      c.setAttribute("aria-selected", String(on));
    }
  };
  const box = parent.createDiv({ cls: "lh-date-grid" });
  // 选一段：「开始」「结束」两格，写着现在是哪天、正在选哪一格；点一格就改那一格
  let showEnds: (now: DateSpan) => void = () => {};
  if (picker) {
    const ends = box.createDiv({ cls: "lh-date-ends", attr: { role: "group", "aria-label": "选哪一天" } });
    const hint = box.createDiv({ cls: "lh-meta lh-date-hint", attr: { "aria-live": "polite" } });
    let now = sel;
    const cells = (["start", "end"] as const).map((which) => {
      const b = ends.createEl("button", { cls: "lh-date-end", attr: { type: "button" } });
      b.createSpan({ cls: "lh-date-end-k", text: which === "start" ? "开始" : "结束" });
      const day = b.createSpan({ cls: "lh-date-end-d" });
      b.onclick = () => { picker.aim(which); mark(sel); showEnds(now); };
      return { which, b, day };
    });
    showEnds = (next) => {
      now = next;
      for (const { which, b, day } of cells) {
        const on = picker.at === which;
        day.setText(cnDate(now[which]));
        b.toggleClass("is-on", on);
        b.setAttribute("aria-pressed", String(on));
      }
      hint.setText(picker.hint);
    };
    showEnds(sel);
  }
  const head = box.createDiv({ cls: "lh-date-head" });
  const prev = head.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": "上个月" } });
  setIcon(prev, "chevron-left");
  const title = head.createDiv({ cls: "lh-date-title", attr: { "aria-live": "polite" } });
  const next = head.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": "下个月" } });
  setIcon(next, "chevron-right");
  const grid = box.createDiv({ cls: "lh-date-days", attr: { role: "grid" } });
  const slideKey = `date-grid:${++gridSeq}`;
  let shown = month;
  const paint = (takeFocus: boolean) => {
    // 翻到别的月：日期格从翻的方向滑进来（星期表头不动；ui/slide.ts）
    const dir = Math.sign(month.localeCompare(shown));
    shown = month;
    const [y, m] = month.split("-");
    title.setText(`${y}年${+m}月`);
    grid.empty();
    const row0 = grid.createDiv({ cls: "lh-date-row", attr: { role: "row" } });
    for (const w of "一二三四五六日") row0.createDiv({ cls: "lh-date-wd", text: w, attr: { role: "columnheader", "aria-label": `周${w}` } });
    let target: HTMLElement | null = null;
    const cells = monthCells(month);
    for (let r = 0; r < 6; r++) {
      const row = grid.createDiv({ cls: "lh-date-row", attr: { role: "row" } });
      for (const d of cells.slice(r * 7, r * 7 + 7)) {
        const cls = ["lh-date-day"];
        const out = monthOf(d) !== month;
        const isToday = d === today;
        if (out) cls.push("is-out");
        if (isToday) cls.push("is-today");
        const b = row.createEl("button", {
          cls: cls.join(" "), text: String(+d.slice(8)),
          attr: {
            type: "button",
            role: "gridcell",
            tabindex: d === focus ? "0" : "-1",
            "aria-label": `${cnDate(d)} ${weekday(d)}${isToday ? "（今天）" : ""}`,
            ...(isToday ? { "aria-current": "date", "data-today": "" } : {}),
            ...(out ? { "data-outside-month": "" } : {}),
            "data-day": d,
          },
        });
        b.onclick = () => pick(d);
        if (d === focus) target = b;
      }
    }
    mark(sel);
    slideIn(() => Array.from(grid.children).slice(1) as HTMLElement[], dir, slideKey);
    if (takeFocus) target?.focus();
    return target;
  };
  const move = (day: string) => {
    focus = day;
    month = monthOf(day);
    paint(true);
  };
  prev.onclick = () => { month = shiftMonth(month, -1); focus = firstOf(month); paint(false); };
  next.onclick = () => { month = shiftMonth(month, 1); focus = firstOf(month); paint(false); };
  // 轮到选结束时，鼠标指到哪天、手指按到哪天、方向键走到哪天，就先连到哪天；手指滑到别的一天松开也算点了那天
  if (picker) {
    const dayAt = (e: PointerEvent) => {
      const el = e.pointerType === "mouse" ? (e.target as HTMLElement) : grid.ownerDocument.elementFromPoint(e.clientX, e.clientY);
      return el && grid.contains(el) ? el.closest<HTMLElement>("button[data-day]")?.dataset.day : undefined;
    };
    let from = "";
    const show = (d: string | undefined) => mark((d && picker.preview(d)) || sel);
    grid.addEventListener("pointerover", (e) => { if (e.pointerType === "mouse") show(dayAt(e)); });
    grid.addEventListener("pointerdown", (e) => { from = dayAt(e) ?? ""; if (e.pointerType !== "mouse") show(from); });
    grid.addEventListener("pointermove", (e) => { if (e.pointerType !== "mouse" && from) show(dayAt(e)); });
    grid.addEventListener("pointerup", (e) => {
      const d = dayAt(e), slid = e.pointerType !== "mouse" && !!from && !!d && d !== from;
      from = "";
      if (slid && picker.at === "end") pick(d);
    });
    grid.addEventListener("pointercancel", () => { from = ""; mark(sel); });
    grid.addEventListener("pointerleave", () => mark(sel));
    grid.addEventListener("focusin", (e) => show((e.target as HTMLElement).dataset.day));
  }
  grid.addEventListener("keydown", (e) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) move(addDays(focus, step[e.key]));
    else if (e.key === "PageUp" || e.key === "PageDown") {
      // Shift+PageUp/PageDown 翻年（参考 React Aria Calendar 键盘规范）
      const delta = (e.key === "PageUp" ? -1 : 1) * (e.shiftKey ? 12 : 1);
      const m = shiftMonth(monthOf(focus), delta);
      const last = +addDays(firstOf(shiftMonth(m, 1)), -1).slice(8);
      move(`${m}-${p2(Math.min(+focus.slice(8), last))}`);
    } else if (e.key === "Home") move(addDays(focus, -dow(focus)));
    else if (e.key === "End") move(addDays(focus, 6 - dow(focus)));
    else return;
    e.preventDefault();
  });
  return paint(false) ?? grid;
}

export interface DateField {
  el: HTMLButtonElement;
  value: string;
}

interface DateFieldOpts {
  value?: string;
  today?: string;
  label: string;
  placeholder?: string;
  allowEmpty?: boolean;
  cls?: string;
  onChange?: (day: string) => void;
}

function fieldButton(parent: HTMLElement, cls?: string) {
  const el = parent.createEl("button", { cls: `lh-date-field${cls ? ` ${cls}` : ""}`, attr: { type: "button", "aria-haspopup": "dialog", "aria-expanded": "false" } });
  setIcon(el.createSpan({ cls: "lh-date-field-icon" }), "calendar");
  return { el, text: el.createSpan({ cls: "lh-date-field-text" }) };
}

/** 点开月历浮层；draw 返回要先聚焦的那一格 */
function openGrid(el: HTMLElement, label: string, draw: (box: HTMLElement, close: () => void) => HTMLElement) {
  let first: HTMLElement | null = null;
  popup(el, "lh-date-pop", label, (box, close) => { first = draw(box, close); },
    { sheet: isSheet(), get initialFocus() { return first; } }); // 浮层画好后才读：聚焦选中的那天
}

/** 像输入框一样的按钮：显示「12月8日 周一」（空着显示 placeholder），点开选日期浮层 */
export function dateField(parent: HTMLElement, o: DateFieldOpts): DateField {
  const { el, text } = fieldButton(parent, o.cls);
  let value = "";
  const field: DateField = {
    el,
    get value() { return value; },
    set value(v: string) {
      value = isDate(v) ? v : "";
      text.setText(!value ? o.placeholder ?? "选日期" : `${cnDate(value)} ${weekday(value)}`);
      el.toggleClass("is-empty", !value);
      el.setAttribute("aria-label", `${o.label}：${value ? cnDate(value) : "没选"}`);
    },
  };
  field.value = o.value ?? "";
  el.onclick = () => openGrid(el, o.label, (box, close) => dateGrid(box, {
    value, today: o.today, allowEmpty: o.allowEmpty,
    onPick: (d) => { field.value = d; close(); o.onChange?.(d); },
  }));
  return field;
}

/** 「12月8日 周二」；几天的「12月8日 – 10日」「12月30日 – 1月2日」 */
export const spanText = ({ start, end }: DateSpan) =>
  start === end ? `${cnDate(start)} ${weekday(start)}` : `${cnDate(start)} – ${monthOf(start) === monthOf(end) ? `${+end.slice(8)}日` : cnDate(end)}`;

/** 日程的「日期」一格：点开月历，点一天就是那天，再点后面的一天连成一段。
 *  点第一下就先算数（只有一天的点别处、「完成」或再点它一下都行）；picked 在选完时叫，single 是只有一天 */
export function dateRange(parent: HTMLElement, o: DateSpan & {
  today?: string; label: string; cls?: string;
  /** 已经在浮层里的（事件浮层）：月历在这个元素下面原地展开，不再叠一层 */
  inlineAfter?: HTMLElement;
  /** 点了以后实际算哪几天（有几点的日程换日期时保留跨度）；done：选完了，false 是刚点第一下；before 是点之前的 */
  adjust?: (picked: DateSpan, done: boolean, before: DateSpan) => DateSpan;
  onChange?: () => void; picked?: (single: boolean) => void;
}): DateSpan {
  const { el, text } = fieldButton(parent, o.cls);
  let span: DateSpan = { start: o.start, end: o.end > o.start ? o.end : o.start };
  const show = () => {
    text.setText(spanText(span));
    el.setAttribute("aria-label", `${o.label}：${spanText(span)}`);
  };
  show();
  const draw = (box: HTMLElement, close: () => void) => {
    const finish = () => { close(); o.picked?.(span.start === span.end); };
    const target = dateGrid(box, {
      span, today: o.today,
      onSpan: (next, done) => {
        span = o.adjust?.(next, done, span) ?? next;
        show();
        o.onChange?.();
        if (done) finish();
        return span;
      },
    });
    const foot = box.createDiv({ cls: "lh-date-foot" });
    foot.createEl("button", { cls: "ls-btn-text", text: "完成", attr: { type: "button" } }).onclick = finish;
    return target;
  };
  el.onclick = () => {
    const after = o.inlineAfter;
    if (!after) return openGrid(el, o.label, draw);
    const old = after.nextElementSibling;
    const shut = (box: Element) => { box.remove(); el.setAttribute("aria-expanded", "false"); };
    if (old?.hasClass("lh-date-inline")) return shut(old);
    const box = createDiv({ cls: "lh-date-inline" });
    after.after(box);
    el.setAttribute("aria-expanded", "true");
    draw(box, () => { shut(box); el.focus(); }).focus();
  };
  return {
    get start() { return span.start; },
    /** 从外面改开头（要做的事里写了「明天」）：整段挪，长度不变 */
    set start(d: string) {
      if (!isDate(d)) return;
      span = { start: d, end: addDays(d, diffDays(span.end, span.start)) };
      show();
    },
    get end() { return span.end; },
    set end(d: string) { span = { start: span.start, end: isDate(d) && d > span.start ? d : span.start }; show(); },
  };
}
