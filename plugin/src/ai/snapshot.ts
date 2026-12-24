// 改了哪些文件：运行前后各拍一张「路径 → 修改时间」的快照，比一比。
export type Snapshot = Map<string, number>;

export function diffSnapshots(a: Snapshot, b: Snapshot) {
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [p, t] of b) {
    if (!a.has(p)) added.push(p);
    else if (a.get(p) !== t) changed.push(p);
  }
  for (const p of a.keys()) if (!b.has(p)) removed.push(p);
  return { added: added.sort(), changed: changed.sort(), removed: removed.sort() };
}

type Fs = typeof import("fs");
const SKIP = new Set([".obsidian", ".trash", ".git", "node_modules"]);

/** 用 node 的 fs 拍快照（只在电脑上用；fs 由调用方传进来，手机上的打包里不会去加载 fs） */
export function nodeSnapshot(root: string, fs: Fs): Snapshot {
  const out: Snapshot = new Map();
  const walk = (dir: string, rel: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const abs = `${dir}/${e.name}`;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(abs, r);
      else if (e.isFile()) out.set(r, fs.statSync(abs).mtimeMs);
    }
  };
  walk(root, "");
  return out;
}
