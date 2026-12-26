// 附件：新附件自动命名、笔记改名后跟着改名、本机识别、整理现有附件。命名规则在 naming.ts。
import { Notice, Platform, TFile, type App, type Plugin } from "obsidian";
import { focusFirst } from "../ui/focus";
import { TransientModal } from "../ui/modal";
import { snapList } from "../ui/snapWindow";
import { P } from "../paths";
import { ATTACH_RULES, attachmentName, shouldRename, extOf, followRename, inRecognizeScope, isDoc, isImage, TEXTUTIL_EXT, isPdf, misnamed, wantsText, noteOfAttachment, ocrPath, pairedMove, tidyPlan, withoutPairedTxt, type AttachSettings } from "./naming";
import { PDF_OCR_PAGES, pdfToText } from "./pdf";
import { followDelete } from "./orphanUi";
import { importFiles, installs, type TextResult } from "../import/plan";
import { diskPath, inboxPrefix } from "../import/batch";
import { execCommand, nodeRequire, vaultBase } from "../desktopCommand";
import { visionRunner } from "./vision";


export interface AttachConfig extends AttachSettings { ocr: "关" | "本机" | "AI" }
const attachFiles = (app: App) => app.vault.getFiles().filter((f) => f.path.startsWith(`${ATTACH_RULES.folder}/`));

type Exec = (cmd: string, args: string[], timeout?: number) => Promise<string | null>;
const exec: Exec = (cmd, args, timeout) => execCommand(cmd, args, timeout).catch(() => null);
let vision: ((args: string[]) => Promise<string | null>) | undefined;
const runSwift = (args: string[]) => (vision ??= visionRunner({
  fs: nodeRequire("fs"), os: nodeRequire("os"), path: nodeRequire("path"), crypto: nodeRequire("crypto"), exec,
}))(args);

function pandocPath() {
  const fs = nodeRequire<typeof import("fs")>("fs");
  return ["/opt/homebrew/bin/pandoc", "/usr/local/bin/pandoc", "/usr/bin/pandoc"].find(p => fs.existsSync(p));
}
export async function toolAvailable(tool: keyof typeof installs) {
  if (tool === "vision") return Platform.isMacOS && await exec("/usr/bin/xcrun", ["swift", "--version"]) !== null;
  const bin = pandocPath();
  return !!bin && await exec(bin, ["--version"], 5000) !== null;
}
// 同步进来的文件要等同步把同名 .txt 带过来，再判断要不要识别
const SYNC_WAIT_MS = 5000;
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
// 启动扫描、同步和手动重试共用一条队列。结果按原件版本保存。
class TextQueue {
  generatedText: (path: string) => void = () => {};
  pending = new Map<string, Promise<void>>();
  results = new Map<string, { file: TFile; mtime: number; result: TextResult }>();
  listeners = new Set<() => void>();
  probes = new Map<string, Promise<boolean>>();
  private notices = new Map<string, string[]>();
  private tail = Promise.resolve();
  private timer?: number;
  private generated = 0;
  constructor(private app: App) {}
  changed() { for (const fn of this.listeners) fn(); }
  probe(key: string, test: () => Promise<boolean>) {
    if (!this.probes.has(key)) this.probes.set(key, test());
    return this.probes.get(key)!;
  }
  result(file: TFile) {
    const saved = this.results.get(file.path);
    return saved?.file === file && saved.mtime === file.stat.mtime ? saved.result : undefined;
  }
  run(file: TFile, wait: boolean) {
    const path = file.path, mtime = file.stat.mtime;
    const pending = this.pending.get(path);
    if (pending) return pending;
    if (this.result(file)?.issue) return Promise.resolve();
    const synced = wait ? sleep(SYNC_WAIT_MS) : Promise.resolve();
    const job = this.tail.then(async () => {
      await synced;
      if (this.app.vault.getAbstractFileByPath(path) !== file || file.path !== path) return;
      if (await this.app.vault.adapter.exists(ocrPath(path))) return;
      if (path.startsWith(inboxPrefix) && hasOtherOriginal(file)) return;
      let result: TextResult;
      try {
        result = await convert(this.app, file, this);
      } catch (e) {
        console.error("[咕咕] 附件转文字", path, e);
        result = { issue: "转换失败" };
      }
      this.results.set(path, { file, mtime, result });
      if (path.startsWith(inboxPrefix) && this.listeners.size) return;
      if (result.issue) {
        const files = this.notices.get(result.issue) ?? [];
        files.push(file.name);
        this.notices.set(result.issue, files);
      } else if (path.startsWith(inboxPrefix)) this.generated++;
    }).finally(() => {
      this.pending.delete(path);
      this.changed();
      if (!this.pending.size) this.timer = window.setTimeout(() => {
        const lines = [...this.notices].map(([reason, files]) => reason + "：" + files[0] + (files.length > 1 ? " 等 " + files.length + " 个文件" : ""));
        if (this.generated) lines.unshift("已生成 " + this.generated + " 份文字");
        if (lines.length) new Notice(lines.join("\n"), 10000);
        this.notices.clear();
        this.generated = 0;
      }, 3000);
    });
    window.clearTimeout(this.timer);
    this.pending.set(path, job);
    this.changed();
    this.tail = job.catch(e => console.error("[咕咕] 附件转文字", e));
    return this.tail;
  }
}
const queues = new WeakMap<App, TextQueue>();
export function textQueue(app: App) {
  let queue = queues.get(app);
  if (!queue) queues.set(app, queue = new TextQueue(app));
  return queue;
}
const writeText = (app: App, file: TFile, wait = true) => textQueue(app).run(file, wait);

const hasOtherOriginal = (file: TFile) => file.parent?.children.some(f => f !== file && f instanceof TFile && wantsText(f.path) && ocrPath(f.path) === ocrPath(file.path));

async function convert(app: App, file: TFile, queue: TextQueue): Promise<TextResult> {
  const base = vaultBase(app);
  if (!base) throw new Error("需要本地文件");
  const fs = nodeRequire<typeof import("fs")>("fs"), path = nodeRequire<typeof import("path")>("path");
  const disk = { fs, path, base }, rel = file.path, abs = diskPath(disk, rel);
  const before = fs.statSync(abs);
  const missing = (tool: keyof typeof installs): TextResult => ({ tool, issue: "缺少工具：" + installs[tool] });
  const available = (tool: keyof typeof installs) => queue.probe(tool, () => toolAvailable(tool));
  let text: string | null = null, result: TextResult = {};
  if (isImage(rel) || isPdf(rel)) {
    if (!await available("vision")) return missing("vision");
    if (isImage(rel)) text = await runSwift([abs]);
    else {
      const pdf = await pdfToText(async (path, limit) => {
        const output = await runSwift(["--pdf", String(limit), path]);
        return output === null ? null : JSON.parse(output);
      }, abs);
      if (!pdf) return { issue: "PDF 未能提取文字" };
      text = pdf.text;
      if (pdf.truncated || pdf.partial) {
        result = { partial: true, issue: pdf.truncated ? "PDF 只识别了前 " + PDF_OCR_PAGES + " 页" : "PDF 只提取了部分页面" };
        if (!pdf.truncated) text = "（部分提取：" + result.issue + "）\n" + text;
      }
    }
  } else {
    if (Platform.isMacOS && TEXTUTIL_EXT.includes(extOf(rel))) text = await exec("/usr/bin/textutil", ["-convert", "txt", "-stdout", abs]);
    else {
      const bin = pandocPath();
      if (!bin || !await available("pandoc")) return missing("pandoc");
      text = await exec(bin, ["-t", "plain", "--wrap=none", abs]);
    }
  }
  if (text === null) return { issue: "转换失败" };
  const after = fs.statSync(diskPath(disk, rel));
  if (before.ino !== after.ino || before.mtimeMs !== after.mtimeMs || file.path !== rel) return { issue: "原件已变动，请重新检查" };
  if (rel.startsWith(inboxPrefix) && hasOtherOriginal(file)) return { issue: "同名原件共用文字稿" };
  try {
    fs.writeFileSync(diskPath(disk, ocrPath(rel)), text.trim() ? text.trim() + "\n" : "", { flag: "wx" });
    queue.generatedText(ocrPath(rel));
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  return text.trim() ? result : { issue: "无可读文字" };
}

/** 要不要自动生成同名 .txt：文档总是转（只是读出文字）；图片和 PDF 看「截图识别」设置是不是「本机」 */
const autoText = (file: TFile, cfg: AttachConfig) => wantsText(file.name) && (isDoc(file.name) || cfg.ocr === "本机");

/** 导入文件夹里还没有同名 .txt 的原件都转好：打开 Obsidian 时补一遍（先等同步），用户点补转时重新扫描（不等同步） */
export async function textForImports(app: App, cfg: AttachConfig, wait = false) {
  await renameSameStem(app);
  const all = app.vault.getFiles();
  const { candidates } = importFiles(all.map(f => f.path));
  const allowed = new Set(candidates);
  const existing = new Set(all.map(f => f.path));
  const files = all.filter(f => allowed.has(f.path) && autoText(f, cfg) && !existing.has(ocrPath(f.path)));
  await Promise.all(files.map((f) => writeText(app, f, wait).catch((e) => console.error("[咕咕] 导入原件转文字", e))));
}

/** 导入文件夹里同一个文件夹下同名不同格式的原件（a.jpeg 和 a.png）会抢同一个 a.txt：
 *  第一个以外的改名成「a-png.png」再转文字。用 Obsidian 改名，旧笔记里引用它们的链接跟着改 */
async function renameSameStem(app: App) {
  const files = app.vault.getFiles().filter((f) => f.path.startsWith(`${P.importDir}/`) && wantsText(f.name));
  const taken = new Set(app.vault.getFiles().map((f) => f.path));
  const seen = new Set<string>();
  let n = 0;
  for (const f of files.sort((a, b) => a.path.localeCompare(b.path))) {
    const key = ocrPath(f.path);
    if (!seen.has(key)) { seen.add(key); continue; }
    const base = f.path.slice(0, -(f.extension.length + 1));
    let to = `${base}-${f.extension}.${f.extension}`;
    for (let i = 2; taken.has(to) || seen.has(ocrPath(to)); i++) to = `${base}-${f.extension}${i}.${f.extension}`;
    try {
      await app.fileManager.renameFile(f, to);
      taken.add(to);
      seen.add(ocrPath(to));
      n++;
    } catch (e) { console.error("[咕咕] 同名原件改名", e); }
  }
  if (n) new Notice(`导入文件夹里有 ${n} 个同名不同格式的文件，已在名字后面加上格式，好各转各的文字`);
}

export function startAttachments(plugin: Plugin, config: () => AttachConfig) {
  const { app } = plugin;
  // Obsidian 关着时放进导入文件夹的原件不会触发新建：打开时补一遍
  app.workspace.onLayoutReady(() => void textForImports(app, config(), true));
  plugin.registerEvent(app.vault.on("modify", file => {
    if (file instanceof TFile && file.path.startsWith(inboxPrefix) && inRecognizeScope(file.path) && autoText(file, config())) void writeText(app, file);
  }));
  plugin.registerEvent(app.vault.on("delete", file => {
    textQueue(app).results.delete(file.path);
    // 附件、素材里的原件删了，同名识别文字跟着进废纸篓（orphanUi.ts）
    if (file instanceof TFile && app.workspace.layoutReady) followDelete(app, file.path);
  }));
  plugin.registerEvent(
    app.vault.on("create", (file) => {
      if (!(file instanceof TFile) || !app.workspace.layoutReady || !inRecognizeScope(file.path) || file.extension === "txt") return;
      const cfg = config();
      // 素材、资料和导入里的图片、PDF、文档：只生成同名 .txt，不改名
      if (!file.path.startsWith(`${ATTACH_RULES.folder}/`)) {
        if (autoText(file, cfg)) void writeText(app, file).catch((e) => console.error("[咕咕] 附件识别", e));
        return;
      }
      // 已经符合规则的（别的设备同步过来的）不动
      if (!cfg.attachManage || noteOfAttachment(cfg, file.name)) return;
      const note = app.workspace.getActiveFile();
      if (!note || note.extension !== "md") return;
      // 等 Obsidian 把链接写进笔记，再确认当前笔记确实引用了它（同步来的图不属于当前笔记），然后改名，链接才会跟着更新
      const refs = () => new Set(Object.keys(app.metadataCache.resolvedLinks[note.path] ?? {}));
      const go = () => {
        void (async () => {
          const to = attachmentName(cfg, file.name, note.basename, new Date(), (p) => !!app.vault.getAbstractFileByPath(p));
          if (!to) return;
          await app.fileManager.renameFile(file, to);
          if (autoText(file, cfg)) await writeText(app, file);
        })().catch((e) => console.error("[咕咕] 附件命名", e));
      };
      window.setTimeout(() => {
        if (shouldRename(file.path, note.path, refs())) return go();
        // 元数据可能还没更新：再等一次 resolved 事件（最多 5 秒），仍没引用就不动
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          app.metadataCache.offref(ref);
          if (ok) go();
        };
        const ref = app.metadataCache.on("resolved", () => finish(shouldRename(file.path, note.path, refs())));
        window.setTimeout(() => finish(shouldRename(file.path, note.path, refs())), 5000);
      }, 600);
    }),
  );
  plugin.registerEvent(
    app.vault.on("rename", (file, oldPath) => {
      // 原件移动或改名，同名 .txt 一起走（全库，不看附件管理开关）
      const pair = file instanceof TFile ? pairedMove(oldPath, file.path, app.vault.getFiles().map((f) => f.path)) : null;
      if (pair) {
        const txt = app.vault.getAbstractFileByPath(pair[0]);
        if (txt instanceof TFile && !app.vault.getAbstractFileByPath(pair[1]))
          void app.fileManager.renameFile(txt, pair[1]).catch((e) => console.error("[咕咕] 同名文字跟随移动", e));
      }
      const cfg = config();
      if (!cfg.attachManage || !(file instanceof TFile) || file.extension !== "md" || oldPath.startsWith(`${ATTACH_RULES.folder}/`)) return;
      const oldNote = oldPath.slice(oldPath.lastIndexOf("/") + 1).replace(/\.md$/, "");
      if (oldNote === file.basename) return;
      const moves = withoutPairedTxt(followRename(cfg, attachFiles(app).map((f) => f.path), oldNote, file.basename));
      void (async () => {
        for (const [from, to] of moves) {
          const f = app.vault.getAbstractFileByPath(from);
          if (f instanceof TFile && !app.vault.getAbstractFileByPath(to)) await app.fileManager.renameFile(f, to);
        }
      })().catch((e) => console.error("[咕咕] 附件跟随改名", e));
    }),
  );
}

/** 「整理现有附件」：先预览，确认后才改名 */
export function tidyAttachments(app: App, cfg: AttachConfig, trigger?: HTMLElement) {
  const files = attachFiles(app);
  const refs = new Map<string, string>();
  for (const [note, targets] of Object.entries(app.metadataCache.resolvedLinks))
    for (const t of Object.keys(targets)) if (t.startsWith(`${ATTACH_RULES.folder}/`) && !refs.has(t)) refs.set(t, note.slice(note.lastIndexOf("/") + 1).replace(/\.md$/, ""));
  const all = tidyPlan(cfg, files.map((f) => f.path), (p) => refs.get(p) ?? null, (p) => new Date((app.vault.getAbstractFileByPath(p) as TFile).stat.ctime));
  const plan = withoutPairedTxt(all);
  const skipped = misnamed(cfg, files.map((f) => f.path)).length - plan.filter(([from]) => extOf(from) !== "txt").length;
  new TidyModal(app, plan, skipped).open(trigger);
}

// 改名会触发主页重画：弹窗留着等用户确认
class TidyModal extends TransientModal {
  constructor(app: App, private plan: Array<[string, string]>, private skipped: number) { super(app, "keepOnRedraw"); }
  onOpen() {
    this.setTitle("整理现有附件");
    if (!this.plan.length) this.contentEl.createEl("p", { text: "没有需要改名的附件。" });
    else {
      this.contentEl.createEl("p", { cls: "ls-modal-sub", text: `将改名 ${this.plan.length} 个文件，笔记里的链接会一起更新：` });
      snapList(this.contentEl.createDiv(), this.plan, (el, [from, to]) => {
        el.createDiv({ cls: "lh-cleanup-row", text: `${from.split("/").pop()} → ${to.split("/").pop()}` });
      });
    }
    if (this.skipped > 0) this.contentEl.createEl("p", { text: `另有 ${this.skipped} 个附件没有笔记引用，不改名，可在附件文件夹里查看。` });
    if (!this.plan.length) return void focusFirst(this.modalEl);
    const row = this.contentEl.createDiv({ cls: "modal-button-container" });
    row.createEl("button", { cls: "ls-btn-text", text: "取消" }).onclick = () => this.close();
    row.createEl("button", { text: "确认整理", cls: "ls-btn-primary" }).onclick = () => void this.run();
    this.focusContent();
  }
  private async run() {
    let n = 0;
    for (const [from, to] of this.plan) {
      const f = this.app.vault.getAbstractFileByPath(from);
      if (f instanceof TFile && !this.app.vault.getAbstractFileByPath(to)) { await this.app.fileManager.renameFile(f, to); n++; }
    }
    new Notice(`已整理 ${n} 个附件`);
    this.close();
  }
}
