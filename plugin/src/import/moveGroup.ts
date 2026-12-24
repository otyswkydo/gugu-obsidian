type Fs = typeof import("fs");
type Path = typeof import("path");
export type Move = [from: string, to: string];
export interface Edit<Original extends Buffer | null = Buffer> { path: string; original: Original; text: string }

/** 排他建立目标，避免检查之后又出现同名文件。 */
function moveFile(fs: Fs, from: string, to: string): void {
  try { fs.linkSync(from, to); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
  try { fs.unlinkSync(from); }
  catch (error) { fs.unlinkSync(to); throw error; }
}

export function moveGroup(fs: Fs, path: Path, moves: Move[], edits: Edit<Buffer | null>[] = [], emptyDirs: string[] = []): void {
  const undo: Array<() => void> = [];
  try {
    for (const [, to] of moves) {
      const parent = path.resolve(path.dirname(to));
      const first = fs.mkdirSync(parent, { recursive: true });
      if (first) undo.push(() => {
        for (let dir = parent; ; dir = path.dirname(dir)) {
          fs.rmdirSync(dir);
          if (dir === first) break;
        }
      });
    }
    for (const { path, original, text } of edits) {
      if (original === null) {
        const fd = fs.openSync(path, "wx");
        undo.push(() => fs.unlinkSync(path));
        try { fs.writeFileSync(fd, text); } finally { fs.closeSync(fd); }
        continue;
      }
      if (!fs.lstatSync(path, { throwIfNoEntry: false })?.isFile() || !fs.readFileSync(path).equals(original)) throw new Error(`笔记已变动：${path}`);
      undo.push(() => fs.writeFileSync(path, original));
      fs.writeFileSync(path, text);
    }
    for (const [from, to] of moves) {
      moveFile(fs, from, to);
      undo.push(() => moveFile(fs, to, from));
    }
    for (const dir of emptyDirs) {
      try { fs.rmdirSync(dir); }
      catch (error) {
        if (["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) break;
        throw error;
      }
      undo.push(() => fs.mkdirSync(dir));
    }
  } catch (error) {
    rollbackUndo(undo, error);
  }
}

/** 按逆序执行回滚动作，把未能恢复的错误一并附在原始错误上抛出 */
export function rollbackUndo(undo: Array<() => void>, error: unknown): never {
  const failures: string[] = [];
  for (const rollback of undo.reverse()) {
    try { rollback(); }
    catch (failure) { failures.push((failure as Error).message); }
  }
  if (failures.length) throw new Error(`${(error as Error).message}\n有改动未能恢复：${failures.join("；")}`);
  throw error;
}
