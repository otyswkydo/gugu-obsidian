// 列表编辑弹窗（编辑习惯、编辑提醒、编辑待办）共用的外壳：改动先攒着，点「记下」才一次写进文件；
// ×、Esc、点遮罩是取消，有没保存的改动时底栏换成「改动未保存，放弃吗？」。上面灰框加一条、下面列出已有的。
import { Notice, type App } from "obsidian";
import { TransientModal } from "./modal";
import { readTime, toHm } from "../blocks";
import { snapList } from "./snapWindow";
import { enter, leave, stay } from "./leave";

export abstract class DraftModal extends TransientModal {
  constructor(app: App) {
    super(app, "keepOnRedraw");
  }
  private busy = false;
  private allowClose = false;
  protected body!: HTMLElement;
  protected foot!: HTMLElement;

  /** 已有的行放进吸附小窗（先露 3 行）；改一条重画后滑到的位置不变（key 区分一个弹窗里的几段列表） */
  private readonly uid = Math.random().toString(36).slice(2);
  protected foldRows<T>(parent: HTMLElement, key: string, items: readonly T[], draw: (parent: HTMLElement, item: T) => void) {
    snapList(parent, items, (p, item) => draw(p, item), { key: `${this.uid}:${key}` });
  }

  /** 有没有没保存的改动 */
  protected abstract isDirty(): boolean;
  /** 把改动写进文件；不合规就抛错（提示后停在弹窗里） */
  protected abstract save(): Promise<void>;

  /** onOpen 里先调：标题、外壳、底栏 */
  protected frame(title: string) {
    this.allowClose = false;
    this.modalEl.addClass("lh-day-modal", "lh-editor");
    this.setTitle(title);
    this.contentEl.empty();
    this.body = this.contentEl.createDiv();
    this.foot = this.contentEl.createDiv({ cls: "modal-button-container" });
    this.drawDoneFoot();
  }

  private drawDoneFoot() {
    this.foot.empty();
    const done = this.foot.createEl("button", { cls: "ls-btn-primary", text: "记下", attr: { type: "button" } });
    done.onclick = () => void this.commit();
  }

  private askDiscard() {
    this.foot.empty();
    const bar = this.foot.createDiv({ cls: "lh-ed-discard" });
    bar.createSpan({ cls: "lh-ed-discard-msg", text: "改动未保存，放弃吗？" });
    const stay = bar.createEl("button", { cls: "ls-btn-text", text: "继续", attr: { type: "button" } });
    const drop = bar.createEl("button", { cls: "ls-btn", text: "放弃", attr: { type: "button" } });
    const save = bar.createEl("button", { cls: "ls-btn-primary", text: "记下", attr: { type: "button" } });
    stay.onclick = () => {
      this.drawDoneFoot();
      this.focusContent(this.body.querySelector<HTMLElement>(".lh-ed-name"));
    };
    drop.onclick = () => {
      this.allowClose = true;
      this.close();
    };
    save.onclick = () => void this.commit();
    stay.focus({ preventScroll: true });
  }

  /** 点「记下」 */
  protected async commit() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.save();
      this.allowClose = true;
      this.close();
    } catch (e) {
      new Notice("保存失败：" + (e as Error).message, 6000);
    } finally {
      this.busy = false;
    }
  }

  protected dismiss() {
    this.allowClose = true;
    super.close();
  }

  close() {
    if (this.allowClose || !this.isDirty()) return super.close();
    this.askDiscard();
  }
}

/** 「HH:MM – HH:MM」两格时间（加一条、每一行都用）；第一格可以直接写整段 */
export function timeRange(parent: HTMLElement, startLabel: string, endLabel: string, init?: { start?: string; end?: string }) {
  const wrap = parent.createDiv({ cls: "lh-time-range" });
  const mk = (label: string, value: string, max: string) =>
    wrap.createEl("input", { cls: "lh-ed-time", attr: { type: "text", inputmode: "numeric", placeholder: "HH:MM", value, maxlength: max, autocomplete: "off", "aria-label": label } });
  const from = mk(startLabel, init?.start ?? "", "11");
  wrap.createSpan({ cls: "lh-time-sep", text: "–" });
  const to = mk(endLabel, init?.end ?? "", "5");
  return { wrap, from, to };
}

/** 日程的几点：两格都空就是全天，收成一格写「全天」，点进去才露出两格。填了开始、没填结束，离开时补成一小时后。
 *  multi：现在选的是跨多天，固定全天：清空几点、收起 box（几点那一栏）。日子变了调 days()，改回一天再露出来。
 *  日历里原来就跨多天又带几点的，日子没动之前照常显示，只是不能改 */
export function dayTimes({ wrap, from, to }: { wrap: HTMLElement; from: HTMLInputElement; to: HTMLInputElement }, multi: () => boolean, box: HTMLElement = wrap) {
  const sync = () => {
    const empty = !from.value.trim() && !to.value.trim();
    wrap.toggleClass("is-allday", empty);
    for (const box of [from, to]) box.placeholder = empty && document.activeElement !== box ? "全天" : "HH:MM";
  };
  const put = (box: HTMLInputElement, value: string) => {
    if (box.value === value) return;
    box.value = value;
    box.dispatchEvent(new Event("input", { bubbles: true }));
  };
  for (const box of [from, to]) for (const type of ["focus", "blur", "input"]) box.addEventListener(type, sync);
  from.addEventListener("change", () => {
    const at = readTime(from.value);
    if (at !== null && at < 24 * 60 && !to.value.trim() && !multi()) put(to, toHm(Math.min(at + 60, 24 * 60)));
  });
  let shown = true;
  const show = (on: boolean) => {
    if (on === shown) return;
    shown = on;
    if (on) {
      stay(box);
      box.removeClass("is-hidden");
      enter(box);
    } else void leave(box).then(() => {
      box.toggleClass("is-hidden", !shown);
      stay(box);
    });
  };
  const lock = (on: boolean) => { from.readOnly = to.readOnly = on; };
  const days = () => {
    lock(false);
    if (multi()) for (const one of [from, to]) put(one, "");
    show(!multi());
    sync();
  };
  if (multi()) {
    if (from.value || to.value) lock(true);
    else {
      shown = false;
      box.addClass("is-hidden");
    }
  }
  sync();
  return { sync, days };
}

/** 读两格：都空 = "empty"；只有开始 = { start }；起止都有、结束晚于开始 = { start, end }；第一格写了整段也认；别的 = null */
export function readTimeRange(a: string, b: string): { start: string; end?: string } | "empty" | null {
  let s = a.trim(), e = b.trim();
  if (!s && !e) return "empty";
  const whole = /^(.+?)\s*[-–~～到至]\s*(.+)$/u.exec(s);
  if (whole && !e) [s, e] = [whole[1], whole[2]];
  const x = readTime(s);
  if (x === null || x >= 24 * 60) return null;
  if (!e) return { start: toHm(x) };
  const y = readTime(e);
  return y !== null && y > x ? { start: toHm(x), end: toHm(y) } : null;
}
