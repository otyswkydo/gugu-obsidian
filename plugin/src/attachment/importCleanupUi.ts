// 导入原件清理的确认弹窗（电脑上）：「导入」跑完后找整理完、还没处理过原件的批次，一批问一次。
//   规则在 importCleanup.ts；确认后用系统废纸篓（清空前可以从废纸篓放回），结果记进那一批的 清单.md。
import { Notice, TFile, type App } from "obsidian";
import { P } from "../paths";
import { nodeRequire, vaultBase } from "../desktopCommand";
import { pruneEmptyDirs } from "../import/batch";
import { TransientModal } from "../ui/modal";
import { snapList } from "../ui/snapWindow";
import { cleanupCandidates, cleanupNote, cleanupRecorded, formatCleanupSize, referencedFiles, skipReason } from "./importCleanup";

const IMPORTED = `${P.materials}/导入`;

/** 除了这一批的清单和导入询问，库里有笔记链接、嵌入或写到了这个文件（按完整路径和文件名都查）就算用到 */
async function usedFiles(app: App, manifest: TFile, files: TFile[]): Promise<Set<string>> {
  const notes: Array<{ path: string; text: string }> = [];
  for (const md of app.vault.getMarkdownFiles()) {
    if (md.path === manifest.path) continue;
    notes.push({ path: md.path, text: await app.vault.cachedRead(md) });
  }
  return referencedFiles(manifest.path, files.map((f) => f.path), notes);
}

/** 「导入」跑完时调：一批一批问 */
export async function offerImportCleanup(app: App, today: string) {
  const manifests = app.vault.getFiles().filter((f) => f.name === "清单.md" && f.parent?.parent?.path === IMPORTED);
  for (const manifest of manifests) {
    const md = await app.vault.cachedRead(manifest);
    if (cleanupRecorded(md)) continue;
    const dir = manifest.parent!.path;
    const inBatch = app.vault.getFiles().filter((f) => f.path.startsWith(`${dir}/`));
    const rel = (f: TFile) => f.path.slice(dir.length + 1);
    const used = await usedFiles(app, manifest, inBatch);
    const names = new Set(cleanupCandidates(md, inBatch.map(rel), (p) => used.has(`${dir}/${p}`)));
    const files = inBatch.filter((f) => names.has(rel(f)));
    if (!files.length) continue;
    const stopped = await new Promise<boolean>((done) => new CleanupModal(app, manifest, files, (f) => skipReason(md, rel(f)), today, done).open());
    if (stopped) return; // 切页时被收起：剩下的批次下次导入完再问
  }
}

// 「导入」跑完主页会重画：弹窗留着等用户选
class CleanupModal extends TransientModal {
  constructor(app: App, private manifest: TFile, private files: TFile[], private why: (f: TFile) => string | null, private today: string, private done: (stopped: boolean) => void) { super(app, "keepOnRedraw"); }
  private stopped = false;
  protected dismiss() {
    this.stopped = true;
    super.dismiss();
  }
  onOpen() {
    this.setTitle("清理导入的原件");
    const total = this.files.reduce((s, f) => s + f.stat.size, 0);
    this.contentEl.createEl("p", { cls: "ls-modal-sub", text: `「${this.manifest.parent!.name}」整理完了。下面 ${this.files.length} 个原件笔记里没用到，共 ${formatCleanupSize(total)}；同名 .txt 和清单留着。${this.files.some((f) => this.why(f) !== null) ? "写着原因的是 AI 自己跳过、没有导入的。" : ""}` });
    snapList(this.contentEl.createDiv(), this.files, (el, f) => {
      const row = el.createDiv({ cls: "lh-cleanup-row" });
      row.createSpan({ text: f.name });
      const why = this.why(f);
      row.createSpan({ cls: "lh-meta", text: (why ? `${why}，` : "") + formatCleanupSize(f.stat.size) });
    });
    const btns = this.contentEl.createDiv({ cls: "modal-button-container" });
    btns.createEl("button", { cls: "ls-btn-text", text: "先留着" }).onclick = () => void this.finish(null);
    btns.createEl("button", { cls: "ls-btn-primary", text: "移到废纸篓" }).onclick = () => void this.trash();
    this.focusContent();
  }
  private async trash() {
    const trashed: TFile[] = [];
    for (const f of this.files) {
      try {
        await this.app.vault.trash(f, true);
        trashed.push(f);
      } catch (e) {
        console.error("[咕咕] 原件移到废纸篓", f.path, e);
      }
    }
    try {
      const base = vaultBase(this.app);
      if (base) pruneEmptyDirs({ fs: nodeRequire("fs"), path: nodeRequire("path"), base }, this.manifest.parent!.path);
    } catch (e) {
      console.error("[咕咕] 清理空文件夹", e);
    }
    new Notice(trashed.length === this.files.length ? `已移到废纸篓：${trashed.length} 个，${formatCleanupSize(trashed.reduce((s, f) => s + f.stat.size, 0))}` : `移了 ${trashed.length} 个，${this.files.length - trashed.length} 个没移成，还在原处`);
    await this.finish(trashed.map((f) => f.name));
  }
  /** 记进清单（trashed 为 null = 先留着）；直接关掉弹窗不记，下次导入完再问 */
  private async finish(trashed: string[] | null) {
    try {
      await this.app.vault.process(this.manifest, (t) => t.replace(/\s*$/u, "\n") + cleanupNote(this.today, trashed));
    } catch (e) {
      new Notice("没能记进清单：" + (e as Error).message);
    }
    this.close();
  }
  onClose() {
    super.onClose();
    this.done(this.stopped);
  }
}
