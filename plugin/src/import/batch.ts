import { P, TRASH } from "../paths";
import { moveGroup, type Move } from "./moveGroup";

export const batchRoot = P.materials + "/导入";
export const inboxPrefix = P.importDir + "/";
/** 系统自动生成的文件（导入文件夹的索引、Windows 缩略图、Office 打开时的锁文件、Mac 文件夹图标） */
const SYSTEM_FILE = /^(索引\.md|Thumbs\.db|ehthumbs\.db|desktop\.ini|Icon\r|~\$.*)$/iu;
/** 不导入的只有隐藏文件和系统文件，别的都跟着这一批走 */
export const ignoredMaterial = (rel: string) => rel.split("/").some(p => p.startsWith(".")) ? "隐藏文件" : SYSTEM_FILE.test(rel.split("/").pop() ?? "") ? "系统文件" : null;
export type Disk = { fs: typeof import("fs"); path: typeof import("path"); base: string };

export function batchName(today: string, source: string) {
  source = source.trim();
  if (!source || /[\\/:\x00-\x1f]/u.test(source) || source.startsWith(".")) throw new Error(`来源只写一个词，不带斜杠：${source}`);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(today)) throw new Error("日期不正确");
  return batchRoot + "/" + today + " " + source;
}

/** 逐层检查库内实际路径，也拒绝指向别批或别的原件的链接。 */
export function diskPath({ fs, path, base }: Disk, rel: string) {
  let at = fs.realpathSync(base);
  for (const part of rel.split("/")) {
    if (!part || part === "." || part === ".." || /[\\:\0]/u.test(part)) throw new Error("无效的库内路径：" + rel);
    at = path.join(at, part);
    if (fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("路径包含符号链接：" + rel);
  }
  return at;
}

export function moveBatch(disk: Disk, target: string, selected: string[], mode: "exact" | "next" | "dry-run" = "exact") {
  const { fs, path } = disk;
  const sources = selected.map(p => {
    const rel = p.slice(inboxPrefix.length);
    if (!p.startsWith(inboxPrefix) || ignoredMaterial(rel)) throw new Error("不是导入材料：" + p);
    const top = rel.split("/")[0].toLowerCase();
    if (top === "清单.md") throw new Error("原件与导入清单重名，请改名后再试");
    if (top === "重复.md") throw new Error("原件与导入查重说明 重复.md 重名，请改名后再试");
    const from = diskPath(disk, p);
    if (!fs.statSync(from).isFile()) throw new Error("原件或目标已变化：" + p);
    return { from, rel };
  });
  if (!sources.length) throw new Error("没有要导入的文件");

  let batch = target, dest = diskPath(disk, batch);
  if (mode === "dry-run") {
    if (fs.existsSync(dest)) throw new Error("已有这一批：" + batch);
    return batch;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  for (let n = 2; ; n++) {
    try { fs.mkdirSync(dest); break; }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (mode !== "next") throw new Error("已有这一批：" + batch);
      batch = target + " " + n;
      dest = diskPath(disk, batch);
    }
  }
  const moves: Move[] = [];
  const clean = (paths: string[], root: string) => {
    const dirs = new Set<string>();
    for (const file of paths) for (let dir = path.dirname(file); dir.startsWith(root + path.sep); dir = path.dirname(dir)) dirs.add(dir);
    for (const dir of [...dirs].sort((a,b) => b.length - a.length)) {
      try { fs.rmdirSync(dir); } catch { /* 只清空目录；同步可能已放入下一批。 */ }
    }
  };
  try {
    for (const { from, rel } of sources) {
      const to = diskPath(disk, batch + "/" + rel);
      if (fs.existsSync(to)) throw new Error("原件或目标已变化：" + inboxPrefix + rel);
      moves.push([from, to]);
    }
    moveGroup(fs, path, moves);
  }
  catch (e) {
    clean(moves.map(m => m[1]), dest);
    try { fs.rmdirSync(dest); } catch { /* 回滚不完整时保留现场 */ }
    throw e;
  }
  const inbox = diskPath(disk, P.importDir);
  clean(moves.map(m => m[0]), inbox);
  trashLeftovers(disk, inbox, sources.map(s => s.rel), batch);
  return batch;
}

/** 移走原件后，子文件夹里只剩隐藏文件和系统文件（旧库的 .obsidian、.trash 这类）就整个移进库的 .trash，免得收件箱留空壳；
 *  里面还有材料（比如同步晚到的新文件）就不动，留给下一批 */
function trashLeftovers(disk: Disk, inbox: string, rels: string[], batch: string) {
  const { fs, path } = disk;
  const onlyIgnored = (dir: string, rel: string): boolean => fs.readdirSync(dir, { withFileTypes: true }).every(e =>
    e.isDirectory() ? onlyIgnored(path.join(dir, e.name), rel + "/" + e.name) : !!ignoredMaterial(rel + "/" + e.name));
  for (const top of new Set(rels.filter(r => r.includes("/")).map(r => r.split("/")[0]))) {
    const dir = path.join(inbox, top);
    try {
      if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || !onlyIgnored(dir, top)) continue;
      const to = diskPath(disk, `${TRASH}/导入残留 ${batch.split("/").pop()}`);
      fs.mkdirSync(to, { recursive: true });
      fs.renameSync(dir, path.join(to, top));
    } catch { /* 清不掉就留在原处，不影响这一批 */ }
  }
}

/** 文件夹里自动生成的元数据文件（不是用户材料），清理空文件夹时可以一起删 */
const FOLDER_JUNK = /^(\.DS_Store|Thumbs\.db|ehthumbs\.db|desktop\.ini|Icon\r)$/iu;

/** 原件清理后，把批次里空掉的子文件夹删掉（只剩 .DS_Store 这类的也算空）；批次根目录留着，符号链接不进也不删。
 *  CLI import-cleanup 和插件弹窗共用 */
export function pruneEmptyDirs(disk: Disk, batchRel: string): void {
  const { fs, path } = disk;
  const prune = (dir: string, root: boolean): boolean => {
    let entries: import("fs").Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    let keep = false;
    for (const e of entries) {
      if (e.isDirectory()) keep = !prune(path.join(dir, e.name), false) || keep;
      else if (e.isSymbolicLink() || !FOLDER_JUNK.test(e.name)) keep = true;
    }
    if (root || keep) return false;
    try {
      for (const e of entries) if (!e.isDirectory()) fs.unlinkSync(path.join(dir, e.name));
      fs.rmdirSync(dir);
      return true;
    } catch { return false; }
  };
  prune(diskPath(disk, batchRel), true);
}
