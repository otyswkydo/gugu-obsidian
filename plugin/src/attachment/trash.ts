// 库废纸篓（.trash）：点号开头，Obsidian 和访达里都看不到，只会越积越大，还跟着 iCloud 同步。
// 侧栏和设置页给出件数和大小、能清空（界面在 trashUi.ts）。清空是移到系统废纸篓，还找得回来，不直接删。
import type { DataAdapter } from "obsidian";
import { TRASH } from "../paths";

type Disk = Pick<DataAdapter, "exists" | "list" | "stat" | "trashSystem">;

export async function trashSize(disk: Disk): Promise<{ files: number; bytes: number }> {
  const sum = { files: 0, bytes: 0 };
  const walk = async (dir: string): Promise<void> => {
    const { files, folders } = await disk.list(dir);
    const own = files.filter((f) => !f.endsWith("/.DS_Store"));
    for (const s of await Promise.all(own.map((f) => disk.stat(f)))) sum.bytes += s?.size ?? 0;
    sum.files += own.length;
    for (const d of folders) await walk(d);
  };
  if (await disk.exists(TRASH)) await walk(TRASH);
  return sum;
}

/** 一项一项移到系统废纸篓（整个 .trash 移过去也是隐藏的，不好找回）；返回没移成的 */
export async function emptyTrash(disk: Disk): Promise<string[]> {
  if (!(await disk.exists(TRASH))) return [];
  const { files, folders } = await disk.list(TRASH);
  const failed: string[] = [];
  for (const path of [...folders, ...files]) if (!(await disk.trashSystem(path).catch(() => false))) failed.push(path);
  return failed;
}
