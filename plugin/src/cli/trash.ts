// 整理完的笔记移进库的 .trash/（ADR-0008：AI 不用 mv，只放行 cli 子命令）。只收这几种：
// 收件箱里的笔记、想法卡、我的/ 下没写正文的空笔记（作品页除外：只有状态、评分也是一条记录）；别的一律不移，免得误删原话。
import * as fs from "node:fs";
import { basename, extname, join } from "node:path";
import { isBlank } from "../ai/guard";
import { MINE, P, TRASH, under } from "../paths";
import { commandArgs } from "./io";
import { fileStat, readSkillText, relPath } from "./skillFiles";
import { applyMoves, insideVault, resolvedVaultPath, vaultPath, type Move } from "./skillMoves";

/** 废纸篓已有同名文件时加 -2、-3，不覆盖已有文件 */
export function trashTarget(trashRoot: string, rel: string, taken: Set<string>): string {
  const ext = extname(rel);
  const base = ext ? rel.slice(0, -ext.length) : rel;
  let candidate = join(trashRoot, rel);
  for (let n = 2; taken.has(candidate) || fileStat(candidate, false); n++) candidate = join(trashRoot, `${base}-${n}${ext}`);
  taken.add(candidate);
  return candidate;
}

export function runTrash(args: string[]): string {
  const { vault: root, positionals } = commandArgs(args, "1+", {}, "trash <笔记> [更多笔记…] [--vault <库>]");
  const vault = fs.realpathSync(root);
  const trashRoot = resolvedVaultPath(vault, join(vault, TRASH));
  if (!trashRoot) throw new Error(`${TRASH} 须在库内`);
  const taken = new Set<string>();
  // 先全部查过再动：有一个不行就一个都不移
  const moves = [...new Set(positionals)].map((arg): Move => {
    const input = vaultPath(root, vault, arg);
    if (!insideVault(vault, input) || !fileStat(input, false)?.isFile()) throw new Error(`找不到笔记（须在库内）：${arg}`);
    const from = fs.realpathSync(input), rel = relPath(vault, from);
    if (!rel.endsWith(".md") || basename(rel) === "索引.md") throw new Error(`只移笔记，不移索引和附件：${rel}`);
    const allowed = (under(rel, P.inbox) && !under(rel, P.importDir)) || (under(rel, P.cards) && !under(rel, P.topics)) || (under(rel, MINE) && !under(rel, P.works) && isBlank(readSkillText(from, true)));
    if (!allowed) throw new Error(`只移收件箱里的笔记、想法卡和空笔记：${rel}`);
    return [from, trashTarget(trashRoot, basename(rel), taken)];
  });
  applyMoves(moves);
  return moves.map(([from, to]) => `已移到废纸篓：${relPath(vault, from)} → ${relPath(vault, to)}`).join("\n");
}
