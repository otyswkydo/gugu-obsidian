// 在做名额满了还点「开始做」：选一个在做的换下来（改回排队，排到排队最前），再开工这一个。插件直接改，不叫 AI。
import { infoTip } from "../../ui/info";
import type { App } from "obsidian";
import type { CardContext } from "../../cards";
import { TransientModal } from "../../ui/modal";
import { projectService, CAP } from "./service";
import type { Project } from "./projfile";

type SwapContext = Pick<CardContext, "app" | "store">;

class SwapModal extends TransientModal {
  private seq = 0;
  private busy = false;
  private selected?: string;
  constructor(app: App, private ctx: SwapContext, private path: string, private title: string, private doing: { path: string; project: Project }[], private done: () => void) {
    super(app, "keepOnRedraw");
  }

  onOpen() {
    this.modalEl.addClass("lh-swap-proj");
    this.setTitle("在做名额满了");
    this.selected = this.doing[0]?.path;
    this.draw(true);
  }

  protected async onHomeRedraw() {
    if (this.busy) return;
    const seq = ++this.seq;
    const state = await projectService(this.ctx.store).load();
    if (seq !== this.seq || this.busy) return;
    // 目标已经离开队列或有了空位，这次「换下」确认已经失效。
    const target = state.later.find((item) => item.path === this.path);
    if (state.doing.length < CAP || target?.project.status !== "排队") return this.close();
    if (target.project.title === this.title && state.doing.length === this.doing.length &&
        state.doing.every((item, i) => item.path === this.doing[i].path && item.project.title === this.doing[i].project.title)) return;
    this.title = target.project.title;
    this.doing = state.doing;
    if (!this.doing.some((item) => item.path === this.selected)) this.selected = undefined;
    this.draw(false);
  }

  onClose() {
    this.seq++;
    super.onClose();
  }

  private draw(focus: boolean) {
    this.contentEl.empty();
    const body = this.contentEl.createDiv({ cls: "lh-swap-proj-body" });
    infoTip(body.createDiv({ cls: "ls-modal-sub", text: "先换下一个在做的：" }), `换下的改回排队，排在最前，名额空出来时先提示它；「${this.title}」进在做。`);
    const name = `lh-swap-${Date.now()}`;
    const radios = this.doing.map((d) => {
      const label = body.createEl("label", { cls: "lh-swap-proj-opt" });
      const r = label.createEl("input", { attr: { type: "radio", name, value: d.path } });
      r.checked = d.path === this.selected;
      r.onchange = () => { if (r.checked) this.selected = d.path; };
      label.createSpan({ text: d.project.title });
      return r;
    });
    const err = body.createDiv({ cls: "lh-meta lh-new-proj-err", attr: { role: "alert" } });
    const foot = this.contentEl.createDiv({ cls: "modal-button-container" });
    foot.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } }).onclick = () => this.close();
    const ok = foot.createEl("button", { cls: "ls-btn-primary", text: "换下，开始做", attr: { type: "button" } });
    ok.disabled = !radios.some((r) => r.checked);
    body.onchange = () => { ok.disabled = this.busy || !radios.some((r) => r.checked); };
    ok.onclick = async () => {
      const off = radios.find((r) => r.checked)?.value;
      if (!off) return;
      ok.disabled = this.busy = true;
      try {
        await projectService(this.ctx.store).move([{ path: off, to: "排队" }, { path: this.path, to: "在做" }]);
        this.close();
        this.done();
      } catch (e) {
        err.setText((e as Error).message);
        ok.disabled = this.busy = false;
      }
    };
    if (focus) this.focusContent(radios[0]);
  }

}

export function openSwap(ctx: SwapContext, path: string, title: string, doing: { path: string; project: Project }[], done: () => void, trigger?: HTMLElement | null) {
  new SwapModal(ctx.app, ctx, path, title, doing, done).open(trigger);
}
