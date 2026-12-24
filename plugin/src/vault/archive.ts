// 统一归档约定：每个模块把结束的实例移进所属目录下的 `归档/`（单文件 `<目录>/归档/<文件>`，文件夹 `<目录>/归档/<文件夹>`）。
//   项目：整理/23 项目/<名>/ → 整理/23 项目/归档/<名>/
//   询问：<模块>/询问/<文件>.md → <模块>/询问/归档/<文件>.md
//   开放问题：整理/13 开放问题/<名>.md → 整理/13 开放问题/归档/<名>.md
//   想法卡：整理/31 想法卡/<名>.md → 整理/31 想法卡/归档/<名>.md
//   知识：整理/32 知识/<名>.md → 整理/32 知识/归档/<名>.md
//   流程台卡片：整理/25 流程/<流程>/<卡>/ → 整理/25 流程/<流程>/归档/<卡>/
//   整个流程台：整理/25 流程/<流程>/ → 整理/25 流程/归档/<流程>/
import { P } from "../paths";
import { mustBeLocal, type Store } from "../store";

const ARCHIVE_DIR = "归档";

/** 路径是否已经位于任意一层 `归档/` 目录下 */
export const isArchivedPath = (path: string): boolean =>
  path.replace(/\/+$/u, "").split("/").includes(ARCHIVE_DIR);

/** `<父目录>/<实例>` → `<父目录>/归档/<实例>` */
export function archivePath(path: string): string {
  const clean = path.replace(/\/+$/u, "");
  if (!clean) throw new Error("路径为空");
  if (isArchivedPath(clean)) throw new Error(`已在归档里：${clean}`);
  const slash = clean.lastIndexOf("/");
  if (slash < 0) return `${ARCHIVE_DIR}/${clean}`;
  return `${clean.slice(0, slash)}/${ARCHIVE_DIR}/${clean.slice(slash + 1)}`;
}

/** `<父目录>/归档/<实例>` → `<父目录>/<实例>` */
export function unarchivePath(archivedPath: string): string {
  const clean = archivedPath.replace(/\/+$/u, "");
  const parts = clean.split("/");
  const at = parts.lastIndexOf(ARCHIVE_DIR);
  if (at < 0 || at === parts.length - 1) throw new Error(`不是归档路径：${archivedPath}`);
  return [...parts.slice(0, at), ...parts.slice(at + 1)].join("/");
}

/** 文件夹目标撞名时依次尝试 ` 2`、` 3`…（与流程台卡片归档保持一致） */
function uniqueFolderDest(store: Store, baseDest: string): string {
  const all = store.allPaths();
  let dest = baseDest;
  for (let n = 2; all.some((p) => p === dest || p.startsWith(dest + "/")); n++) {
    dest = `${baseDest} ${n}`;
  }
  return dest;
}

/** 单文件归档：移进同级 `归档/`（重名由 Store.move 自动加 -2、-3）。返回归档后的路径 */
export async function archiveFile(
  store: Store,
  path: string,
  opts: { quiet?: boolean } = {},
): Promise<string> {
  const dest = archivePath(path);
  if (opts.quiet) {
    store.quietly?.(path);
    store.quietly?.(dest);
  }
  return store.move(path, dest);
}

/** 检查文件夹内全部文件在本机后整目录移动（quiet 时静默源、目标及子路径事件） */
async function moveFolderChecked(
  store: Store,
  src: string,
  dest: string,
  opts: { quiet?: boolean; timeoutMs?: number } = {},
): Promise<string> {
  const inside = store.allPaths().filter((p) => p.startsWith(src + "/"));
  for (const p of inside) {
    await mustBeLocal(store, p, `iCloud 文件还没下载下来：${p}`, opts.timeoutMs);
  }
  if (opts.quiet) {
    store.quietly?.(src);
    store.quietly?.(dest);
    for (const p of inside) {
      store.quietly?.(p);
      store.quietly?.(dest + p.slice(src.length));
    }
  }
  return store.moveFolder(src, dest);
}

/** 文件夹归档：检查内部文件在本机后，整目录移进同级 `归档/`。返回归档后的文件夹路径 */
export async function archiveFolder(
  store: Store,
  folderPath: string,
  opts: { unique?: boolean; quiet?: boolean; timeoutMs?: number } = {},
): Promise<string> {
  const src = folderPath.replace(/\/+$/u, "");
  const baseDest = archivePath(src);
  const dest = opts.unique ? uniqueFolderDest(store, baseDest) : baseDest;
  return moveFolderChecked(store, src, dest, opts);
}

/** 把归档里的文件夹移回原处（或指定目标）。返回还原后的文件夹路径 */
export async function unarchiveFolder(
  store: Store,
  archivedFolder: string,
  targetFolder?: string,
  opts: { quiet?: boolean; timeoutMs?: number } = {},
): Promise<string> {
  const src = archivedFolder.replace(/\/+$/u, "");
  const dest = (targetFolder ?? unarchivePath(src)).replace(/\/+$/u, "");
  return moveFolderChecked(store, src, dest, opts);
}

/** 整个流程台归档：整理/25 流程/<流程名>/ → 整理/25 流程/归档/<流程名>/ */
export async function archiveFlow(store: Store, flowName: string, opts: { timeoutMs?: number } = {}): Promise<string> {
  const name = flowName.trim();
  if (!name || name === ARCHIVE_DIR || /[\\/]/u.test(name)) throw new Error(`不是可归档的流程台：${flowName}`);
  const folder = `${P.flows}/${name}`;
  if (!store.allPaths().some((p) => p.startsWith(folder + "/"))) throw new Error(`找不到流程台：${name}`);
  return archiveFolder(store, folder, { unique: true, timeoutMs: opts.timeoutMs });
}
