// 库废纸篓的界面：侧栏小浮层和设置「通用」那一行共用同一套状态（件数和大小、先问一次再清空），只是画法不同。
import { Notice, type App } from "obsidian";
import type { AiHub } from "../ai/hub";
import { openVaultFolder } from "../desktopCommand";
import { TRASH } from "../paths";
import { focusFirst } from "../ui/focus";
import { enter } from "../ui/leave";
import { isSheet, popup } from "../ui/popup";
import { formatCleanupSize } from "./importCleanup";
import { emptyTrash, trashSize } from "./trash";

export interface TrashButton { label: string; kind: "text" | "plain" | "danger"; run: () => void }
/** 画一次：一句话加一排按钮，换掉上一次画的 */
type Show = (text: string, buttons: TrashButton[]) => void;

const listeners = new Set<() => void>();
/** 清空过后通知：侧栏的件数、另一处开着的废纸篓跟着更新。返回取消 */
export function onTrashEmptied(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** 读件数和大小，画出来；「清空」先原地问一次。返回停止（关掉以后不再画） */
export function trashPanel(app: App, ai: Pick<AiHub, "busy">, show: Show): () => void {
  const disk = app.vault.adapter;
  let seq = 0; // 每换一次状态加一：晚到的读取结果作废
  const fail = (e: unknown) => show("读不到废纸篓：" + (e as Error).message, []);
  const draw = async () => {
    const my = ++seq;
    try {
      const { files, bytes } = await trashSize(disk);
      if (my !== seq) return;
      if (!files) return show("是空的。", []);
      const size = `${files} 个文件，${formatCleanupSize(bytes)}。`;
      show(size, [
        { label: "打开", kind: "text", run: () => void openVaultFolder(app, TRASH) },
        { label: "清空", kind: "plain", run: ask },
      ]);
    } catch (e) { if (my === seq) fail(e); }
  };
  const ask = () => {
    seq++;
    show("移到系统的废纸篓，那边清空前还能找回。", [
      { label: "取消", kind: "text", run: () => void draw() },
      { label: "清空", kind: "danger", run: () => void empty() },
    ]);
  };
  const empty = async () => {
    // AI 动作跑完要对照废纸篓，看原话有没有丢
    if (ai.busy) return void new Notice("AI 正在干活，等它做完再清空");
    const my = ++seq;
    show("正在清空…", []);
    try {
      const failed = await emptyTrash(disk);
      new Notice(failed.length ? `有 ${failed.length} 项没移成，还在原处` : "已清空，要找回去系统废纸篓");
    } catch (e) { if (my === seq) fail(e); return; }
    for (const f of [...listeners]) f(); // 自己也在里面，跟着重画
  };
  const off = onTrashEmptied(() => void draw());
  void draw();
  return () => { seq++; off(); };
}

/** 侧栏「废纸篓」点开的小浮层（窄窗口是底部弹层）。手机没有系统废纸篓可移，侧栏和设置里都不画入口 */
export function openTrash(app: App, ai: Pick<AiHub, "busy">, anchor: HTMLElement) {
  let stop = () => {};
  popup(anchor, "lh-oq-pop lh-trash-pop", "废纸篓", (el) => {
    el.createDiv({ cls: "lh-popup-title", text: "废纸篓" });
    const text = el.createDiv({ cls: "lh-trash-text", text: "正在读取…", attr: { role: "status" } });
    let foot: HTMLElement | null = null;
    stop = trashPanel(app, ai, (words, buttons) => {
      const focused = el.contains(el.ownerDocument.activeElement);
      text.setText(words);
      enter(text);
      foot?.remove();
      foot = buttons.length ? el.createDiv({ cls: "lh-oq-pop-foot" }) : null;
      for (const b of buttons) {
        foot!.createEl("button", { cls: b.kind === "text" ? "ls-btn-text" : b.kind === "danger" ? "ls-btn ls-btn-danger" : "ls-btn", text: b.label, attr: { type: "button" } }).onclick = b.run;
      }
      if (foot) enter(foot);
      if (focused) focusFirst(el); // 按钮换掉了，焦点留在浮层里
    });
  }, { side: true, sheet: isSheet(), onClose: () => stop() });
}
