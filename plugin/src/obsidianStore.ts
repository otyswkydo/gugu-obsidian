// Store 的 Obsidian 实现。只用 Vault / DataAdapter 的公开接口，手机上也能跑（没有 Node / Electron）。
import { App, TFile, normalizePath } from "obsidian";
import { icloudPlaceholder, type Store, type FileState } from "./store";

export class ObsidianStore implements Store {
  /** 自己最近一次写进去的内容；文件改动事件里内容和它一样，说明是自己写的，不用重画（免得打断完成动画） */
  readonly recent = new Map<string, string>();

  /** 插件马上要删、要移走的文件（删一轮询问）：路径 → 时间。随后的删除、改名事件不重画页面，免得关掉正开着的弹窗 */
  private quiet = new Map<string, number>();
  quietly(path: string) {
    this.quiet.set(normalizePath(path), Date.now());
  }

  /** 插件自己最近写、移、删过的路径 → 时间：AI 在跑的时候用户在主页上也会改东西，靠它不把这些算成 AI 改的 */
  private touched = new Map<string, number>();
  private touch(...paths: string[]) {
    for (const p of paths) this.touched.set(p, Date.now());
  }
  /** 刚到的这个文件事件是不是插件自己写出来的 */
  justWrote(path: string) {
    const at = this.touched.get(normalizePath(path));
    return at !== undefined && Date.now() - at < 2000;
  }

  /** 这次改动是不是只是自己刚写的那一版 */
  async isOwnWrite(path: string) {
    path = normalizePath(path);
    const at = this.quiet.get(path);
    if (at !== undefined && Date.now() - at < 5000) return true;
    const mine = this.recent.get(path);
    if (mine === undefined) return false;
    const now = await this.read(path).catch(() => null);
    // 别处改过了：以后又改回和自己写的那版一字不差（勾上又取消勾选），也是别处改的，要重画
    if (now !== mine && this.recent.get(path) === mine) this.recent.delete(path);
    return now === mine;
  }

  constructor(private app: App) {}

  private get adapter() {
    return this.app.vault.adapter;
  }

  /** 同一个文件同时被几张卡读：共用一次（今天页一轮画卡曾把 待办.md 读 11 遍） */
  private reading = new Map<string, Promise<string | null>>();
  /** 渲染批次内的读取复用：只在一轮画卡期间生效，批次结束立刻清空（不做永久内存缓存，也不绕过改动通知） */
  private batchDepth = 0;
  private batchVersion = 0;
  private batchCache = new Map<string, { value: string | null; mtime: number | null; size: number | null }>();

  beginReadBatch(): () => void {
    this.batchDepth++;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      if (--this.batchDepth <= 0) {
        this.batchDepth = 0;
        this.batchCache.clear();
      }
    };
  }

  invalidateReadBatch(path?: string): void {
    this.batchVersion++;
    if (path === undefined) {
      this.batchCache.clear();
      this.reading.clear();
      return;
    }
    const norm = normalizePath(path);
    this.batchCache.delete(norm);
    this.reading.delete(norm);
  }

  private fileMeta(path: string): { mtime: number | null; size: number | null } {
    const f = this.app.vault.getFileByPath(path);
    return { mtime: f?.stat?.mtime ?? null, size: f?.stat?.size ?? null };
  }

  read(path: string): Promise<string | null> {
    path = normalizePath(path);
    if (this.batchDepth > 0) {
      const hit = this.batchCache.get(path);
      if (hit) {
        const meta = this.fileMeta(path);
        if (meta.mtime === hit.mtime && meta.size === hit.size) return Promise.resolve(hit.value);
        this.batchCache.delete(path);
      }
    }
    const running = this.reading.get(path);
    if (running) return running;
    const ver = this.batchVersion;
    const p = this.readNow(path)
      .then((value) => {
        if (this.batchDepth > 0 && this.batchVersion === ver) {
          const meta = this.fileMeta(path);
          this.batchCache.set(path, { value, mtime: meta.mtime, size: meta.size });
        }
        return value;
      })
      .finally(() => {
        if (this.reading.get(path) === p) this.reading.delete(path);
      });
    this.reading.set(path, p);
    return p;
  }

  private async readNow(path: string) {
    const f = this.app.vault.getFileByPath(path);
    // 库里的文件用 Obsidian 的内存缓存（文件改了它会自己失效）；写入走 vault.process，不受影响
    if (f) return this.app.vault.cachedRead(f);
    return (await this.adapter.exists(path)) ? this.adapter.read(path) : null;
  }

  readCached(path: string) {
    return this.read(path);
  }

  async list(dir: string) {
    try {
      const r = await this.adapter.list(normalizePath(dir));
      return r.files.map((p) => p.split("/").pop()!).sort();
    } catch {
      return [];
    }
  }

  async state(path: string): Promise<FileState> {
    path = normalizePath(path);
    // Obsidian 索引里有就是在本地（iCloud 没下载的文件名是 .xxx.icloud，不会以原名出现在索引里），不用再问磁盘
    if (this.app.vault.getFileByPath(path) || (await this.adapter.exists(path))) return "local";
    const i = path.lastIndexOf("/");
    const ph = path.slice(0, i + 1) + icloudPlaceholder(path.slice(i + 1));
    return (await this.adapter.exists(ph)) ? "remote" : "missing";
  }

  async requestDownload() {
    // iCloud 由系统下载；这里只等它出现。
  }

  private async ensureFolder(path: string) {
    const dir = path.slice(0, path.lastIndexOf("/"));
    if (!dir || (await this.adapter.exists(dir))) return;
    // 插件自己建的文件夹（如第一次写进「询问/」）：它的新建事件不重画页面，不然刚打开的弹窗会被关掉
    this.quietly(dir);
    await this.app.vault.createFolder(dir).catch(() => {});
  }

  /** 库还是旧布局（ADR-0002）或库结构代号和插件不一致（ADR-0006）时打开：什么都不写 */
  readOnly = false;
  private guard() {
    if (this.readOnly) throw new Error("主页现在只读（库还没迁移，或库结构和插件版本不一致），插件不写任何文件");
  }

  async update(path: string, fn: (cur: string | null) => string | null) {
    this.guard();
    path = normalizePath(path);
    if (path.startsWith(".")) {
      const cur = (await this.adapter.exists(path)) ? await this.adapter.read(path) : null;
      const next = fn(cur);
      if (next === null || next === cur) return false;
      await this.ensureFolderAdapter(path);
      await this.adapter.write(path, next);
      this.invalidateReadBatch(path);
      return true;
    }
    for (let i = 0; i < 5; i++) {
      const f = this.app.vault.getFileByPath(path);
      if (f instanceof TFile) {
        const prev = this.recent.get(path);
        let wrote = false;
        let written: string | undefined;
        try {
          const out = await this.app.vault.process(f, (cur) => {
            const next = fn(cur);
            wrote = next !== null && next !== cur;
            // vault.process 返回前就会发出 modify 事件：先在回调里记下新内容，isOwnWrite 不用等 50ms
            if (wrote) {
              written = next!;
              this.recent.set(path, written);
              this.touch(path);
            }
            return wrote ? next! : cur;
          });
          if (wrote) {
            this.recent.set(path, out);
            this.invalidateReadBatch(path);
          }
          return wrote;
        } catch (err) {
          if (wrote && this.recent.get(path) === written) {
            if (prev === undefined) this.recent.delete(path);
            else this.recent.set(path, prev);
          }
          throw err;
        }
      }
      if (await this.adapter.exists(path)) {
        // 文件在磁盘上但 Obsidian 还没收录（刚从 iCloud 同步来）：等它收录再用 vault.process
        await this.sleep(300);
        continue;
      }
      const next = fn(null);
      if (next === null) return false;
      await this.ensureFolder(path);
      const prev = this.recent.get(path);
      this.recent.set(path, next);
      this.touch(path);
      try {
        await this.app.vault.create(path, next);
        this.invalidateReadBatch(path);
        return true;
      } catch {
        if (this.recent.get(path) === next) {
          if (prev === undefined) this.recent.delete(path);
          else this.recent.set(path, prev);
        }
        continue; // 同一时刻别处建了这个文件：重读再合并
      }
    }
    throw new Error(`${path} 一直在被改动，没有写入`);
  }

  async writeBinary(path: string, data: ArrayBuffer, mtime?: number) {
    this.guard();
    path = normalizePath(path);
    await this.ensureFolderAdapter(path);
    this.touch(path);
    const f = await this.app.vault.createBinary(path, data, mtime === undefined ? undefined : { mtime });
    await this.sleep(150); // 别的插件（比如 attachment-management）可能在新建时改名；等它改完再读路径
    this.invalidateReadBatch(path);
    this.invalidateReadBatch(f.path);
    return f.path;
  }

  async move(from: string, to: string) {
    this.guard();
    from = normalizePath(from);
    let dest = normalizePath(to);
    for (let n = 2; await this.adapter.exists(dest); n++) dest = normalizePath(to).replace(/\.md$/, `-${n}.md`);
    await this.ensureFolderAdapter(dest);
    this.touch(from, dest);
    const f = this.app.vault.getFileByPath(from);
    if (f && !dest.startsWith(".")) await this.app.vault.rename(f, dest);
    else await this.adapter.rename(from, dest); // .trash 是隐藏文件夹，Obsidian 不收录
    this.invalidateReadBatch(from);
    this.invalidateReadBatch(dest);
    return dest;
  }

  async moveFolder(from: string, to: string) {
    this.guard();
    from = normalizePath(from);
    to = normalizePath(to);
    if (await this.adapter.exists(to)) throw new Error(`${to} 已经存在`);
    const folder = this.app.vault.getFolderByPath(from);
    if (!folder) throw new Error(`找不到文件夹 ${from}`);
    await this.ensureFolderAdapter(to);
    if (typeof this.app.fileManager?.renameFile === "function") await this.app.fileManager.renameFile(folder, to);
    else await this.app.vault.rename(folder, to);
    this.invalidateReadBatch();
    return to;
  }

  async trash(path: string) {
    this.guard();
    const norm = normalizePath(path);
    const file = this.app.vault.getFileByPath(norm);
    if (!file) throw new Error(`找不到文件 ${path}`);
    this.touch(norm);
    await this.app.vault.trash(file, false);
    this.invalidateReadBatch(norm);
  }

  private async ensureFolderAdapter(path: string) {
    const dir = path.slice(0, path.lastIndexOf("/"));
    if (!dir || (await this.adapter.exists(dir))) return;
    if (dir.startsWith(".")) await this.adapter.mkdir(dir);
    else {
      this.quietly(dir); // 同 ensureFolder：插件自己建的文件夹不重画页面
      await this.app.vault.createFolder(dir).catch(() => {});
    }
  }

  allPaths() {
    return this.app.vault.getFiles().map((f) => f.path);
  }

  mtime(path: string): number | null {
    return this.app.vault.getFileByPath(normalizePath(path))?.stat?.mtime ?? null;
  }

  sleep(ms: number) {
    return new Promise<void>((r) => window.setTimeout(r, ms));
  }
}
