// 导入查重：原件进批次之前，和库里已有的文件、同一批里的别的文件、以前导入过的原件比内容（先比大小，大小一样才算 SHA-256）。
//   完全相同的不进批次，连同它的识别文字移进库的 .trash；批次里写 重复.md 告诉 AI 该指向哪一份。
//   以前导入的原件可能已经被「原件清理」删掉，所以每批把留下的原件指纹记进 .lifesystem/imported.json。
//   第一次用这个功能前导入的批次没有指纹，同名的只列成「可能导入过」，由 AI 对照以前的清单核对。
//   主页导入（service.ts）和命令行 import-batch 共用；文件系统和哈希由调用方传进来。
import { TRASH } from "../paths";
import { ocrPath, wantsText } from "../attachment/naming";
import { batchRoot, diskPath, inboxPrefix, type Disk } from "./batch";
import { manifestRows } from "../attachment/importCleanup";

export const LEDGER = ".lifesystem/imported.json";
export const DUP_NOTE = "重复.md";
export type Sha256 = (abs: string) => Promise<string>;

/** 流式算 SHA-256，大文件不整个读进内存、不卡界面 */
export const streamSha256 = (fs: typeof import("fs"), crypto: typeof import("crypto")): Sha256 => (abs) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(abs).on("error", reject).on("data", (chunk) => hash.update(chunk)).on("end", () => resolve(hash.digest("hex")));
  });
/** 导入过的一份原件：大小、内容哈希、当时进了哪一批的哪个位置 */
export interface Print { size: number; sha256: string; from: string }
export interface Dup {
  /** 收件箱里的路径（库内相对） */
  path: string;
  /** 和它相同的：库里已有的文件路径，或以前导入过的「批次/原件」 */
  same: string;
  kind: "已有" | "本批" | "导入过";
}
export interface Maybe { path: string; batch: string }

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** 原件的识别文字跟着原件走，不单独比 */
function pairedTexts(paths: string[]): Map<string, string> {
  const owners = new Map<string, string[]>();
  for (const p of paths) if (wantsText(p)) owners.set(ocrPath(p), [...(owners.get(ocrPath(p)) ?? []), p]);
  const have = new Set(paths), paired = new Map<string, string>();
  for (const [txt, list] of owners) if (list.length === 1 && have.has(txt)) paired.set(txt, list[0]);
  return paired;
}

export function readLedger(disk: Disk): Print[] {
  try {
    const data = JSON.parse(disk.fs.readFileSync(diskPath(disk, LEDGER), "utf8")) as { files?: Print[] };
    return (data.files ?? []).filter(p => typeof p?.size === "number" && typeof p.sha256 === "string" && typeof p.from === "string");
  } catch { return []; }
}

/** 追加这一批留下的原件指纹；先写临时文件再改名，写一半不会坏掉旧记录 */
function addToLedger(disk: Disk, prints: Print[]) {
  if (!prints.length) return;
  const { fs, path } = disk;
  const at = path.join(fs.realpathSync(disk.base), ...LEDGER.split("/"));
  fs.mkdirSync(path.dirname(at), { recursive: true });
  diskPath(disk, LEDGER.split("/")[0]); // .lifesystem 本身不能是链接
  const files = [...readLedger(disk), ...prints];
  const tmp = at + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ files }, null, 1) + "\n");
  fs.renameSync(tmp, at);
}

/** 以前每一批清单里的出处文件名 → 那一批（没有指纹时用来提示「可能导入过」） */
function earlierNames(disk: Disk): Map<string, string> {
  const names = new Map<string, string>();
  let dirs: string[];
  try { dirs = disk.fs.readdirSync(diskPath(disk, batchRoot)); } catch { return names; }
  for (const dir of dirs.sort()) {
    if (dir.startsWith(".")) continue;
    let text: string;
    try { text = disk.fs.readFileSync(diskPath(disk, `${batchRoot}/${dir}/清单.md`), "utf8"); } catch { continue; }
    for (const row of manifestRows(text)) if (!names.has(base(row.source))) names.set(base(row.source), `${batchRoot}/${dir}`);
  }
  return names;
}

/**
 * selected：这一批要进批次的收件箱路径；existing：库里拿来比的文件（我的/ 下、不在导入收件箱里的）。
 * 返回留下的、重复的、可能导入过的，和留下的原件的指纹（from 由调用方在移完后补上批次路径）。
 */
export async function sortDuplicates(disk: Disk, sha: Sha256, selected: string[], existing: string[]): Promise<{
  keep: string[]; dups: Dup[]; maybe: Maybe[]; prints: { path: string; size: number; sha256: string }[];
}> {
  const { fs } = disk;
  const sizeOf = (rel: string) => {
    try { const s = fs.statSync(diskPath(disk, rel)); return s.isFile() ? s.size : null; } catch { return null; }
  };
  const hashes = new Map<string, string>();
  const hashOf = async (rel: string) => {
    let h = hashes.get(rel);
    if (h === undefined) { h = await sha(diskPath(disk, rel)); hashes.set(rel, h); }
    return h;
  };
  const paired = pairedTexts(selected);
  const ledger = readLedger(disk);
  const bySize = new Map<number, string[]>();
  for (const rel of existing) {
    const size = sizeOf(rel); // 还在 iCloud 上没下载的读不到大小，跳过
    if (size) bySize.set(size, [...(bySize.get(size) ?? []), rel]);
  }
  const ledgerSizes = new Set(ledger.map(p => p.size));
  const dups: Dup[] = [], keepFirst = new Map<string, string>(), prints: { path: string; size: number; sha256: string }[] = [];
  const dupSet = new Set<string>();
  for (const rel of selected) {
    if (paired.has(rel)) continue;
    const size = sizeOf(rel);
    if (!size) continue; // 空文件不比
    const h = await hashOf(rel);
    let same: Dup | null = null;
    if (keepFirst.has(`${size}:${h}`)) same = { path: rel, same: keepFirst.get(`${size}:${h}`)!, kind: "本批" };
    if (!same) for (const other of bySize.get(size) ?? []) {
      try { if (await hashOf(other) === h) { same = { path: rel, same: other, kind: "已有" }; break; } } catch { /* 读不了就不比 */ }
    }
    if (!same && ledgerSizes.has(size)) {
      const hit = ledger.find(p => p.size === size && p.sha256 === h);
      if (hit) same = { path: rel, same: hit.from, kind: "导入过" };
    }
    if (same) { dups.push(same); dupSet.add(rel); continue; }
    keepFirst.set(`${size}:${h}`, rel);
    prints.push({ path: rel, size, sha256: h });
  }
  const keep = selected.filter(rel => !dupSet.has(rel) && !(paired.has(rel) && dupSet.has(paired.get(rel)!)));
  const names = earlierNames(disk);
  const maybe = keep.filter(rel => !paired.has(rel) && names.has(base(rel))).map(rel => ({ path: rel, batch: names.get(base(rel))! }));
  return { keep, dups, maybe, prints };
}

/** 重复的原件连同识别文字移进 .trash/导入重复 <批次名>/，子文件夹照原样；返回放到了哪 */
function trashDuplicates(disk: Disk, dups: Dup[], selected: string[], batch: string): string {
  const { fs, path } = disk;
  const paired = pairedTexts(selected), byOwner = new Map([...paired].map(([txt, owner]) => [owner, txt]));
  const dir = `${TRASH}/导入重复 ${base(batch)}`;
  for (const d of dups) {
    for (const rel of [d.path, byOwner.get(d.path)].filter((p): p is string => !!p)) {
      const to = path.join(fs.realpathSync(disk.base), ...dir.split("/"), ...rel.slice(inboxPrefix.length).split("/"));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (fs.existsSync(to)) throw new Error("废纸篓里已有同名文件：" + rel);
      fs.renameSync(diskPath(disk, rel), to);
      // 收件箱里移空的子文件夹顺手删掉（不空就留着）
      for (let up = rel.slice(0, rel.lastIndexOf("/")); up.length > inboxPrefix.length - 1 && up.startsWith(inboxPrefix); up = up.slice(0, up.lastIndexOf("/"))) {
        try { fs.rmdirSync(diskPath(disk, up)); } catch { break; }
      }
    }
  }
  return dir;
}

const rel = (p: string) => p.startsWith(inboxPrefix) ? p.slice(inboxPrefix.length) : p;
const sameText = (d: Dup) =>
  d.kind === "已有" ? `[[${d.same}]]` : d.kind === "本批" ? `本批的 \`${rel(d.same)}\`` : `\`${d.same}\`（以前导入过，原件可能已清理）`;

export type Sorted = Awaited<ReturnType<typeof sortDuplicates>>;

/** 按 sortDuplicates 的结果同步落地：重复的移进废纸篓、移批次、写 重复.md、记指纹。全部重复时不建批次，返回 null。
 *  调用方在两步之间做最后一次校验，校验完马上调这里，中间不再 await */
export function applySorted(disk: Disk, sorted: Sorted, selected: string[], target: string, move: (keep: string[]) => string): string | null {
  const trashDir = sorted.dups.length ? trashDuplicates(disk, sorted.dups, selected, target) : "";
  const batch = sorted.keep.length ? move(sorted.keep) : null;
  if (batch && (sorted.dups.length || sorted.maybe.length)) {
    disk.fs.writeFileSync(diskPath(disk, `${batch}/${DUP_NOTE}`), dupNote(sorted.dups, sorted.maybe, trashDir), { flag: "wx" });
  }
  if (batch) addToLedger(disk, sorted.prints.map(p => ({ size: p.size, sha256: p.sha256, from: `${batch}/${rel(p.path)}` })));
  return batch;
}

/** 查重加落地，中间不需要别的校验时用（命令行、测试）；dryRun 只查不动 */
export async function moveWithoutDuplicates(disk: Disk, sha: Sha256, selected: string[], existing: string[], target: string,
  move: (keep: string[]) => string, dryRun = false) {
  const sorted = await sortDuplicates(disk, sha, selected, existing);
  const batch = dryRun ? (sorted.keep.length ? move(sorted.keep) : null) : applySorted(disk, sorted, selected, target, move);
  return { batch, ...sorted };
}

/** 批次里的 重复.md：AI 读它知道哪些原件没进来、该链到哪 */
function dupNote(dups: Dup[], maybe: Maybe[], trashDir: string): string {
  const out = ["---", "类型: 导入重复", "摘要: 这一批里和库里已有内容完全相同的原件，没有放进批次", "---", "# 重复的原件", ""];
  if (dups.length) {
    out.push(`内容完全相同，没有放进这一批，原件在 \`${trashDir}/\`。这一批的笔记引用它们时，改链到右边那一份。`, "", "| 原件 | 和它相同的 |", "|---|---|");
    for (const d of dups) out.push(`| \`${rel(d.path)}\` | ${sameText(d)} |`);
    out.push("");
  }
  if (maybe.length) {
    out.push("## 可能导入过", "", "文件名在以前的批次出现过，内容没法比（那时还没记指纹）。拆完块先看那一批清单里同名出处的去处，一样的写「跳过（AI 判断：以前导入过）」。", "", "| 原件 | 以前那一批 |", "|---|---|");
    for (const m of maybe) out.push(`| \`${rel(m.path)}\` | [[${m.batch}/清单]] |`);
    out.push("");
  }
  return out.join("\n");
}
