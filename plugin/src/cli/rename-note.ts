import { realpathSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { followRename } from "../attachment/naming";
import { loadSettings } from "../attachment/settings";
import { commandArgs } from "./io";
import { planLinkEdits } from "./moveLinks";
import { attachmentFiles, fileStat, mdFiles, relPath } from "./skillFiles";
import { applyMoves, insideVault, vaultPath, type Move } from "./skillMoves";

export function runRenameNote(args: string[]): string {
  const { vault: root, positionals: [note, newName], values } = commandArgs(args, 2, {
    to: { type: "string" }, "dry-run": { type: "boolean" },
  }, "rename-note <笔记> <新名> [--to <目录>] [--dry-run] [--vault <库>]");
  const vault = realpathSync(root);
  const inRoot = (path: string) => vaultPath(root, vault, path);
  const input = inRoot(note);
  if (!input.endsWith(".md") || !insideVault(vault, input) || !fileStat(input, false)?.isFile()) throw new Error(`找不到笔记：${input}`);
  const from = realpathSync(input), name = newName.replace(/\.md$/, "");
  if (!name || /[*"\\/<>:|?#^\[\]\x00-\x1f]/.test(name)) throw new Error(`新文件名含有 Obsidian 不允许的字符：${name}`);
  const to = join(values.to ? inRoot(values.to) : dirname(from), name + ".md");
  if (!insideVault(vault, to)) throw new Error(`目标须在库内：${to}`);
  if (from === to) throw new Error("新旧路径相同，无需改动");
  if (fileStat(to, false)) throw new Error(`目标已存在：${to}`);
  const notes = mdFiles(vault);
  // 名字没变、只换文件夹的不查：重名本来就在，挡住只会让它留在原处（如问题和一篇笔记同名，结束后要归档）
  const conflict = name === basename(from, ".md") ? undefined : notes.find((path) => path !== from && basename(path, ".md") === name);
  if (conflict) throw new Error(`库里已有同名笔记：${conflict}`);

  const oldName = basename(from, ".md"), settings = loadSettings(vault);
  const attachments = oldName === name ? [] : followRename(settings, attachmentFiles(vault), oldName, name);
  const moves: Move[] = [[from, to]];
  const short = new Map<string, string>(oldName === name ? [] : [[oldName, name], [oldName + ".md", name]]);
  for (const [src, dst] of attachments) {
    const oldPath = join(vault, src), newPath = join(vault, dst);
    if (!insideVault(vault, oldPath) || !insideVault(vault, newPath) || !fileStat(oldPath, false)?.isFile()) throw new Error(`附件须在库内：${src}`);
    if (fileStat(newPath, false)) throw new Error(`附件目标已存在：${dst}`);
    moves.push([oldPath, newPath]);
    short.set(posix.basename(src), posix.basename(dst));
  }
  const edits = planLinkEdits(vault, moves, notes, short);
  const out = [`笔记：${relPath(vault, from)} → ${relPath(vault, to)}`, ...attachments.map(([src, dst]) => `附件：${src} → ${dst}`),
    ...edits.map(({ path, count }) => `更新链接 ${count} 处：${relPath(vault, path)}`)];
  if (values["dry-run"]) out.push("(dry-run，未做任何改动)");
  else {
    applyMoves(moves, edits);
    out.push("完成");
  }
  return out.join("\n");
}
