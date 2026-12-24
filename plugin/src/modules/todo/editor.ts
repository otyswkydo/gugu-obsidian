// 编辑待办：和编辑提醒、编辑习惯同一种弹窗（ui/draftModal.ts）。上面灰框加一条：要做的事 / 哪天 + 几点 + 添加；
// 下面列出没做完的待办，每行能改要做的事、哪天、几点、备注，能删。改动攒着，点「完成」才一次写进 整理/21 日程/待办.md。
// 要做的事开头或最后写「明天」「周五」「11/20」「15:00-16:00」会填进哪天、几点。
// 几点要写起止：填了就存成时间块（⏳ 哪天 🕐 起-止），出现在日程和日历时间轴上；没选哪天算今天。
import { setIcon, type App } from "obsidian";
import { noteFold } from "../../ui/noteFold";
import { leave } from "../../ui/leave";
import { dateField } from "../../ui/datePicker";
import { DraftModal, readTimeRange, timeRange } from "../../ui/draftModal";
import { mustBeLocal, type Store } from "../../store";
import { setTime } from "../../blocks";
import { TODO_PATH, addTodo, editTodo, parseQuickDate, parseTodos, removeTodo, todoDay, todoView, type Todo } from "./todofile";

interface Row {
  /** 文件里原来的那一条；新加的是 null */
  orig: Todo | null;
  text: string;
  day: string;
  start: string;
  end: string;
  note: string;
  deleted: boolean;
  /** 备注点开着（默认都收着） */
  noteOpen: boolean;
}

const TIME_ERROR = "几点写成 15:00 和 16:00，结束要晚于开始";
const rowOf = (t: Todo): Row => ({ orig: t, text: t.text, day: todoDay(t) ?? "", start: t.block.start ?? "", end: t.block.end ?? "", note: t.note, deleted: false, noteOpen: false });
const changed = (r: Row) => !r.orig || r.deleted || r.text !== r.orig.text || r.day !== (todoDay(r.orig) ?? "") || r.start !== (r.orig.block.start ?? "") || r.end !== (r.orig.block.end ?? "") || r.note !== r.orig.note;

/** 一行的时间：起止都有才是时间块；只填一格不行 */
function slotOf(r: Row, today: string): { date: string; start: string; end: string } | null | "bad" {
  const t = readTimeRange(r.start, r.end);
  if (t === "empty") return null;
  if (!t || !t.end) return "bad";
  return { date: r.day || today, start: t.start, end: t.end };
}

/** 把一行写回文件内容 */
function apply(cur: string | null, r: Row, today: string): string | null {
  const t = r.orig;
  if (t && r.deleted) {
    if (cur === null) throw new Error("待办.md 不见了");
    return removeTodo(cur, t.raw);
  }
  const slot = slotOf(r, today);
  if (slot === "bad") throw new Error(`「${r.text}」：${TIME_ERROR}`);
  if (!t) return slot ? addTodo(cur, setTime(r.text, slot.date, slot.start, slot.end), null, r.note) : addTodo(cur, r.text, r.day || null, r.note);
  if (cur === null) throw new Error("待办.md 不见了");
  // 时间块的「哪天」写在 ⏳ 上；原来就有 📅 的跟着改。原来是时间块、现在清空了几点：去掉 ⏳ 🕐，变回普通待办
  if (slot) return editTodo(cur, t.raw, { text: r.text, due: t.due ? slot.date : null, note: r.note, time: slot });
  return editTodo(cur, t.raw, { text: r.text, due: r.day || null, note: r.note, ...(t.block.start ? { time: null } : {}) });
}

export class TodoEditor extends DraftModal {
  private rows: Row[] = [];
  /** 添加框里打了字没按「添加」的，点「完成」时先当作添加 */
  private flush: () => void = () => {};

  /** prefill：日历页点空白处（没连苹果日历）带上那天、那段时间 */
  constructor(app: App, private store: Store, private today: string, private onDone: () => void, private prefill?: { date: string; start?: string; end?: string }) {
    super(app);
  }

  async onOpen() {
    this.frame("编辑待办");
    this.modalEl.addClass("lh-dated-editor");
    const all = parseTodos(await this.store.read(TODO_PATH).catch(() => null));
    const v = todoView(all, this.today);
    this.rows = [...v.now.filter((t) => !t.done), ...v.later].map(rowOf);
    this.paint();
    this.focusContent(this.body.querySelector<HTMLElement>(".lh-ed-name"));
  }

  onClose() {
    this.contentEl.empty();
    this.onDone();
  }

  protected isDirty() {
    return this.rows.some(changed) || !!this.body?.querySelector<HTMLInputElement>(".lh-ed-name")?.value.trim();
  }

  protected async save() {
    this.flush();
    const todo = this.rows.filter(changed);
    if (!todo.length) return;
    for (const r of todo) if (!r.deleted && !r.text.trim()) throw new Error("要做的事不能空着");
    await mustBeLocal(this.store, TODO_PATH, "待办.md 还没下载下来");
    await this.store.update(TODO_PATH, (cur) => todo.reduce<string | null>((text, r) => apply(text, r, this.today), cur));
  }

  private paint() {
    this.body.empty();
    this.addRow();
    const list = this.body.createDiv({ cls: "lh-ed-rows" });
    this.foldRows(list, "todo", this.rows.filter((r) => !r.deleted), (list, r) => this.row(list, r));
  }

  /** 灰框：要做的事 / 哪天 + 几点 + 添加 */
  private addRow() {
    const add = this.body.createDiv({ cls: "lh-ed-add" });
    const name = add.createEl("input", { cls: "lh-ed-name", attr: { type: "text", placeholder: "要做的事，如：明天 15:00-16:00 开会", enterkeyhint: "done", "aria-label": "要做的事" } });
    const fields = add.createDiv({ cls: "lh-ed-add-fields" });
    const dayBox = fields.createEl("label", { cls: "lh-ed-every" });
    dayBox.createSpan({ cls: "lh-label", text: "哪天" });
    const p = this.prefill;
    this.prefill = undefined; // 只填第一次（加了一条后的下一条是空的）
    const day = dateField(dayBox, { value: p?.date, label: "哪天（可以不选）", placeholder: "不选", allowEmpty: true, today: this.today, cls: "lh-ed-date", onChange: () => check() });
    const at = fields.createDiv({ cls: "lh-ed-at" });
    at.createSpan({ cls: "lh-label", text: "几点" });
    const { from, to } = timeRange(at, "开始（可以不填）", "结束", { start: p?.start, end: p?.end });
    const btn = fields.createEl("button", { cls: "ls-btn", text: "添加", attr: { type: "button" } });
    const err = add.createDiv({ cls: "lh-ed-err lh-meta" });
    const draft = (): Row => {
      const q = parseQuickDate(name.value, this.today);
      return { orig: null, text: q.text, day: day.value, start: from.value, end: to.value, note: "", deleted: false, noteOpen: false };
    };
    const check = () => {
      const r = draft();
      const bad = !!(r.start.trim() || r.end.trim()) && slotOf(r, this.today) === "bad";
      err.setText(bad ? TIME_ERROR : "");
      btn.disabled = !r.text || bad;
    };
    // 要做的事里写了日子、时间段：打字时填进哪天、几点；离开输入框时从文字里去掉，只留要做的事
    name.addEventListener("input", () => {
      const q = parseQuickDate(name.value, this.today);
      if (q.due) day.value = q.due;
      if (q.time) [from.value, to.value] = [q.time.start, q.time.end];
      check();
    });
    name.addEventListener("change", () => {
      const q = parseQuickDate(name.value, this.today);
      if (q.due || q.time) name.value = q.text;
    });
    for (const box of [from, to]) box.addEventListener("input", check);
    check();
    const submit = () => {
      if (btn.disabled) return;
      this.rows.unshift(draft());
      this.paint();
      this.body.querySelector<HTMLElement>(".lh-ed-name")?.focus(); // 接着加下一条
    };
    this.flush = () => {
      if (!btn.disabled) this.rows.unshift(draft());
    };
    btn.onclick = submit;
    for (const box of [name, from, to]) box.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) submit();
    });
  }

  /** 一行：要做的事、哪天、几点、备注、删除。改了只记在 row 上，「完成」时一起写 */
  private row(parent: HTMLElement, r: Row) {
    const row = parent.createDiv({ cls: "lh-ed-row" + (r.orig ? "" : " is-new") });
    const text = row.createEl("input", { cls: "lh-ed-rname", attr: { type: "text", value: r.text, "aria-label": "要做的事" } });
    text.addEventListener("input", () => (r.text = text.value.trim()));
    const controls = row.createDiv({ cls: "lh-ed-controls" });
    const day = dateField(controls, { value: r.day, label: `哪天：${r.text}`, placeholder: "不选", allowEmpty: true, today: this.today, cls: "lh-ed-date", onChange: (d) => (r.day = d) });
    const { from, to } = timeRange(controls, `开始时间：${r.text}`, `结束时间：${r.text}`, { start: r.start, end: r.end });
    from.addEventListener("input", () => (r.start = from.value.trim()));
    to.addEventListener("input", () => (r.end = to.value.trim()));
    // 改名时写了日子、时间段：改完填进哪天、几点，文字里去掉
    text.addEventListener("change", () => {
      const q = parseQuickDate(text.value, this.today);
      if (!q.due && !q.time) return;
      if (q.due) day.value = r.day = q.due;
      if (q.time) [from.value, to.value, r.start, r.end] = [q.time.start, q.time.end, q.time.start, q.time.end];
      text.value = r.text = q.text;
    });
    noteFold(row, { name: r.text, value: r.note, open: r.noteOpen, onOpen: (open) => (r.noteOpen = open), onInput: (text) => (r.note = text) });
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
