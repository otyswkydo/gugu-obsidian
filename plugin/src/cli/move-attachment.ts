import * as fs from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { extOf, NOT_ORIGINAL, ocrPath, pairedMove } from "../attachment/naming";
import { batchRoot } from "../import/batch";
import { P } from "../paths";
import { commandArgs } from "./io";
import { planLinkEdits } from "./moveLinks";
import { fileStat, mdFiles, relPath } from "./skillFiles";
import { applyMoves, insideVault, resolvedVaultPath, vaultPath, type Edit, type Move } from "./skillMoves";

function batchOf(rel: string) {
  if (!rel.startsWith(batchRoot + "/")) return null;
  const [batch, file] = rel.slice(batchRoot.length + 1).split("/");
  return file ? batchRoot + "/" + batch : null;
}

function addRecord(text: string, line: string) {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const heading = /^## 原件归位[ \t]*\r?$/mu.exec(text);
  if (!heading) return text + (text.endsWith("\n") ? nl : nl + nl) + "## 原件归位" + nl + nl + line + nl;
  const rest = text.slice(heading.index + heading[0].length);
  const next = /^#{1,2} /mu.exec(rest);
  const at = next ? heading.index + heading[0].length + next.index : text.length;
  const before = text.slice(0, at);
  return before + (before.endsWith("\n") ? "" : nl) + line + nl + (next ? nl : "") + text.slice(at);
}

export function runMoveAttachment(args: string[]): string {
  const { vault: root, positionals: [source, target], values, today } = commandArgs(args, 2, {
    "dry-run": { type: "boolean" },
  }, "move-attachment <原件> <目标> [--dry-run] [--vault <库>]");
  const vault = fs.realpathSync(root);
  const input = vaultPath(root, vault, source);
  if (!insideVault(vault, input) || !fileStat(input, false)?.isFile()) throw new Error(`找不到原件（须在库内）：${source}`);
  const from = fs.realpathSync(input), rel = relPath(vault, from);
  const ext = extname(from).toLowerCase();
  const siblings = fs.readdirSync(dirname(from), { withFileTypes: true }).filter(e => e.isFile() && e.name !== basename(from)).map(e => join(dirname(from), e.name));
  if ([".md", ".txt"].includes(ext) && !rel.startsWith(P.materials + "/")) throw new Error("这是 .txt 或笔记，不是附件原件；.txt 随原件一起移");
  if (ext === ".txt" && siblings.some(p => !NOT_ORIGINAL.includes(extOf(p)) && ocrPath(p) === ocrPath(from))) throw new Error(".txt 随原件一起移");

  const requested = vaultPath(root, vault, target);
  const folder = /[\\/]$/u.test(target) || fileStat(requested)?.isDirectory() || !extname(target);
  if (!folder && extname(target).toLowerCase() !== ext) throw new Error("目标扩展名须和原件相同");
  const candidate = folder ? join(requested, basename(from)) : requested;
  const to = resolvedVaultPath(vault, candidate);
  if (!to) throw new Error(`目标须在库内：${target}`);
  const dest = relPath(vault, to);
  const batch = batchOf(rel), targetBatch = batchOf(dest);
  for (const destination of [relPath(vault, candidate), dest]) {
    if (destination.startsWith(batchRoot + "/") && (!batch || batchOf(destination) !== batch)) throw new Error("目标不能移进另一导入批次");
  }
  if ((batch && rel === batch + "/清单.md") || (targetBatch && dest === targetBatch + "/清单.md")) throw new Error("清单.md 是批次的归位记录");

  const moves: Move[] = [[from, to]];
  const pair = pairedMove(rel, dest, siblings.map(p => relPath(vault, p)));
  if (pair && fileStat(join(vault, pair[0]), false)?.isFile()) moves.push([join(vault, pair[0]), join(vault, pair[1])]);
  for (const [, dst] of moves) {
    if (fileStat(dst, false)) throw new Error(`目标已有同名文件，没有移动：${relPath(vault, dst)}`);
  }
  const isManifest = (p: string) => {
    const name = relPath(vault, p);
    const parent = batchOf(name);
    return parent !== null && name === parent + "/清单.md";
  };
  const notes = mdFiles(vault).filter(p => p !== from && (!relPath(vault, p).startsWith(batchRoot + "/") || isManifest(p)));
  const links = planLinkEdits(vault, moves, notes, "unique", isManifest);
  const edits: Edit<Buffer | null>[] = [...links];
  const out = moves.map(([src, dst]) => `${relPath(vault, src)} -> ${relPath(vault, dst)}`);
  if (values["dry-run"]) out.push(`改链接：${links.reduce((n, edit) => n + edit.count, 0)} 处，涉及 ${links.length} 篇`);
  const emptyDirs: string[] = [];
  if (batch && batch !== targetBatch) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(today)) throw new Error("日期不正确");
    const manifest = join(vault, batch, "清单.md");
    const stat = fileStat(manifest, false);
    if (stat && !stat.isFile()) throw new Error("清单.md 须为普通文件");
    const linked = links.find(edit => edit.path === manifest);
    const bytes = linked?.original ?? (stat ? fs.readFileSync(manifest) : null);
    const text = linked?.text ?? (bytes ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) : "---\n类型: 导入清单\n---\n");
    const next = addRecord(text, `- ${today} \`${rel.slice(batch.length + 1)}\` → [[${dest}]]`);
    if (linked) linked.text = next;
    else edits.push({ path: manifest, original: bytes, text: next });
    for (let dir = dirname(from); dir !== join(vault, batch); dir = dirname(dir)) emptyDirs.push(dir);
    out.push(`记进清单：${relPath(vault, manifest)}`);
  }
  if (!values["dry-run"]) applyMoves(moves, edits, emptyDirs);
  return out.join("\n");
}
