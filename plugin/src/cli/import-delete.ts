// 导入题里选了「删除」的原件移进库的 .trash/导入删除 <批次名>/，结果记进 清单.md「删除的原件」。
// 只看清单去处一栏写了「删除」的；同一份还有块没定、选了跳过、要留在资料，或笔记里用到了，就先留着并写明原因。
import * as fs from "node:fs";
import * as path from "node:path";
import { join } from "node:path";
import { isSkipped, manifestRows, referencedFiles, type ManifestRow } from "../attachment/importCleanup";
import { extOf, NOT_ORIGINAL, ocrPath } from "../attachment/naming";
import { batchRoot, diskPath, pruneEmptyDirs } from "../import/batch";
import { TRASH, under } from "../paths";
import { resolveBatchDir } from "./import-cleanup";
import { commandArgs } from "./io";
import { fileStat, mdFiles, pathOrder, readSkillText, relPath, walkFiles } from "./skillFiles";
import { applyMoves, type Move } from "./skillMoves";
import { trashTarget } from "./trash";

const HEADING = "## 删除的原件";
const KEPT = "- 先留着：";
const isDelete = (dest: string) => /^删[除掉]/u.test(dest);
const code = (files: string[]) => files.map((f) => `\`${f}\``).join("、");

/** 这份原件还不能移走的原因；能移是空 */
function blocked(rows: ManifestRow[]): string[] {
  const blocks = (why: string, test: (dest: string) => boolean) => {
    const hit = rows.filter((r) => test(r.dest)).map((r) => r.n);
    return hit.length ? [`第 ${hit.join("、")} 块${why}`] : [];
  };
  return [
    ...blocks("还没定去处", (d) => !d),
    ...blocks("选了跳过", isSkipped),
    ...blocks("要留在资料", (d) => /留在|保留/u.test(d)),
  ];
}

/** 记进「删除的原件」：移走的一直留着，「先留着」每次按现状重写 */
function record(text: string, today: string, moved: string[], kept: { file: string; why: string }[]): string {
  const at = text.search(new RegExp(`^${HEADING}[ \\t]*$`, "mu"));
  const from = at < 0 ? text.length : at;
  const rest = at < 0 ? "" : text.slice(at + HEADING.length);
  const next = rest.search(/^#{1,2} /mu);
  const old = (next < 0 ? rest : rest.slice(0, next)).split(/\r?\n/).filter((l) => l.trim() && !l.startsWith(KEPT));
  const lines = [...old, ...(moved.length ? [`- ${today} 移到了废纸篓：${code(moved)}`] : []), ...kept.map(({ file, why }) => `${KEPT}\`${file}\`（${why}）`)];
  const head = text.slice(0, from).replace(/\s*$/u, "\n"), tail = next < 0 ? "" : "\n" + rest.slice(next);
  return lines.length ? `${head}\n${HEADING}\n\n${lines.join("\n")}\n${tail}` : head + tail;
}

export function runImportDelete(args: string[]): string {
  const { vault: root, today, positionals: [batchArg, ...loose], values } = commandArgs(args, "1+", { "dry-run": { type: "boolean" } },
    "import-delete <批次> [没拆出块的原件…] [--dry-run] [--vault <库>]");
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(today)) throw new Error("日期不正确");
  const vault = fs.realpathSync(root);
  const { dir, rel, name } = resolveBatchDir(root, vault, batchArg);
  const manifest = join(dir, "清单.md");
  if (!fileStat(manifest, false)?.isFile()) throw new Error(`批次里没有 清单.md：${rel}`);
  const bytes = fs.readFileSync(manifest);
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const rows = manifestRows(text);
  const files = [...walkFiles(dir)].sort(pathOrder).map((f) => relPath(dir, f)).filter((f) => f !== "清单.md" && f !== "重复.md");
  const isOriginal = (f: string) => !NOT_ORIGINAL.includes(extOf(f));

  /** 要移走的一组：原件和跟着走的识别文字 */
  const groups: { files: string[]; why: string[] }[] = [];
  for (const source of new Set(rows.filter((r) => isDelete(r.dest)).map((r) => r.source))) {
    const own = rows.filter((r) => r.source === source);
    const originals = files.filter((f) => isOriginal(f) && ocrPath(f) === source);
    const found = originals.length ? originals : files.filter((f) => f === source);
    if (!found.length) continue; // 已经移走了
    const why = originals.length > 1 ? ["有几份同名的原件，分不清是哪一份"] : blocked(own);
    // 只删了其中几块的，识别文字留着：别的块查出处靠它
    const pair = originals.length === 1 && own.every((r) => isDelete(r.dest)) && files.includes(source) ? [source] : [];
    groups.push({ files: [...found, ...pair], why });
  }
  for (const arg of new Set(loose.map((f) => (f.startsWith(rel + "/") ? f.slice(rel.length + 1) : f)))) {
    if (!files.includes(arg) || !isOriginal(arg)) throw new Error(`这一批里没有这个原件：${arg}`);
    if (rows.some((r) => r.source === ocrPath(arg))) throw new Error(`这份拆出了块，去处写进清单，不用单列：${arg}`);
    const only = files.filter((f) => isOriginal(f) && ocrPath(f) === ocrPath(arg)).length === 1;
    groups.push({ files: [arg, ...(only && files.includes(ocrPath(arg)) ? [ocrPath(arg)] : [])], why: [] });
  }

  // 各批的清单、重复.md 只是记录，不算用到；一起移走的笔记里用到的也不算，留下来的照算
  const notes = mdFiles(vault).map((p) => ({ full: p, path: relPath(vault, p) }))
    .filter((n) => !(under(n.path, batchRoot) && /\/(?:清单|重复)\.md$/u.test(n.path)))
    .filter((n) => !groups.some((g) => !g.why.length && g.files.some((f) => `${rel}/${f}` === n.path)))
    .map((n) => ({ path: n.path, text: readSkillText(n.full, true) }));
  const used = referencedFiles(`${rel}/清单.md`, groups.flatMap((g) => g.files.map((f) => `${rel}/${f}`)), notes);
  for (const g of groups) if (g.files.some((f) => used.has(`${rel}/${f}`))) g.why.push("笔记里用到了");

  const moved = groups.filter((g) => !g.why.length).flatMap((g) => g.files);
  const kept = groups.filter((g) => g.why.length).map((g) => ({ file: g.files[0], why: g.why.join("；") }));
  const trashRel = `${TRASH}/导入删除 ${name}`;
  const out = [
    ...(moved.length ? [`${values["dry-run"] ? "会移到" : "已移到"} ${trashRel}/：${moved.join("、")}`] : []),
    ...kept.map(({ file, why }) => `先留着：${file}（${why}）`),
  ];
  const next = record(text, today, moved, kept);
  if (!out.length) out.push(`${rel} 没有要删除的原件`);
  if (values["dry-run"] || (!groups.length && !text.includes(KEPT))) return out.join("\n");

  const disk = { fs, path, base: vault }, trashRoot = diskPath(disk, trashRel), taken = new Set<string>();
  const moves = moved.map((f): Move => [diskPath(disk, `${rel}/${f}`), trashTarget(trashRoot, f, taken)]);
  applyMoves(moves, next === text ? [] : [{ path: manifest, original: bytes, text: next }]);
  if (moves.length) pruneEmptyDirs(disk, rel);
  return [...out, `已记进 ${rel}/清单.md`].join("\n");
}
