// 自检本地清理弹窗：滞留的待 AI 请求（>7 天）、iCloud 冲突副本（待办/排队/state.json）、重复附件（桌面端）。
//   遵循界面规则与数据安全原则：所有删除先预览、等用户确认、再移进库内废纸篓；删行播 leave() 动画；列表用 snapList。
import { Notice, Platform, TFile, type App } from "obsidian";
import { listStaleRequests, type StaleRequest } from "../../ai/requests";
import { cleanDuplicateAttachments, findDuplicateAttachments, type DuplicateGroup } from "../../attachment/dedupe";
import { nodeRequire, vaultBase } from "../../desktopCommand";
import { streamSha256 } from "../../import/dedupe";
import { P, TRASH, under } from "../../paths";
import type { Store } from "../../store";
import { leave } from "../../ui/leave";
import { TransientModal } from "../../ui/modal";
import { openPath } from "../../ui/open";
import { snapList } from "../../ui/snapWindow";
import { findWatchedConflicts, type ConflictCopy } from "../../vault/conflicts";

const shortName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

async function scanVaultDuplicates(app: App): Promise<DuplicateGroup[]> {
  const base = vaultBase(app);
  if (!Platform.isDesktopApp || !base) return [];
  const fs = nodeRequire<typeof import("fs")>("fs");
  const crypto = nodeRequire<typeof import("crypto")>("crypto");
  const path = nodeRequire<typeof import("path")>("path");
  const sha = streamSha256(fs, crypto);

  const attachFiles = app.vault.getFiles().filter((f) => under(f.path, P.attachments));
  const entries = attachFiles.flatMap((f) => {
    try {
      const st = fs.statSync(path.join(base, ...f.path.split("/")));
      return st.isFile() && st.size > 0 ? [{ path: f.path, size: st.size, mtime: st.mtimeMs }] : [];
    } catch {
      return [];
    }
  });
  const mdFiles = app.vault.getMarkdownFiles();
  const notes = await Promise.all(
    mdFiles.map(async (f) => ({ path: f.path, text: await app.vault.cachedRead(f).catch(() => "") })),
  );
  return findDuplicateAttachments({
    attachments: entries,
    allAttachmentPaths: attachFiles.map((f) => f.path),
    notes,
    sha256: (rel) => sha(path.join(base, ...rel.split("/"))),
  });
}

/** 冲突副本对比弹窗：列出正本与冲突副本差异，并可打开正本或把副本移进废纸篓 */
class ConflictCompareModal extends TransientModal {
  constructor(
    app: App,
    private store: Store,
    private conflict: ConflictCopy,
    private onResolved: () => void,
  ) {
    super(app, "keepOnRedraw");
  }

  async onOpen() {
    this.setTitle(`对比冲突副本：${this.conflict.name}`);
    const [baseText, copyText] = await Promise.all([
      this.store.read(this.conflict.basePath),
      this.store.read(this.conflict.copyPath),
    ]);
    const baseLines = (baseText ?? "").split(/\r?\n/);
    const copyLines = (copyText ?? "").split(/\r?\n/);
    const baseSet = new Set(baseLines);
    const copySet = new Set(copyLines);
    const onlyBase = baseLines.filter((l) => l.trim() && !copySet.has(l));
    const onlyCopy = copyLines.filter((l) => l.trim() && !baseSet.has(l));

    if (!onlyBase.length && !onlyCopy.length) {
      this.contentEl.createEl("p", { cls: "ls-modal-sub", text: "两份文件内容完全一样，可以直接把冲突副本移进废纸篓。" });
    } else {
      const rows: { side: string; line: string }[] = [
        ...onlyBase.map((line) => ({ side: "正本", line })),
        ...onlyCopy.map((line) => ({ side: "副本", line })),
      ];
      this.contentEl.createEl("p", { cls: "ls-modal-sub", text: `正本独有 ${onlyBase.length} 行，副本独有 ${onlyCopy.length} 行。` });
      snapList(this.contentEl.createDiv(), rows, (el, item) => {
        const row = el.createDiv({ cls: "lh-cleanup-row lh-orphan-row" });
        row.createSpan({ cls: "ls-tag", text: item.side });
        row.createSpan({ cls: "lh-orphan-name", text: item.line });
      });
    }

    const btns = this.contentEl.createDiv({ cls: "modal-button-container" });
    btns.createEl("button", { cls: "ls-btn-text", text: "关闭", attr: { type: "button" } }).onclick = () => this.close();
    if (this.conflict.basePath.endsWith(".md")) {
      const openBase = btns.createEl("button", { cls: "ls-btn", text: "打开正本", attr: { type: "button" } });
      openBase.onclick = () => {
        void openPath(this.app, this.conflict.basePath);
        this.close();
      };
    }
    const trashBtn = btns.createEl("button", { cls: "ls-btn ls-btn-danger", text: "移到废纸篓", attr: { type: "button" } });
    trashBtn.onclick = async () => {
      trashBtn.disabled = true;
      try {
        const f = this.app.vault.getFileByPath(this.conflict.copyPath);
        if (f instanceof TFile) await this.app.vault.trash(f, false);
        else await this.store.move(this.conflict.copyPath, `${TRASH}/${this.conflict.name}`);
        new Notice(`已移进废纸篓：${this.conflict.name}`);
        this.onResolved();
        this.close();
      } catch (err) {
        trashBtn.disabled = false;
        new Notice("移进废纸篓失败：" + (err as Error).message);
      }
    };
    this.focusContent();
  }
}

export class SelfcheckLocalModal extends TransientModal {
  constructor(
    app: App,
    private store: Store,
    private today: string,
    private focus: "all" | "duplicates" = "all",
  ) {
    super(app, "keepOnRedraw");
  }

  async onOpen() {
    this.setTitle(this.focus === "duplicates" ? "重复附件" : "本地自检");
    await this.renderBody();
    this.focusContent();
  }

  private async renderBody() {
    const root = this.contentEl;
    root.empty();
    let hasSection = false;

    if (this.focus === "all") {
      const [stale, conflicts] = await Promise.all([
        listStaleRequests(this.store, this.today),
        findWatchedConflicts((dir) => this.store.list(dir)),
      ]);

      if (stale.length) {
        hasSection = true;
        this.renderStaleSection(root, stale);
      }
      if (conflicts.length) {
        hasSection = true;
        this.renderConflictsSection(root, conflicts);
      }
    }

    if (Platform.isDesktopApp && vaultBase(this.app)) {
      hasSection = true;
      await this.renderDuplicatesSection(root);
    } else if (this.focus === "duplicates") {
      root.createEl("p", { cls: "ls-modal-sub", text: "请在电脑上清理重复附件。" });
    }

    if (!hasSection) {
      root.createEl("p", { cls: "ls-modal-sub", text: "没有发现滞留请求、冲突副本或重复附件。" });
    }
    const foot = root.createDiv({ cls: "modal-button-container" });
    foot.createEl("button", { cls: "ls-btn-text", text: "关闭", attr: { type: "button" } }).onclick = () => this.close();
  }

  private renderStaleSection(root: HTMLElement, items: StaleRequest[]) {
    const sec = root.createDiv();
    sec.createEl("p", { cls: "ls-modal-sub", text: `滞留超过 7 天的待 AI 请求（${items.length} 条）` });
    snapList(sec.createDiv(), items, (el, req) => {
      const row = el.createDiv({ cls: "lh-cleanup-row lh-orphan-row" });
      row.createSpan({ cls: "lh-orphan-name", text: req.action });
      row.createSpan({ cls: "lh-orphan-dir", text: `${req.ageDays} 天前` });
      const del = row.createEl("button", { cls: "ls-btn-text ls-btn-danger", text: "删除", attr: { type: "button" } });
      del.onclick = async () => {
        del.disabled = true;
        try {
          await leave(row);
          await this.store.trash(req.path);
          new Notice(`已移进废纸篓：${shortName(req.path)}`);
        } catch (err) {
          del.disabled = false;
          new Notice("删除失败：" + (err as Error).message);
        }
      };
    });
  }

  private renderConflictsSection(root: HTMLElement, items: ConflictCopy[]) {
    const sec = root.createDiv();
    sec.createEl("p", { cls: "ls-modal-sub", text: `iCloud 冲突副本（${items.length} 份）` });
    snapList(sec.createDiv(), items, (el, c) => {
      const row = el.createDiv({ cls: "lh-cleanup-row lh-orphan-row" });
      row.createSpan({ cls: "lh-orphan-name", text: c.name });
      row.createSpan({ cls: "lh-orphan-dir", text: c.basePath });
      const btn = row.createEl("button", { cls: "ls-btn-text", text: "打开对比", attr: { type: "button" } });
      btn.onclick = () => new ConflictCompareModal(this.app, this.store, c, () => void this.renderBody()).open();
    });
  }

  private async renderDuplicatesSection(root: HTMLElement) {
    const sec = root.createDiv();
    const status = sec.createEl("p", { cls: "ls-modal-sub", text: "正在扫描重复附件…" });
    let groups: DuplicateGroup[];
    try {
      groups = await scanVaultDuplicates(this.app);
    } catch (err) {
      status.setText("扫描重复附件失败：" + (err as Error).message);
      return;
    }
    if (!groups.length) {
      status.setText("没有重复附件。");
      return;
    }
    const dupCount = groups.reduce((n, g) => n + g.duplicates.length, 0);
    const saved = groups.reduce((n, g) => n + g.size * g.duplicates.length, 0);
    status.setText(`发现 ${groups.length} 组重复附件（多余 ${dupCount} 份，约 ${formatSize(saved)}），确认后改写引用并移进废纸篓。`);
    snapList(sec.createDiv(), groups, (el, g) => {
      const row = el.createDiv({ cls: "lh-cleanup-row lh-orphan-row" });
      row.createSpan({ cls: "lh-orphan-name", text: shortName(g.keep) });
      const refs = g.duplicates.reduce((n, d) => n + d.refNotes.length, 0);
      row.createSpan({
        cls: "lh-orphan-dir",
        text: `删 ${g.duplicates.length} 份 · ${formatSize(g.size * g.duplicates.length)}${refs ? ` · 改 ${refs} 处引用` : ""}`,
      });
    });
    const act = sec.createDiv({ cls: "modal-button-container" });
    const run = act.createEl("button", { cls: "ls-btn-primary", text: "清理重复", attr: { type: "button" } });
    run.onclick = async () => {
      run.disabled = true;
      try {
        const res = await cleanDuplicateAttachments(groups, {
          allNotePaths: () => this.app.vault.getMarkdownFiles().map((f) => f.path),
          readNote: async (p) => {
            const f = this.app.vault.getFileByPath(p);
            return f instanceof TFile ? this.app.vault.read(f) : null;
          },
          writeNote: async (p, text) => {
            const f = this.app.vault.getFileByPath(p);
            if (!(f instanceof TFile)) throw new Error(`找不到 ${p}`);
            await this.app.vault.process(f, () => text);
          },
          trash: async (p) => {
            const f = this.app.vault.getFileByPath(p);
            if (!(f instanceof TFile)) throw new Error(`找不到 ${p}`);
            await this.app.vault.trash(f, false);
          },
        });
        const msg = res.skipped.length
          ? `已清理 ${res.trashed} 份重复附件（改了 ${res.rewrittenNotes} 篇笔记），另有 ${res.skipped.length} 份跳过`
          : `已清理 ${res.trashed} 份重复附件（改了 ${res.rewrittenNotes} 篇笔记）`;
        new Notice(msg, 8000);
        await this.renderBody();
      } catch (err) {
        run.disabled = false;
        new Notice("清理失败：" + (err as Error).message);
      }
    };
  }
}

/** 自检跑完后检查：有滞留请求或 iCloud 冲突副本时打开本地自检弹窗 */
export async function offerLocalSelfcheck(app: App, store: Store, today: string) {
  const [stale, conflicts] = await Promise.all([
    listStaleRequests(store, today),
    findWatchedConflicts((dir) => store.list(dir)),
  ]);
  if (stale.length || conflicts.length) {
    new SelfcheckLocalModal(app, store, today, "all").open();
  }
}
