// 内存文件系统（测试和指南示例库用）：能模拟 iCloud 占位符 / dataless 文件、运行中途被别的设备改动。
import { icloudPlaceholder, type Store, type FileState } from "./store";

export class MemStore implements Store {
  files = new Map<string, string>();
  binaries = new Map<string, ArrayBuffer>();
  mtimes = new Map<string, number>();
  private rev = 0;
  private revs = new Map<string, number>();
  placeholders = new Set<string>(); // 旧版 iCloud：.<名字>.icloud
  dataless = new Set<string>(); // 新版 iCloud：文件名在、内容不在本地
  writes = 0;
  downloads: string[] = [];
  /** 下载请求的效果；默认什么也不发生（拿不到） */
  onDownload: (path: string) => void = () => {};
  /** 每次真正写入前调用一次，可以在这里模拟“手机刚同步过来” */
  beforeWrite: ((path: string) => void) | null = null;

  constructor(init: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(init)) {
      this.files.set(k, v);
      this.revs.set(k, ++this.rev);
    }
  }

  private bumpMtime(path: string) {
    if (this.mtimes.has(path)) this.mtimes.set(path, this.mtimes.get(path)! + 1);
    else this.revs.set(path, ++this.rev);
  }

  async read(path: string) {
    return this.files.has(path) ? this.files.get(path)! : null;
  }

  readCached(path: string) {
    return this.read(path);
  }

  async list(dir: string) {
    const pre = dir.endsWith("/") ? dir : dir + "/";
    const names: string[] = [];
    const direct = (p: string) => p.startsWith(pre) && !p.slice(pre.length).includes("/");
    for (const p of this.files.keys()) if (direct(p)) names.push(p.slice(pre.length));
    for (const p of this.placeholders) if (direct(p)) names.push(icloudPlaceholder(p.slice(pre.length)));
    return names.sort();
  }

  async state(path: string): Promise<FileState> {
    if (this.binaries.has(path)) return "local";
    if (this.files.has(path)) return this.dataless.has(path) ? "remote" : "local";
    return this.placeholders.has(path) ? "remote" : "missing";
  }

  async requestDownload(path: string) {
    this.downloads.push(path);
    this.onDownload(path);
  }

  async update(path: string, fn: (cur: string | null) => string | null) {
    for (let i = 0; i < 5; i++) {
      const cur = await this.read(path);
      const next = fn(cur);
      if (next === null || next === cur) return false;
      if (this.beforeWrite) {
        const hook = this.beforeWrite;
        this.beforeWrite = null;
        hook(path);
      }
      if ((this.files.get(path) ?? null) !== cur) continue; // 被别人改了：用新内容重算
      this.files.set(path, next);
      this.bumpMtime(path);
      this.writes++;
      return true;
    }
    throw new Error(`${path} 一直在被改动，没有写入`);
  }

  async writeBinary(path: string, data: ArrayBuffer, mtime?: number) {
    if (this.files.has(path) || this.binaries.has(path)) throw new Error(`${path} 已经存在`);
    this.binaries.set(path, data);
    if (mtime !== undefined) this.mtimes.set(path, mtime);
    return path;
  }

  async moveFolder(from: string, to: string) {
    const keys = [...this.files.keys(), ...this.binaries.keys()].filter((p) => p.startsWith(from + "/"));
    if (!keys.length) throw new Error(`找不到文件夹 ${from}`);
    if ([...this.files.keys(), ...this.binaries.keys()].some((p) => p.startsWith(to + "/"))) throw new Error(`${to} 已经存在`);
    for (const p of keys) {
      const q = to + p.slice(from.length);
      if (this.files.has(p)) { this.files.set(q, this.files.get(p)!); this.files.delete(p); }
      else { this.binaries.set(q, this.binaries.get(p)!); this.binaries.delete(p); }
      if (this.mtimes.has(p)) { this.mtimes.set(q, this.mtimes.get(p)!); this.mtimes.delete(p); }
      this.revs.delete(p);
      this.revs.set(q, ++this.rev);
    }
    return to;
  }

  async move(from: string, to: string) {
    let dest = to;
    const taken = (p: string) => this.files.has(p) || this.binaries.has(p);
    for (let n = 2; taken(dest); n++) dest = to.replace(/(\.[^./]+)?$/, `-${n}$1`);
    if (this.binaries.has(from)) {
      this.binaries.set(dest, this.binaries.get(from)!);
      this.binaries.delete(from);
    } else {
      this.files.set(dest, this.files.get(from)!);
      this.files.delete(from);
    }
    if (this.mtimes.has(from)) { this.mtimes.set(dest, this.mtimes.get(from)!); this.mtimes.delete(from); }
    this.revs.delete(from);
    this.revs.set(dest, ++this.rev);
    return dest;
  }

  async trash(path: string) {
    if (!this.files.has(path) && !this.binaries.has(path)) throw new Error(`找不到文件 ${path}`);
    await this.move(path, `.trash/${path.split("/").pop()}`);
  }

  async sleep(_ms: number) {}

  allPaths() {
    return [...this.files.keys(), ...this.binaries.keys()].filter((p) => !p.startsWith(".lifesystem/")).sort();
  }

  mtime(path: string): number | null {
    if (!this.files.has(path) && !this.binaries.has(path)) return null;
    return this.mtimes.get(path) ?? this.revs.get(path) ?? null;
  }
}
