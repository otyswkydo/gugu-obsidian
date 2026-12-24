// 写一段话的弹窗，全插件只有这一种外壳（界面规则「写记录」）：标题（可带 ⓘ）、可选的单行字段、带格式栏的输入框、
// 一行小字说记到哪、出错的红字，底栏灰框：左边格式栏，右边「取消」+ 可选次按钮 + 主按钮（同「记一笔」弹窗）。两种用法只差主按钮：「记下」只写文件，「交给 AI」叫 AI。
// 回车换行，⌘/Ctrl+回车提交（单行字段里回车就提交）；必填没写主按钮是灰的；失败不关窗、红字说原因；
// 给了 draftKey 的入口，没提交就关掉时草稿留在内存里，下次打开还在，提交成功才清掉。记一笔的输入框也用这里的 writeBox。
import { Platform, type App } from "obsidian";
import { mdEditor, type MdEditor } from "./mdEditor";
import { TransientModal } from "./modal";
import { infoTip } from "./info";

/** 写一段话的输入框：输入框单独一个框；格式栏（编辑 / 预览滑块、格式按钮）放进 bar，排在它最前面——
 *  弹窗里 bar 是底栏灰框（左边格式栏，右边「取消」和主按钮），今天页记一笔卡里是卡底灰框（记一笔、写记录弹窗共用） */
export function writeBox(parent: HTMLElement, app: App, o: { placeholder: string; label: string; rows?: number; bar: HTMLElement }) {
  const input = parent.createEl("textarea", { cls: "lh-record-input", attr: { rows: String(o.rows ?? 5), placeholder: o.placeholder, "aria-label": o.label } });
  const editor = mdEditor(app, input, o.bar);
  const tools = o.bar.querySelector<HTMLElement>(":scope > .lh-md-tools");
  if (tools) o.bar.prepend(tools);
  return { input, tools, editor };
}

/** ⌘/Ctrl+回车（中文组字时不算） */
export const isSubmitKey = (e: KeyboardEvent) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing;

interface RecordValues { text: string; lead: string }

export interface RecordOpts {
  title: string;
  /** 标题旁 ⓘ：这一步之后会发生什么 */
  info?: string;
  /** 输入框上面的单行字段（新项目「叫什么」）：必填，回车提交 */
  lead?: { label: string; placeholder: string; maxLength?: number };
  /** 有单行字段时，输入框上的字段名 */
  bodyLabel?: string;
  /** 输入框可以空着（只有单行字段必填） */
  bodyOptional?: boolean;
  placeholder: string;
  /** 输入框下面一行小字：这段会记到哪 */
  hint?: string;
  ok?: string;
  initial?: string;
  /** 草稿存在内存里的键；不给就不留草稿 */
  draftKey?: string;
  /** 底栏「取消」和主按钮之间的次按钮（如「复制 AI 指令」）；read 读当前填的内容 */
  extra?: (foot: HTMLElement, read: () => RecordValues) => void;
  /** 保存；抛错时弹窗不关，红字写原因。ui.setOk 改主按钮的字（如半途失败后改成只重试后半段） */
  submit: (text: string, ui: { lead: string; setOk: (label: string) => void }) => Promise<unknown>;
}

const drafts = new Map<string, RecordValues>();

class RecordModal extends TransientModal {
  private editor: MdEditor | null = null;
  private done = false;
  private read: () => RecordValues = () => ({ text: "", lead: "" });
  constructor(app: App, private o: RecordOpts) {
    super(app, "keepOnRedraw");
  }

  onOpen() {
    const o = this.o;
    this.modalEl.addClass("lh-record-modal");
    this.setTitle(o.title);
    if (o.info) infoTip(this.titleEl, o.info);
    const draft = o.draftKey ? drafts.get(o.draftKey) : undefined;
    let leadEl: HTMLInputElement | null = null;
    if (o.lead) {
      const label = this.contentEl.createEl("label", { cls: "lh-record-field", text: o.lead.label });
      leadEl = label.createEl("input", { attr: { type: "text", placeholder: o.lead.placeholder, ...(o.lead.maxLength ? { maxlength: String(o.lead.maxLength) } : {}) } });
      leadEl.value = draft?.lead ?? "";
    }
    if (o.bodyLabel) this.contentEl.createDiv({ cls: "lh-record-field", text: o.bodyLabel });
    const foot = createDiv({ cls: "modal-button-container lh-record-foot" });
    const { input: t, editor } = writeBox(this.contentEl, this.app, { placeholder: o.placeholder, label: o.bodyLabel ?? o.title, bar: foot });
    this.editor = editor;
    t.value = draft?.text ?? o.initial ?? "";
    if (o.hint) this.contentEl.createDiv({ cls: "lh-meta lh-record-hint", text: o.hint });
    const err = this.contentEl.createDiv({ cls: "lh-record-err", attr: { role: "alert" } });
    this.read = () => ({ text: t.value, lead: leadEl?.value ?? "" });
    this.contentEl.appendChild(foot);
    foot.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } }).onclick = () => this.close();
    o.extra?.(foot, this.read);
    const ok = foot.createEl("button", { cls: "ls-btn-primary", text: o.ok ?? "记下", attr: { type: "button" } });
    let saving = false;
    const filled = () => (!leadEl || !!leadEl.value.trim()) && (!!o.bodyOptional || !!t.value.trim());
    const sync = () => { ok.disabled = saving || !filled(); };
    const lock = (on: boolean) => {
      saving = t.readOnly = on;
      if (leadEl) leadEl.readOnly = on;
      sync();
    };
    const send = async () => {
      if (saving) return;
      if (!filled()) return (leadEl && !leadEl.value.trim() ? leadEl : t).focus();
      err.setText("");
      lock(true);
      try {
        await o.submit(t.value.trim(), { lead: leadEl?.value.trim() ?? "", setOk: (label) => ok.setText(label) });
        this.done = true;
        if (o.draftKey) drafts.delete(o.draftKey);
        this.close();
      } catch (e) {
        err.setText((e as Error).message);
        lock(false);
      }
    };
    ok.onclick = () => void send();
    for (const el of [t, leadEl]) el?.addEventListener("input", sync);
    t.addEventListener("keydown", (e) => {
      if (isSubmitKey(e)) {
        e.preventDefault();
        void send();
      }
    });
    leadEl?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        void send();
      }
    });
    ok.setAttr("aria-keyshortcuts", Platform.isMacOS ? "Meta+Enter" : "Control+Enter");
    sync();
    const target = leadEl ?? t;
    const focusAtEnd = () => {
      this.focusContent(target);
      if (target.value) target.setSelectionRange?.(target.value.length, target.value.length);
    };
    focusAtEnd();
    // 标题里有 ⓘ 时 Obsidian 打开后会把焦点给它：下一拍再放回输入框
    if (o.info) window.setTimeout(() => { if (target.isConnected) focusAtEnd(); }, 0);
  }

  onClose() {
    const key = this.o.draftKey;
    if (key && !this.done) {
      const v = this.read();
      if (v.text.trim() || v.lead.trim()) drafts.set(key, v);
      else drafts.delete(key);
    }
    this.editor?.unload();
    this.editor = null;
    super.onClose();
  }
}

export function openRecord(app: App, o: RecordOpts, trigger?: HTMLElement | null) {
  new RecordModal(app, o).open(trigger ?? undefined);
}
