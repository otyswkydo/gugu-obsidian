// 落单识别文字（原件已经不在的同名 .txt）：删原件时跟着走；以前留下的，「自检」跑完后问一次。
//   规则在 orphans.ts。一律移进库内废纸篓（.trash，和 Obsidian「删除文件」设置无关），清空前都能找回。
//   只看 我的/附件/ 和 素材/：我的/资料/ 里的 .txt 可能是用户自己放的，导入清理也会删原件、特意留 .txt
import { Notice, TFile, type App } from "obsidian";
import { TransientModal } from "../ui/modal";
import { snapList } from "../ui/snapWindow";
import { staleOrphans, txtToTrashAfterDelete } from "./orphans";
import { wantsText } from "./naming";

const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** 磁盘上这个文件夹里的文件名（含 .xxx.icloud 占位符，vault 看不到它们）；读不出来返回 null */
async function namesOnDisk(app: App, dir: string): Promise<string[] | null> {
  try {
    const r = await app.vault.adapter.list(dir || "/");
    return r.files.map((p) => p.slice(p.lastIndexOf("/") + 1));
  } catch {
    return null;
  }
}

/** 删了一个原件：等 2 秒（同步、外部移动常是先删后建）再核对一遍，同名 .txt 还该走就移进废纸篓 */
export function followDelete(app: App, deleted: string) {
  if (!wantsText(deleted)) return;
  window.setTimeout(() => void (async () => {
    const names = await namesOnDisk(app, dirOf(deleted));
    if (!names) return; // 看不到磁盘上有没有占位符，就不动
    const txt = txtToTrashAfterDelete(deleted, app.vault.getFiles().map((f) => f.path), names);
    const f = txt ? app.vault.getFileByPath(txt) : null;
    if (f) await app.vault.trash(f, false);
  })().catch((e) => console.error("[咕咕] 同名文字跟随删除", deleted, e)), 2000);
}

async function candidates(app: App): Promise<TFile[]> {
  const files = app.vault.getFiles();
  const byPath = new Map(files.map((f) => [f.path, f]));
  const dirs = new Map<string, string[] | null>();
  for (const f of files) {
    const dir = dirOf(f.path);
    if (f.extension === "txt" && !dirs.has(dir)) dirs.set(dir, await namesOnDisk(app, dir));
  }
  const stale = staleOrphans(files.map((f) => f.path), (p) => byPath.get(p)?.stat.mtime ?? Date.now(), (d) => dirs.get(d) ?? [], Date.now());
  // 看不到磁盘上有没有占位符的文件夹不动
  return stale.filter((p) => dirs.get(dirOf(p)) !== null).flatMap((p) => byPath.get(p) ?? []);
}

/** 「自检」跑完时调：有放了一天以上的落单识别文字就问一次 */
export async function offerOrphanCleanup(app: App) {
  const files = await candidates(app);
  if (files.length) new OrphanModal(app, files).open();
}

// 「自检」跑完主页会重画：弹窗留着等用户选
class OrphanModal extends TransientModal {
  constructor(app: App, private files: TFile[]) { super(app, "keepOnRedraw"); }
  onOpen() {
    this.setTitle("落单的识别文字");
    this.contentEl.createEl("p", { cls: "ls-modal-sub", text: `这 ${this.files.length} 份识别文字对应的原图或原文件已经不在了。` });
    snapList(this.contentEl.createDiv(), this.files, (el, f) => {
      const row = el.createDiv({ cls: "lh-cleanup-row lh-orphan-row" });
      row.createSpan({ cls: "lh-orphan-name", text: f.name });
      const dir = dirOf(f.path);
      if (dir) row.createSpan({ cls: "lh-orphan-dir", text: dir });
    });
    const btns = this.contentEl.createDiv({ cls: "modal-button-container" });
    btns.createEl("button", { cls: "ls-btn-text", text: "先留着" }).onclick = () => this.close();
    btns.createEl("button", { cls: "ls-btn-primary", text: "移到废纸篓" }).onclick = () => void this.trash();
    this.focusContent();
  }
  /** 确认时再核对一遍：弹窗开着期间原件可能同步回来了 */
  private async trash() {
    const still = new Set((await candidates(this.app)).map((f) => f.path));
    let moved = 0;
    for (const f of this.files) {
      if (!still.has(f.path)) continue;
      try {
        await this.app.vault.trash(f, false);
        moved++;
      } catch (e) {
        console.error("[咕咕] 落单识别文字移到废纸篓", f.path, e);
      }
    }
    new Notice(moved === this.files.length ? `已移到废纸篓：${moved} 份` : `移了 ${moved} 份，${this.files.length - moved} 份留在原处`);
    this.close();
  }
}
