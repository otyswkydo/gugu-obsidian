// 项目自动归档（决定 5）：状态变为「完成」或「放弃」时立即把项目文件夹移进 整理/23 项目/归档/<名>/，
// 同步清理 整理/23 项目/排队.md，并支持「撤销」移回原处。
import { F, P } from "../../paths";
import { mustBeLocal, type Store } from "../../store";
import { archiveFolder, unarchiveFolder } from "../../vault/archive";
import { isPending } from "../ask/askfile";
import { isProjectFile, parseProject } from "./projfile";
import { setQueueDoing } from "./queuefile";

const ARCHIVABLE = new Set(["完成", "放弃"]);

export interface ArchivedProject {
  name: string;
  fromFolder: string;
  toFolder: string;
  status: "完成" | "放弃";
  prevQueue: string | null;
}

const folderOf = (projectMdPath: string) => projectMdPath.slice(0, projectMdPath.lastIndexOf("/"));
const nameOf = (projectMdPath: string) => projectMdPath.split("/").slice(-2)[0];

/** 把一个状态为「完成」或「放弃」的项目文件夹移进 整理/23 项目/归档/<名>/，并从排队.md 移除 */
export async function archiveProject(
  store: Store,
  projectMdPath: string,
  opts: { timeoutMs?: number; quiet?: boolean } = {},
): Promise<ArchivedProject> {
  if (!isProjectFile(projectMdPath)) throw new Error(`不是可归档的项目：${projectMdPath}`);
  await mustBeLocal(store, projectMdPath, `iCloud 文件还没下载下来：${projectMdPath}`, opts.timeoutMs);
  const text = await store.read(projectMdPath);
  if (text === null) throw new Error(`找不到项目文件：${projectMdPath}`);
  const status = parseProject(text).status;
  if (!status || !ARCHIVABLE.has(status)) {
    throw new Error(`${nameOf(projectMdPath)} 的状态是 ${status ?? "未填写"}，只有完成或放弃的项目才能归档`);
  }
  const name = nameOf(projectMdPath);
  const fromFolder = folderOf(projectMdPath);
  let prevQueue: string | null = null;
  let queueChanged = false;
  if ((await store.state(F.queue)) !== "missing") {
    await mustBeLocal(store, F.queue, `iCloud 文件还没下载下来：${F.queue}`, opts.timeoutMs);
    prevQueue = await store.read(F.queue);
    queueChanged = await store.update(F.queue, (cur) => (cur === null ? null : setQueueDoing(cur, name, "归档")));
  }
  if (status === "完成") await keepPendingAsks(store, fromFolder, name);
  try {
    const toFolder = await archiveFolder(store, fromFolder, { unique: true, quiet: opts.quiet, timeoutMs: opts.timeoutMs });
    return { name, fromFolder, toFolder, status: status as "完成" | "放弃", prevQueue };
  } catch (err) {
    if (queueChanged && prevQueue !== null) {
      await store.update(F.queue, () => prevQueue).catch(() => {});
    }
    throw err;
  }
}

/** 归档里的询问不进「待答」：结项时还没答的收尾题先移到 整理/23 项目/询问/，不然问了也没地方答。没答的规划题用不上了，跟着归档 */
async function keepPendingAsks(store: Store, folder: string, name: string) {
  const dir = `${folder}/询问`;
  for (const file of await store.list(dir)) {
    if (!file.endsWith(".md") || /规划/.test(file)) continue;
    if (!isPending((await store.read(`${dir}/${file}`)) ?? "")) continue;
    const date = /^\d{4}-\d{2}-\d{2}/.exec(file)?.[0];
    const rest = file.slice(date?.length ?? 0).trim();
    await store.move(`${dir}/${file}`, `${P.projects}/询问/${[date, name, rest].filter(Boolean).join(" ")}`);
  }
}

/** 撤销归档：把归档里的项目文件夹移回原处 */
export async function unarchiveProject(
  store: Store,
  archivedFolder: string,
  originalFolder: string,
  opts: { timeoutMs?: number; quiet?: boolean } = {},
): Promise<string> {
  return unarchiveFolder(store, archivedFolder, originalFolder, opts);
}

/** 监听项目文件变化：状态改为「完成」或「放弃」时立即归档，并触发带「撤销」的通知回调 */
export class ProjectAutoArchiver {
  private inFlight = new Set<string>();
  /** 撤销回原处、或由插件界面动作自己接管归档的项目路径：在状态改回非完成/放弃之前不重复归档 */
  private suppressed = new Set<string>();

  constructor(
    private store: Store,
    private opts: {
      onArchived?: (info: ArchivedProject, undo: () => Promise<void>) => void;
      onError?: (path: string, err: unknown) => void;
      timeoutMs?: number;
    } = {},
  ) {}

  suppress(projectMdPath: string) {
    this.suppressed.add(projectMdPath);
  }

  unsuppress(projectMdPath: string) {
    this.suppressed.delete(projectMdPath);
  }

  async handleFile(projectMdPath: string): Promise<ArchivedProject | null> {
    if (!isProjectFile(projectMdPath) || this.inFlight.has(projectMdPath)) return null;
    const text = await this.store.read(projectMdPath).catch(() => null);
    if (text === null) return null;
    const status = parseProject(text).status;
    if (!status || !ARCHIVABLE.has(status)) {
      this.suppressed.delete(projectMdPath);
      return null;
    }
    if (this.suppressed.has(projectMdPath)) return null;
    this.inFlight.add(projectMdPath);
    try {
      const info = await archiveProject(this.store, projectMdPath, { timeoutMs: this.opts.timeoutMs });
      const undo = async () => {
        this.suppressed.add(projectMdPath);
        await unarchiveProject(this.store, info.toFolder, info.fromFolder, { timeoutMs: this.opts.timeoutMs });
      };
      this.opts.onArchived?.(info, undo);
      return info;
    } catch (err) {
      this.opts.onError?.(projectMdPath, err);
      return null;
    } finally {
      this.inFlight.delete(projectMdPath);
    }
  }
}

const archivers = new WeakMap<Store, ProjectAutoArchiver>();

export function registerProjectArchiver(store: Store, archiver: ProjectAutoArchiver) {
  archivers.set(store, archiver);
}

export function suppressProjectAutoArchive(store: Store, projectMdPath: string) {
  archivers.get(store)?.suppress(projectMdPath);
}

export function unsuppressProjectAutoArchive(store: Store, projectMdPath: string) {
  archivers.get(store)?.unsuppress(projectMdPath);
}
