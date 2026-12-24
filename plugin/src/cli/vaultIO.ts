// 在 Obsidian 外面读写库里的文件（命令行升级、搬家脚本用）：只写库内，穿过符号链接的一律拒绝。
import { chmod, lstat, mkdir, readFile, readdir, realpath, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { UpgradeError, type UpgradeIO } from "../upgrade/core";
import { LS_DIR } from "../upgrade/version";

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

export async function vaultIO(vault: string): Promise<UpgradeIO> {
  const root = await realpath(vault);
  async function target(path: string) {
    let dest = root;
    for (const name of path.split("/")) {
      if (!name || name === "." || name === ".." || /[\\:\x00]/.test(name)) throw new UpgradeError("库内路径无效：" + path);
      dest = join(dest, name);
      try { if ((await lstat(dest)).isSymbolicLink()) throw new UpgradeError("路径包含符号链接：" + path); }
      catch (e) { if (!missing(e)) throw e; }
    }
    return dest;
  }
  return {
    async read(path) {
      const dst = await target(path);
      try { return await readFile(dst); } catch (e) { if (missing(e)) return null; throw e; }
    },
    async write(path, data) {
      const dst = await target(path);
      await mkdir(dirname(dst), { recursive: true });
      await writeFile(dst, data);
    },
    async remove(path) {
      const dst = await target(path);
      try { await unlink(dst); } catch (e) { if (missing(e)) return; throw e; }
      for (let dir = dirname(dst); dir !== root && dir !== join(root, LS_DIR); dir = dirname(dir)) {
        try { await rmdir(dir); } catch (e) {
          if (["ENOTEMPTY", "EEXIST", "ENOENT"].includes((e as NodeJS.ErrnoException).code ?? "")) break;
          throw e;
        }
      }
    },
    async list(dir) {
      const dst = await target(dir);
      try { return (await readdir(dst, { withFileTypes: true })).filter(e => e.isFile()).map(e => e.name); }
      catch (e) { if (missing(e)) return []; throw e; }
    },
    async chmodExec(path) {
      const dst = await target(path);
      await chmod(dst, (await stat(dst)).mode | 0o111);
    },
  };
}
