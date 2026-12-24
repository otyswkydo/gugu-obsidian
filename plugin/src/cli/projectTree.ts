import { mkdirSync, readdirSync, rmdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { rollbackUndo } from "../import/moveGroup";
import { fileStat } from "./skillFiles";
import { applyMoves, type Edit, type Move } from "./skillMoves";

export interface ProjectTree {
  directories: Move[];
  files: Move[];
}

/** 递归收集项目文件夹内的目录与普通文件；遇到符号链接或特殊文件直接报错。 */
export function projectTree(from: string, to: string): ProjectTree {
  const directories: Move[] = [];
  const files: Move[] = [];
  function visit(dir: string) {
    directories.push([dir, join(to, relative(from, dir))]);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) files.push([path, join(to, relative(from, path))]);
      else throw new Error(`项目里含有符号链接或特殊文件：${path}`);
    }
  }
  visit(from);
  return { directories, files };
}

/** 移动整个项目目录树并应用全部文本改动（含空目录）；任意一步失败时按逆序回滚。 */
export function moveTree(tree: ProjectTree, edits: Edit[]): void {
  const undo: (() => void)[] = [];
  function create(path: string) {
    mkdirSync(path);
    undo.push(() => rmdirSync(path));
  }
  try {
    const parent = dirname(tree.directories[0][1]);
    if (!fileStat(parent, false)) create(parent);
    for (const [, dest] of tree.directories) create(dest);
    applyMoves(tree.files, edits);
    undo.push(() => {
      applyMoves(tree.files.map(([src, dest]) => [dest, src]));
      applyMoves([], edits.map(({ path, original, text }) => ({ path, original: Buffer.from(text), text: original.toString("utf8") })));
    });
    for (const [source] of [...tree.directories].reverse()) {
      rmdirSync(source);
      undo.push(() => mkdirSync(source));
    }
  } catch (error) {
    rollbackUndo(undo, error);
  }
}
