import { SURVEY as QUARTER_SURVEY, scoreQuarterScales } from "../week/quarterScales";
import { scorePortraitScale } from "../direction/portraitScales";
import { settleRound } from "./confirm";
import { TransientModal } from "../../ui/modal";
import { snapList } from "../../ui/snapWindow";
import { enter, leave } from "../../ui/leave";
import { aiButton } from "../../ui/aiButton";
import { tooltip, tooltipScope } from "../../ui/tooltip";
import { Notice, Platform, setIcon, type App, type TFile } from "obsidian";
import { type Store } from "../../store";
import { pendingOrder, progressLine } from "./askfile";
import { logicalToday } from "../../day";
import { askRounds, deleteRound, queuedGrade, recheckAutoReview, roundSettled, type AnsweredItem, type PendingItem, type QueueHub } from "./listing";

/** 待答列表：答完还没交给 AI 的排最前（按钮「交给 AI」；已交给 AI 的不列，没做完在右上角 AI 状态里重试），再是答了一部分的（「已答 k/n」和「继续」）；下面是 AI 的任务队列（取消、失败重试） */
export class PendingList extends TransientModal {
  private off: (() => void) | null = null;
  private refreshSeq = 0;
  private selected: TFile | null = null;
  /** 当前正在二次确认删除的那一轮路径（同一时间只展开一行） */
  private confirmPath: string | null = null;
  constructor(
    app: App,
    private items: PendingItem[],
    private answered: AnsweredItem[],
    private ask: ((action: string, param: string) => void | Promise<void>) | undefined,
    private pick: (f: TFile) => void,
    private hub: QueueHub | undefined,
    private onChange: () => void,
    private store: Store,
  ) {
    super(app, "keepOnRedraw");
  }
  onOpen() {
    this.modalEl.addClass("lh-ask-modal", "lh-pend");
    tooltipScope(this.modalEl);
    this.draw();
    this.off = this.hub?.on(() => this.draw()) ?? null;
  }
  protected async onHomeRedraw() {
    const seq = ++this.refreshSeq;
    const rounds = await askRounds(this.app);
    if (seq !== this.refreshSeq) return;
    // 无关卡片的重画保留行上的焦点和正在执行的按钮。
    const samePending = rounds.pending.length === this.items.length && rounds.pending.every((item, i) => {
      const prev = this.items[i];
      return item.file === prev.file && item.title === prev.title && item.done === prev.done && item.total === prev.total && item.skippedAll === prev.skippedAll;
    });
    const sameAnswered = rounds.answered.length === this.answered.length && rounds.answered.every((item, i) => {
      const prev = this.answered[i];
      return item.file === prev.file && item.title === prev.title && item.survey === prev.survey;
    });
    if (samePending && sameAnswered) return;
    this.items = rounds.pending;
    this.answered = rounds.answered;
    if (!this.items.some((i) => i.file.path === this.confirmPath) && !this.answered.some((i) => i.file.path === this.confirmPath)) this.confirmPath = null;
    this.draw();
  }
  onClose() {
    this.refreshSeq++;
    this.off?.();
    this.contentEl.empty();
    this.onChange();
    const selected = this.selected;
    if (selected) window.setTimeout(() => this.pick(selected), 0);
  }
  /** 行尾删除：点垃圾桶原地换成「取消 / 删除」，第二行换成提示；不另开弹窗 */
  private deleteControl(acts: HTMLElement, sub: HTMLElement, r: { kind: "pending"; it: PendingItem } | { kind: "answered"; it: AnsweredItem }, confirming: boolean) {
    if (confirming) {
      sub.setText(r.kind === "answered" ? "已经改好的不会撤回" : r.it.done > 0 && !r.it.skippedAll ? "已写的回答会一并删掉" : "删掉后，从原来的入口还能再出");
      const cancel = acts.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } });
      cancel.onclick = (ev) => {
        ev.stopPropagation();
        this.confirmPath = null;
        this.draw();
      };
      const ok = acts.createEl("button", { cls: "ls-btn", text: "删除", attr: { type: "button" } });
      ok.onclick = async (ev) => {
        ev.stopPropagation();
        ok.disabled = true;
        const path = r.it.file.path;
        try {
          await deleteRound(this.store, path, this.hub, this.app);
          recheckAutoReview(this.store);
          const row = acts.closest<HTMLElement>(".lh-pend-row");
          if (row) await leave(row);
          this.confirmPath = null;
          this.items = this.items.filter((x) => x.file.path !== path);
          this.answered = this.answered.filter((x) => x.file.path !== path);
        } catch (err) {
          new Notice("没删掉：" + (err as Error).message);
        }
        this.draw();
      };
      enter(acts);
      enter(sub);
      cancel.focus();
      return;
    }
    const trash = acts.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": `删除「${r.it.title}」` } });
    setIcon(trash, "trash-2");
    tooltip(trash, "删除");
    trash.onclick = (e) => {
      e.stopPropagation();
      this.confirmPath = r.it.file.path;
      this.draw();
    };
  }

  private draw() {
    const el = this.contentEl;
    el.empty();
    this.setTitle("待答");
    // 手机上答完的已排到电脑，不列；电脑上只列没交出去的（重开插件后队列清空的、交的时候出错的）
    // 答完、还没交给 AI 的（问卷要点「计分」、没交出去的）和没答完的放在同一个列表：答完的排最前，按钮换成交给 AI / 计分
    type Row = { kind: "pending"; it: PendingItem } | { kind: "answered"; it: AnsweredItem };
    const rows: Row[] = [
      ...(this.ask ? this.answered.filter((it) => it.survey || (Platform.isDesktopApp && !queuedGrade(this.hub, it.file.path))).map((it) => ({ kind: "answered" as const, it })) : []),
      ...pendingOrder(this.items.map((i) => ({ ...i, path: i.file.path }))).map((it) => ({ kind: "pending" as const, it })),
    ];
    // 先露 3 轮，其余「再显示 N 条」；第一行是主按钮（排最前的那一轮先做）
    if (!rows.length) el.createDiv({ cls: "ls-empty", text: "还没有待答询问" });
    snapList(el, rows, (el, r, i) => {
      const confirming = this.confirmPath === r.it.file.path;
      const row = el.createDiv({ cls: "lh-pend-row" + (confirming ? " is-confirm" : "") });
      const main = row.createDiv({ cls: "lh-pend-main" });
      main.createDiv({ cls: "lh-pend-title", text: r.it.title });
      const sub = main.createDiv({ cls: "lh-pend-sub" });
      const acts = row.createDiv({ cls: "lh-pend-actions" });
      if (confirming) {
        this.deleteControl(acts, sub, r, true);
        return;
      }
      const cls = i === 0 ? "ls-btn-primary" : "ls-btn";
      if (r.kind === "answered") {
        const it = r.it;
        sub.setText("已答完");
        if (it.survey === QUARTER_SURVEY) {
          if (!Platform.isDesktopApp) {
            acts.createSpan({ cls: "lh-meta", text: "回电脑计分" });
          } else {
            const b = acts.createEl("button", { cls, text: "计分", attr: { type: "button" } });
            b.onclick = () => void scoreQuarterScales(this.app, this.store, it.file.path).then(async () => { await leave(row); this.answered = this.answered.filter((item) => item.file.path !== it.file.path); this.draw(); }, (e) => new Notice("没计分成：" + (e as Error).message));
          }
          this.deleteControl(acts, sub, r, false);
          return;
        }
        // 交给 AI = 重新交出这一轮：确认题插件先执行（上次文件没下载好的，这次补上），其余交给 AI
        const retry = async () => {
          const result = await settleRound(this.store, it.file.path, logicalToday(), this.ask!);
          if (result !== "未同步") roundSettled(this.store);
          if (result === "改好了") {
            this.answered = this.answered.filter((item) => item.file.path !== it.file.path);
            this.draw();
          } else if (result === "未同步") new Notice("文件还没同步下来，等一会再试");
          return result === "交给 AI" ? undefined : (false as const);
        };
        if (it.survey === "TwIVI") {
          // 画像问卷：插件计分写进画像（上次没计分成的）
          const b = acts.createEl("button", { cls, text: "计分", attr: { type: "button" } });
          b.onclick = async () => {
            b.disabled = true;
            try {
              await scorePortraitScale(this.store, it.file.path, logicalToday());
              roundSettled(this.store);
              await leave(row);
              this.answered = this.answered.filter((item) => item.file.path !== it.file.path);
              new Notice("分数已写进画像");
              this.draw();
            } catch (e) {
              new Notice("没计分成：" + (e as Error).message);
              b.disabled = false;
            }
          };
        } else if (!it.survey) aiButton(acts, "交给 AI", "根据回答批改并准备下一轮", retry, { className: cls });
        this.deleteControl(acts, sub, r, false);
        return;
      }
      const it = r.it;
      sub.setText(it.skippedAll ? "都跳过了" : progressLine(it.done, it.total));
      const go = acts.createEl("button", { cls, text: it.skippedAll ? "重新答" : it.done > 0 ? "继续" : "开始", attr: { type: "button" } });
      this.deleteControl(acts, sub, r, false);
      const open = () => {
        if (this.selected) return;
        this.selected = it.file;
        this.close();
      };
      go.onclick = open;
      row.onclick = (e) => e.target === go || row.hasClass("is-confirm") || open();
    });
    if (!this.contentEl.contains(this.contentEl.ownerDocument.activeElement)) this.focusContent();
  }
}
