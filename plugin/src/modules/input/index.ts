// 首页最上面的输入框：记一笔，附件随记录保存。临时请求去外部 AI 对话（ADR-0009）。
import { Notice, Platform, type App } from "obsidian";
import { isSubmitKey, writeBox } from "../../ui/recordModal";
import { TransientModal } from "../../ui/modal";
import { tooltipScope } from "../../ui/tooltip";
import type { CardContext, HomeModule } from "../../cards";
import { attachZone } from "../../ui/attach";
import { attachPasteSuggest } from "../calendar/pasteUi";
import { captureProjectName, shortName } from "../projects/projfile";
import { F } from "../../paths";
import { doingProjects } from "../projects";
import { saveCapture, saveFlowNote, saveProjectNote } from "../capture";
import { destGroups } from "../capture/dest";
import { isDiaryDest } from "../capture/diary";

// 首页最上面的输入框：记一笔，附件随记录保存。临时请求去外部 AI 对话（ADR-0009）。

/** 上一次画在今天页上的编辑器（卡片重画前卸掉）、没记下的草稿（今天页卡与记一笔弹窗各自保留，提交后清空） */
let stopInline: (() => void) | null = null;
let draft = "";
let modalDraft = "";

/** 今天页顶上：直接在卡里写（输入框、格式栏、附件、去向、记下，和「记一笔」弹窗同一套），宽屏和左边今日状态一样高；
 *  手机上今天页不画这张卡，记一笔走右上铅笔的弹窗 */
async function render(el: HTMLElement, ctx: CardContext) {
  stopInline?.();
  stopInline = null;
  const stop = await drawCapture(el, ctx, (msg) => {
    draft = "";
    new Notice(msg);
  }, { initial: draft, onInput: (v) => { draft = v; } });
  stopInline = stop;
}

class CaptureModal extends TransientModal {
  private stop: (() => void) | null = null;
  private done = false;
  private read: () => string = () => "";
  constructor(app: App, private ctx: CardContext) {
    super(app, "keepOnRedraw");
  }
  onOpen() {
    this.modalEl.addClass("lh-capture-modal");
    tooltipScope(this.modalEl);
    this.setTitle("记一笔");
    const body = this.contentEl.createDiv({ cls: "lh-card lh-card-ai-bar" });
    const foot = this.contentEl.createDiv({ cls: "modal-button-container lh-record-foot" });
    foot.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } }).onclick = () => this.close();
    void drawCapture(body, this.ctx, (msg) => {
      this.done = true;
      modalDraft = "";
      new Notice(msg);
      this.close();
    }, { foot, initial: modalDraft }).then((stop) => {
      this.stop = stop;
      const box = body.querySelector<HTMLTextAreaElement>("textarea");
      if (!box) return;
      this.read = () => box.value;
      this.focusContent(box);
      if (box.value) box.setSelectionRange?.(box.value.length, box.value.length);
    });
  }
  onClose() {
    if (!this.done) {
      const v = this.read();
      modalDraft = v.trim() ? v : "";
    }
    this.stop?.();
    super.onClose();
  }
}

/** 「记一笔」弹窗：今天页顶上和侧栏「记一笔」共用；presetDest 是预选的去向 */
export function openCapture(app: App, ctx: CardContext, trigger?: HTMLElement | null) {
  new CaptureModal(app, ctx).open(trigger ?? undefined);
}

/** 弹窗里的内容：输入框（和写记录弹窗同一个 writeBox）、附件、去向、记下。记下后调 done（弹窗据此关掉）；
 *  foot 是弹窗底栏（格式栏、附件、「记下」都放进去）；今天页卡里没有底栏，放在卡底一条灰框里。返回卸载函数 */
async function drawCapture(
  el: HTMLElement,
  ctx: CardContext,
  done: (msg: string) => void,
  opts?: { foot?: HTMLElement; initial?: string; onInput?: (value: string) => void },
) {
  const foot = opts?.foot;
  const flowNames = (await ctx.plugin.flow.flows()).map((f) => f.name);
  const projects = await doingProjects(ctx);
  // 项目卡之外的预选项目（比如刚归档）：仍然按它写进那个项目的日志，不悄悄落进收件箱
  if (ctx.presetDest && !projects.some((p) => p.id === ctx.presetDest)) projects.push({ id: ctx.presetDest, label: shortName(captureProjectName(ctx.presetDest)) });
  const projectIds = new Set(projects.map((p) => p.id));
  const flows = [...new Set(flowNames)];
  // 注意：render 拿到的 el 是临时容器；事件和动画的 class 挂在真正留在页面上的 wrap 上
  const wrap = el.createDiv({ cls: "lh-capture lh-top-input" });
  // 底栏灰框：弹窗里是弹窗底栏（左边格式栏、附件，右边「取消」「记下」），今天页卡里是卡底一条（最后再挂到卡底）
  const btns = foot ?? createDiv({ cls: "lh-btns lh-top-btns" });
  const { input: box, tools, editor } = writeBox(wrap, ctx.app, { placeholder: "写点什么", label: "记一笔", bar: btns });
  if (opts?.initial) box.value = opts.initial;
  const pending: { file: File; url: string | null }[] = [];
  let syncSave = () => {};
  const zone = attachZone(wrap, box, (files) => {
    for (const f of files) pending.push({ file: f, url: f.type.startsWith("image/") ? URL.createObjectURL(f) : null });
    drawTray();
    syncSave();
  });
  box.after(zone.tray);
  // 「附件」紧跟格式栏
  if (tools) tools.after(zone.clip);
  else btns.prepend(zone.clip);
  // 去向：点一个选中，再点取消；记下以后清掉
  let dest: { id: string; label: string } | null = null;
  const tags = wrap.createDiv({ cls: "lh-dest" });
  const chips = new Map<HTMLButtonElement, string>();
  const paintChips = () => {
    for (const [x, id] of chips) {
      const on = id === dest?.id;
      x.toggleClass("is-on", on);
      x.setAttr("aria-pressed", String(on));
      x.setAttr("data-state", on ? "on" : "off");
    }
  };
  const groups = destGroups(projects, flows);
  const flowIds = new Set<string>();
  groups.forEach((g) => {
    const grp = tags.createDiv({ cls: "lh-dest-group" });
    grp.createSpan({ cls: "lh-dest-group-label lh-meta", text: g.label });
    const row = grp.createDiv({ cls: "lh-dest-group-chips" });
    for (const item of g.items) {
      const d = g.label === "流程台" ? { ...item, id: "流程台/" + item.id } : item;
      const c = row.createEl("button", { cls: "lh-dest-chip", text: d.label, attr: { type: "button", "aria-pressed": "false" } });
      if (g.label === "流程台") flowIds.add(d.id);
      chips.set(c, d.id);
      c.onclick = () => {
        dest = dest?.id === d.id ? null : d;
        paintChips();
      };
    }
  });
  const preset = projects.find((p) => p.id === ctx.presetDest);
  if (preset) dest = preset;
  paintChips();
  const drawTray = () => {
    zone.draw(pending.map((p, i) => ({
      name: p.file.name,
      url: p.url,
      onRemove: () => {
        if (p.url) URL.revokeObjectURL(p.url);
        pending.splice(i, 1);
        drawTray();
        syncSave();
      },
    })));
  };
  // 顺序：输入框、附件托盘、「加到日历」提示、去向、错误红字；格式栏、附件、按钮在底栏灰框
  attachPasteSuggest(zone.tray, box, ctx); // 短文里有日程：「加到日历」
  const err = wrap.createDiv({ cls: "lh-record-err", attr: { role: "alert" } });
  if (!foot) wrap.appendChild(btns);
  const save = btns.createEl("button", { cls: "ls-btn-primary", text: "记下", attr: { type: "button" } });
  save.setAttr("aria-keyshortcuts", Platform.isMacOS ? "Meta+Enter" : "Control+Enter");
  let saving = false;
  syncSave = () => { save.disabled = saving || (!box.value.trim() && !pending.length); };
  syncSave();
  box.addEventListener("input", () => {
    if (err.textContent) err.setText("");
    opts?.onInput?.(box.value);
    syncSave();
  });
  const doSave = async () => {
    if (saving) return;
    const text = box.value;
    if (!text.trim() && !pending.length) return box.focus();
    err.setText("");
    saving = box.readOnly = true;
    syncSave();
    try {
      const projectPath = dest && projectIds.has(dest.id) ? dest.id : undefined;
      const flowName = dest && flowIds.has(dest.id) ? dest.label : null;
      const diary = !projectPath && !flowName && isDiaryDest(dest?.label ?? null);
      if (projectPath) await saveProjectNote(ctx, projectPath, text, pending.map((p) => p.file));
      else if (flowName) await saveFlowNote(ctx, flowName, text, pending.map(p => p.file));
      else await saveCapture(ctx, text, pending.map((p) => p.file), dest?.label ?? null);
      box.value = "";
      dest = null;
      paintChips();
      for (const p of pending) if (p.url) URL.revokeObjectURL(p.url);
      pending.length = 0;
      drawTray();
      done(flowName ? `已加入 ${flowName}` : projectPath ? "已记进项目日志" : diary ? "已记进今天日记" : "已记下");
      if (!projectPath && !flowName && !diary) ctx.refresh("inbox");
    } catch (e) {
      err.setText("保存失败：" + (e as Error).message);
    } finally {
      saving = box.readOnly = false;
      syncSave();
    }
  };
  save.onclick = () => void doSave();
  // 回车换行（要写列表），⌘/Ctrl+回车记下
  box.addEventListener("keydown", (e) => {
    if (isSubmitKey(e)) {
      e.preventDefault();
      void doSave();
    }
  });
  return () => editor.unload();

  // 跑 AI 的进度不在这里：看右上角的 AI 状态（每一页都有，src/ai/status.ts）
}

export const input: HomeModule = {
  id: "input",
  cards: [
    { id: "ai-bar", column: "hero", order: 30, render, watches: (path) => path === F.status },
  ],
};
