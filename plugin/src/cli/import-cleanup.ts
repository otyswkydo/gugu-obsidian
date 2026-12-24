// 外部 AI 对话导入收尾：把清单里每块都有去处、笔记没用到、也不是用户选了跳过的原件移到库的 .trash/导入残留 <批次名>/，
// 同名 .txt 和 清单.md 留着，并清理批次里空掉的子文件夹。规则与插件弹窗（importCleanupUi.ts）共用。
import * as fs from "node:fs";
import * as path from "node:path";
import { join } from "node:path";
import {
  cleanupCandidates, cleanupNote, cleanupRecorded, formatCleanupSize,
  manifestRows, referencedFiles, skipReason,
} from "../attachment/importCleanup";
import { batchRoot, diskPath, pruneEmptyDirs } from "../import/batch";
import { TRASH } from "../paths";
import { commandArgs } from "./io";
import { fileStat, mdFiles, pathOrder, readSkillText, relPath, walkFiles } from "./skillFiles";
import { trashTarget } from "./trash";
import { applyMoves, resolvedVaultPath, vaultPath, type Move } from "./skillMoves";

export function resolveBatchDir(root: string, vault: string, arg: string): { dir: string; rel: string; name: string } {
  const raw = arg.trim().replace(/[\\/]+$/u, "");
  if (!raw) throw new Error("请给出导入批次路径或名称");
  const candidate = /[\\/]/u.test(raw) ? vaultPath(root, vault, raw) : join(vault, batchRoot, raw);
  const real = resolvedVaultPath(vault, candidate);
  if (!real) throw new Error(`批次须在 ${batchRoot}/ 下：${arg}`);
  const rel = relPath(vault, real);
  if (!rel.startsWith(batchRoot + "/") || rel.slice(batchRoot.length + 1).includes("/")) {
    throw new Error(`批次须在 ${batchRoot}/ 下：${arg}`);
  }
  if (!fileStat(real, false)?.isDirectory()) throw new Error(`找不到导入批次：${arg}`);
  return { dir: real, rel, name: rel.slice(batchRoot.length + 1) };
}

export function runImportCleanup(args: string[]): string {
  const { vault: root, today, positionals: [batchArg], values } = commandArgs(args, 1, {
    "dry-run": { type: "boolean" },
    keep: { type: "boolean" },
  }, "import-cleanup <批次> [--dry-run | --keep] [--vault <库>]");
  if (values["dry-run"] && values.keep) throw new Error("--dry-run 和 --keep 不能同时使用");

  const vault = fs.realpathSync(root);
  const { dir, rel, name } = resolveBatchDir(root, vault, batchArg);
  const manifest = join(dir, "清单.md");
  if (!fileStat(manifest, false)?.isFile()) throw new Error(`批次里没有 清单.md：${rel}`);
  const relManifest = `${rel}/清单.md`;
  const manifestBytes = fs.readFileSync(manifest);
  const manifestText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(manifestBytes);
  if (cleanupRecorded(manifestText)) return `这批原件已处理过（${relManifest} 已有「原件清理」记录），没有改动`;

  const batchFiles = [...walkFiles(dir)].sort(pathOrder);
  const notes: Array<{ path: string; text: string }> = [];
  for (const notePath of mdFiles(vault)) {
    const noteRel = relPath(vault, notePath);
    if (noteRel === relManifest) continue;
    try { notes.push({ path: noteRel, text: readSkillText(notePath, true) }); } catch { /* 跳过读不出的笔记 */ }
  }
  const used = referencedFiles(relManifest, batchFiles.map((f) => relPath(vault, f)), notes);
  const candidates = cleanupCandidates(manifestText, batchFiles.map((f) => relPath(dir, f)), (f) => used.has(`${rel}/${f}`));
  if (!candidates.length) {
    const rows = manifestRows(manifestText);
    if (rows.some((r) => !r.dest)) return `${rel} 清单还有未定去处的块，暂不清理原件`;
    return `${rel} 没有可清理的原件`;
  }

  const items = candidates.map((file) => ({ file, size: fileStat(join(dir, file), false)?.size ?? 0 }));
  const total = items.reduce((sum, item) => sum + item.size, 0);
  if (values["dry-run"]) {
    return [
      `可清理 ${items.length} 个原件，共 ${formatCleanupSize(total)}（同名 .txt 和清单留着）：`,
      ...items.map(({ file, size }) => { const why = skipReason(manifestText, file); return `  - ${file}（${formatCleanupSize(size)}${why ? `；AI 跳过的：${why}` : ""}）`; }),
    ].join("\n");
  }

  if (!/^\d{4}-\d{2}-\d{2}$/u.test(today)) throw new Error("日期不正确");
  const withNote = (trashed: string[] | null) => manifestText.replace(/\s*$/u, "\n") + cleanupNote(today, trashed);
  if (values.keep) {
    applyMoves([], [{ path: manifest, original: manifestBytes, text: withNote(null) }]);
    return `已记进 ${relManifest}：原件先留着`;
  }

  const disk = { fs, path, base: vault };
  const trashRel = `${TRASH}/导入残留 ${name}`;
  const trashRoot = diskPath(disk, trashRel);
  const taken = new Set<string>();
  const moves: Move[] = candidates.map((file) => {
    const src = diskPath(disk, `${rel}/${file}`);
    const dst = trashTarget(trashRoot, file, taken);
    return [src, dst];
  });
  applyMoves(moves, [{ path: manifest, original: manifestBytes, text: withNote(candidates) }]);
  pruneEmptyDirs(disk, rel);
  return `已移到 ${trashRel}/：${items.length} 个原件，共 ${formatCleanupSize(total)}（同名 .txt 和清单留着）\n已记进 ${relManifest}`;
}
