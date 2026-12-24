import { execCommand, nodeRequire, openTerminalScript, vaultBase } from "../desktopCommand";
import { Notice, Platform, type TFile } from "obsidian";
import { parseFrontmatter, unquote } from "../frontmatter";
import { MINE, P } from "../paths";
import { logicalToday } from "../day";
import { ensureLocal } from "../store";
import type { PluginHost } from "../host";
import { wantsText, ocrPath, isDoc } from "../attachment/naming";
import { manifestRows } from "../attachment/importCleanup";
import { textForImports, textQueue, toolAvailable } from "../attachment/service";
import { batchRoot, batchName, diskPath, inboxPrefix, moveBatch, type Disk } from "./batch";
import { importFiles, type ImportStatus, type Importer, type ToolProblem } from "./plan";
import { applySorted, sortDuplicates, streamSha256 } from "./dedupe";

export type { ImportStatus, ToolProblem } from "./plan";
export type { Importer } from "./plan";

async function launchInstall(tool: ToolProblem["tool"]) {
  if (tool === "vision") {
    await execCommand("/usr/bin/xcode-select", ["--install"]);
    return;
  }
  const fs = nodeRequire<typeof import("fs")>("fs");
  const brew = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find(p => fs.existsSync(p));
  const script = brew ? [brew + " install pandoc"] : [
    "echo '安装 Homebrew 需要输入开机密码。'",
    'installer=$(/usr/bin/curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)',
    '/bin/bash -c "$installer"',
    'if [[ -x /opt/homebrew/bin/brew ]]; then /opt/homebrew/bin/brew install pandoc; else /usr/local/bin/brew install pandoc; fi',
  ];
  await openTerminalScript("安装Pandoc", ["#!/bin/zsh", "set -e", ...script, ""].join("\n"));
}

export function createImporter(plugin: PluginHost): Importer {
  const { app, ai, store } = plugin, queue = textQueue(app);
  queue.generatedText = path => ai.generatedText(path);
  let queuedBatch: string | undefined;
  let locking = false, baseline = new Set<TFile>();
  const active = () => ai.queue.jobs.some(job => job.action === "导入" && job.status !== "失败");
  const writable = () => {
    if (!Platform.isDesktopApp) throw new Error("在电脑上导入");
    if (plugin.lock) throw new Error("当前库只读");
  };
  const installing = new Map<ToolProblem["tool"], () => void>();
  plugin.register(() => { for (const stop of installing.values()) stop(); });
  const disk = (): Disk => {
    const base = vaultBase(app);
    if (!base) throw new Error("找不到本地库路径");
    return { fs: nodeRequire("fs"), path: nodeRequire("path"), base };
  };
  const asks = P.aiRequests + "/询问/";
  /** 队里失败的「导入」；或者上一次「导入」跑完了但这一批没做完，AI 最后说的话 */
  function aiError(left: ImportStatus["unfinished"]): string | null {
    const job = ai.queue.jobs.find(j => j.action === "导入" && j.status === "失败");
    if (job) return job.error || "AI 没做完";
    const log = ai.log;
    if (left?.kind !== "继续" || active() || log?.action !== "导入" || !log.result) return null;
    return log.result.error || log.result.result || null;
  }
  /** 导入询问的状态、批次清单有没有没导完的行：按 (文件, mtime, size) 记住，没改就不再读盘 */
  const parsed = new WeakMap<TFile, { mtime: number; size: number; value: boolean }>();
  async function readFlag(f: TFile, fn: (text: string) => boolean) {
    const { mtime, size } = f.stat;
    const saved = parsed.get(f);
    if (saved?.mtime === mtime && saved.size === size) return saved.value;
    const value = fn(await app.vault.cachedRead(f));
    parsed.set(f, { mtime, size, value });
    return value;
  }
  const isAsking = (text: string) => unquote(parseFrontmatter(text).fm.状态 ?? "") === "待答";
  const hasLeft = (text: string) => manifestRows(text).some(row => !row.dest);
  async function unfinished(files: TFile[]): Promise<ImportStatus["unfinished"]> {
    for (const f of files) {
      if (!f.path.startsWith(asks) || !/导入.*轮.*\.md$/u.test(f.name) || f.path.slice(asks.length).includes("/")) continue;
      if (await readFlag(f, isAsking)) return { kind: "待答", path: f.path };
    }
    const batches = new Map<string, TFile | null>();
    for (const f of files) {
      if (!f.path.startsWith(batchRoot + "/")) continue;
      const [name, ...rest] = f.path.slice(batchRoot.length + 1).split("/");
      if (!rest.length || !/^\d{4}-\d{2}-\d{2} /u.test(name)) continue;
      const path = batchRoot + "/" + name;
      if (!batches.has(path)) batches.set(path, null);
      if (rest.join("/") === "清单.md") batches.set(path, f);
    }
    for (const [path, manifest] of batches) {
      if (!manifest || await readFlag(manifest, hasLeft)) return { kind: "继续", path };
    }
    return null;
  }
  const texts = new WeakMap<TFile, { mtime: number; size: number; partial: boolean }>();
  async function hasText(file: TFile) {
    const { mtime, size } = file.stat;
    const saved = texts.get(file);
    if (saved?.mtime === mtime && saved.size === size) return saved;
    const text = size ? (await app.vault.cachedRead(file)).trim() : "";
    const info = { mtime, size, partial: /^（(?:部分提取：|只识别了前 \d+ 页）)/u.test(text) };
    texts.set(file, info);
    return info;
  }
  let statusRun: Promise<ImportStatus> | null = null;
  async function inspect(files = app.vault.getFiles()) {
    const byPath = new Map(files.map(f => [f.path, f]));
    const { candidates, excluded, owners, readable, stored, withText, noText } = importFiles(files.map(f => f.path));
    const status: ImportStatus = { candidates, excluded, readable: readable.length, stored: stored.length, withText: 0, converting: 0, needText: withText.length + noText.length, installing: [...installing.keys()], missingTool: [], failed: [], partial: [], aiError: null,
      unfinished: await unfinished(files), running: locking || active(), nextBatch: active() ? candidates.filter(p => !baseline.has(byPath.get(p)!)).length : 0 };
    status.aiError = aiError(status.unfinished);
    const ready = [...readable, ...stored].map(p => byPath.get(p)!);
    for (const p of [...withText, ...noText]) {
      const file = byPath.get(p)!;
      const txt = byPath.get(ocrPath(p)), result = queue.result(file);
      if (owners.get(ocrPath(p))! > 1) { status.failed.push({ path: p, issue: "同名不同格式，点「重转」会自动改名" }); continue; }
      if (queue.pending.has(p)) { status.converting++; continue; }
      const text = txt && await hasText(txt);
      if (result?.partial || text?.partial) status.partial.push({ path: p, issue: result?.issue || "部分转换" });
      // 有同名 .txt 就算转过了：空的是图里本来没有字（照片），不是失败
      if (txt) {
        status.withText++;
        ready.push(file, txt);
        continue;
      }
      if (result?.tool) {
        let problem = status.missingTool.find(t => t.tool === result.tool);
        if (!problem) { problem = { tool: result.tool, files: [] }; status.missingTool.push(problem); }
        problem.files.push(p);
      } else if (result?.issue) status.failed.push({ path: p, issue: result.issue });
      else if (!isDoc(p) && plugin.settings.ocr !== "本机") status.failed.push({ path: p, issue: "设置里「图片文字识别」没选「本机识别」" });
    }
    return { status, ready };
  }

  async function lockBatch(source: string, onlyReady: boolean) {
    const files = app.vault.getFiles();
    baseline = new Set(files.filter(f => f.path.startsWith(inboxPrefix)));
    const locked = new Map([...baseline].map(f => [f, { path: f.path, size: f.stat.size, mtime: f.stat.mtime }]));
    const { status, ready } = await inspect(files);
    if (status.unfinished?.kind === "待答") throw new Error("请先回答：" + status.unfinished.path);
    if (status.unfinished) return status.unfinished.path;
    if (status.converting) throw new Error("正在转文字，请稍后再试");
    if (!onlyReady && status.withText < status.needText) throw new Error("还有原件缺少文字，请补转或只导入已就绪的文件");
    const io = disk();
    const selected = ready.map(f => {
      const { path, size, mtime } = locked.get(f)!;
      if (f.path !== path || app.vault.getAbstractFileByPath(path) !== f) throw new Error("原件已变化，请刷新：" + path);
      const stat = io.fs.statSync(diskPath(io, path));
      if (stat.size !== size || Math.abs(stat.mtimeMs - mtime) >= 1) throw new Error("原件已变化，请刷新：" + path);
      return { path, stat };
    });
    for (const { path } of selected) {
      if (!await ensureLocal(store, path)) throw new Error("请等待文件下载：" + path);
    }
    // 查重要读文件算哈希（异步），放在最后一次校验之前；校验时原件变了会报「原件已变化」
    // 内容和库里已有的（我的/ 下）完全相同的不进批次，移进废纸篓；以前导入过的看 .lifesystem/imported.json
    const existing = files.map(f => f.path).filter(p => p.startsWith(MINE + "/") && !p.startsWith(inboxPrefix));
    const sorted = await sortDuplicates(io, streamSha256(io.fs, nodeRequire<typeof import("crypto")>("crypto")), selected.map(f => f.path), existing);
    // 最后一次校验后同步成组移动，检查过程中同步来的文件不会扩大名单。
    const paired = new Set(selected.filter(f => wantsText(f.path)).map(f => ocrPath(f.path)));
    const ownersByDir = new Map<string, Map<string, number>>();
    for (const { path, stat } of selected) {
      const at = diskPath(io, path), now = io.fs.statSync(at);
      if (now.ino !== stat.ino || now.mtimeMs !== stat.mtimeMs || now.size !== stat.size) throw new Error("原件已变化，请刷新：" + path);
      const fd = io.fs.openSync(at, "r");
      try { io.fs.readSync(fd, Buffer.alloc(1), 0, 1, 0); } finally { io.fs.closeSync(fd); }
      if (path.endsWith(".txt")) {
        const dir = io.path.dirname(at);
        let owners = ownersByDir.get(dir);
        if (!owners) {
          owners = new Map<string, number>();
          for (const name of io.fs.readdirSync(dir)) if (wantsText(name) && !name.startsWith(".")) owners.set(ocrPath(name), (owners.get(ocrPath(name)) ?? 0) + 1);
          ownersByDir.set(dir, owners);
        }
        const count = owners.get(io.path.basename(path)) ?? 0;
        if (count > 1 || (count === 1 && !paired.has(path))) throw new Error("同名原件已变化，请刷新：" + path);
      }
    }
    const target = batchName(logicalToday(), source);
    const batch = applySorted(io, sorted, selected.map(f => f.path), target, keep => moveBatch(io, target, keep, "next"));
    if (sorted.dups.length) new Notice(`跳过 ${sorted.dups.length} 个和库里重复的原件（已移进废纸篓）`);
    return batch;
  }
  // 所有队列入口（包括旧手机请求和失败重试）在真正发给模型前再核实批次。
  ai.prepare = async (action, param) => {
    if (action !== "导入") return;
    writable();
    if (!param && locking) throw new Error("导入正在准备中");
    if (!queuedBatch || queuedBatch !== param) baseline = new Set(app.vault.getFiles().filter(f => f.path.startsWith(inboxPrefix)));
    queuedBatch = undefined;
    const pending = await unfinished(app.vault.getFiles());
    if (pending?.kind === "待答") throw new Error("请先回答：" + pending.path);
    const target = param || pending?.path || await lockBatch("导入", false);
    if (!target) throw new Error("这一批都和库里已有的重复，已移进废纸篓");
    if (!target.startsWith(batchRoot + "/") || !/^\d{4}-\d{2}-\d{2} [^/]+$/u.test(target.slice(batchRoot.length + 1)) || (pending && target !== pending.path)) throw new Error("请从当前未完成批次继续");
    const io = disk(), at = diskPath(io, target);
    if (!io.fs.statSync(at).isDirectory()) throw new Error("找不到批次：" + target);
    const manifest = diskPath(io, target + "/清单.md");
    if (io.fs.existsSync(manifest) && !manifestRows(io.fs.readFileSync(manifest, "utf8")).some(row => !row.dest)) throw new Error("这一批已完成");
    return target;
  };
  const importer: Importer = {
    // 开始卡和导入卡同时要状态：共用一次扫库（扫全库、读已转出的文字）
    status: () => (statusRun ??= inspect().then((r) => r.status).finally(() => { statusRun = null; })),
    onChange(cb) {
      queue.listeners.add(cb);
      let running = active();
      const off = ai.on(() => {
        if (running === active()) return;
        running = active();
        cb();
      });
      const changed = (f: { path: string }) => { if ([inboxPrefix, asks, batchRoot + "/"].some(prefix => f.path.startsWith(prefix))) cb(); };
      const refs = [app.vault.on("create", changed), app.vault.on("modify", changed), app.vault.on("delete", changed), app.vault.on("rename", (f, old) => { changed(f); changed({ path: old }); })];
      return () => { queue.listeners.delete(cb); off(); for (const ref of refs) app.vault.offref(ref); };
    },
    async install(tool) {
      writable();
      if (!Platform.isMacOS) throw new Error("请在 Mac 上安装转换工具");
      if (installing.has(tool)) return;
      let timer: number | undefined;
      const stop = () => {
        window.clearTimeout(timer);
        window.clearTimeout(deadline);
        installing.delete(tool);
      };
      const deadline = window.setTimeout(() => { stop(); queue.changed(); }, 600_000);
      installing.set(tool, stop);
      queue.changed();
      const schedule = () => { timer = window.setTimeout(poll, 5000); };
      async function poll() {
        try {
          const ready = await toolAvailable(tool);
          if (installing.get(tool) !== stop) return;
          if (!ready) { schedule(); return; }
          stop();
          queue.changed();
          await importer.retry();
        } catch (e) {
          if (installing.get(tool) === stop) { stop(); queue.changed(); }
          console.error("[咕咕] 安装转换工具", e);
        }
      }
      try {
        await launchInstall(tool);
        if (installing.get(tool) === stop) schedule();
      } catch (e) {
        if (installing.get(tool) === stop) { stop(); queue.changed(); }
        throw e;
      }
    },
    async retry() {
      writable();
      queue.probes.clear();
      for (const [p, saved] of queue.results) if (p.startsWith(inboxPrefix) && !saved.result.partial) queue.results.delete(p);
      await textForImports(app, plugin.settings);
    },
    async start({ source, onlyReady }) {
      writable();
      if (locking || active()) throw new Error("导入正在运行");
      locking = true;
      queue.changed();
      try {
        queuedBatch = await lockBatch(source, onlyReady) ?? undefined;
        if (queuedBatch) await ai.request("导入", queuedBatch);
      }
      finally { locking = false; queue.changed(); }
    },
  };
  return importer;
}
