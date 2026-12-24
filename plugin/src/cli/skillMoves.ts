import * as fs from "node:fs";
import * as path from "node:path";
import { moveGroup, type Move, type Edit } from "../import/moveGroup";
export type { Move, Edit } from "../import/moveGroup";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileStat } from "./skillFiles";

/** 命令行参数里的路径换算到真实库路径下：--vault 写的是符号链接路径（如 macOS 的 /tmp）、参数却是真实绝对路径，或者反过来，都能对上 */
export function vaultPath(root: string, vault: string, path: string): string {
  const abs = resolve(root, path);
  const rel = relative(vault, abs);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep) ? abs : resolve(vault, relative(root, abs));
}

/** 将尚不存在的后缀接到真实祖先上，目标链接和批次判断都用同一条库内路径。 */
export function resolvedVaultPath(vault: string, path: string): string | null {
  const inside = (p: string) => {
    const rel = relative(vault, p);
    return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
  };
  if (!inside(path)) return null;
  let ancestor = path;
  while (!fileStat(ancestor, false)) ancestor = dirname(ancestor);
  try {
    const real = fs.realpathSync(ancestor);
    if (!inside(real) || (ancestor !== path && !fileStat(ancestor)?.isDirectory())) return null;
    return resolve(real, relative(ancestor, path));
  } catch { return null; }
}

export const insideVault = (vault: string, path: string) => resolvedVaultPath(vault, path) !== null;

export const applyMoves = (moves: Move[], edits: Edit<Buffer | null>[] = [], emptyDirs: string[] = []) => moveGroup(fs, path, moves, edits, emptyDirs);
