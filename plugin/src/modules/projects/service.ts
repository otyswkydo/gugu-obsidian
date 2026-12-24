// 项目的读写：读所有项目文件，打勾写回（读-改-写，没下载完不写），新建。
import { ensureLocal, mustBeLocal, NotReadyError, perStore, requireFile, type Store } from "../../store";
import { F } from "../../paths";
import { parseFrontmatter, setFrontmatter, unquote } from "../../frontmatter";
import { parseQueue, setQueueDoing, setQueueQueued } from "./queuefile";
import { assignColors, isArchivedProjectFile, isProjectFile, newProjectText, parseProject, projectPath, setActionDone, type Project } from "./projfile";
import { isFirstSource } from "./planAsk";

export interface ProjectState {
  doing: { path: string; project: Project }[];
  /** 想做、排队的（按排队.md 的顺序，没写在排队里的放后面），暂停的排最后 */
  later: { path: string; project: Project }[];
  /** 做完或放弃的（含已归档项目），路线图「全部」里显示 */
  done: { path: string; project: Project }[];
}

/** 在做最多几个项目（名词表「在做」）。排队.md 标题里的（n/3）是插件写给人看的，不读它 */
export const CAP = 3;

/** 把一个项目改成在做或排队 */
export interface ProjectMove { path: string; to: "在做" | "排队" }

/** 这一批做完在做会超过 CAP：一个文件都没改。doing 是现在在做的（给「换下哪个」用） */
export class QueueFullError extends Error {
  constructor(readonly doing: { path: string; project: Project }[]) {
    super(`在做已经有 ${doing.length} 个，名额满了`);
  }
}

const nameOf = (path: string) => path.split("/").slice(-2)[0];

export class ProjectService {
  /** 按 (path, mtime) 缓存解析结果：未改动时不再重复读和解析 */
  private parsed = new Map<string, { mtime: number; project: Project }>();
  private queueCache: { mtime: number; text: string } | null = null;
  /** 正在进行的 load()：并发调用合并为一次 */
  private loading = new Map<boolean, Promise<ProjectState>>();
  constructor(private store: Store, private opts: { timeoutMs?: number } = {}) {}

  private local(path: string) {
    return mustBeLocal(this.store, path, `iCloud 文件还没下载下来：${path.split("/").slice(-2).join("/")}`, this.opts.timeoutMs);
  }

  private invalidate(...paths: string[]) {
    for (const p of paths) {
      if (p === F.queue) this.queueCache = null;
      else this.parsed.delete(p);
    }
    this.loading.clear();
  }

  /** 所有项目（读不到的，比如 iCloud 还没下载，跳过）。fresh = 从磁盘读（要据此改写时用），默认读缓存给页面显示 */
  load(fresh = false): Promise<ProjectState> {
    const running = this.loading.get(fresh);
    if (running) return running;
    const p = this.readAll(fresh).finally(() => {
      if (this.loading.get(fresh) === p) this.loading.delete(fresh);
    });
    this.loading.set(fresh, p);
    return p;
  }

  private async readAll(fresh: boolean): Promise<ProjectState> {
    const read = (path: string) => (fresh ? this.store.read(path) : this.store.readCached(path)).catch(() => null);
    const activePaths = this.store.allPaths().filter(isProjectFile).sort();
    const archivedPaths = this.store.allPaths().filter(isArchivedProjectFile).sort();
    const paths = [...activePaths, ...archivedPaths];
    const pathSet = new Set(paths);
    for (const p of this.parsed.keys()) if (!pathSet.has(p)) this.parsed.delete(p);

    const readProject = async (path: string): Promise<{ path: string; project: Project } | null> => {
      const mtime = !fresh ? (this.store.mtime?.(path) ?? null) : null;
      const hit = mtime !== null ? this.parsed.get(path) : undefined;
      if (hit && hit.mtime === mtime) return { path, project: hit.project };
      const text = await read(path);
      if (text === null) return null;
      const project = parseProject(text);
      const curMtime = this.store.mtime?.(path) ?? null;
      if (curMtime !== null) this.parsed.set(path, { mtime: curMtime, project });
      return { path, project };
    };

    const readQueue = async (): Promise<string> => {
      const mtime = !fresh ? (this.store.mtime?.(F.queue) ?? null) : null;
      if (mtime !== null && this.queueCache?.mtime === mtime) return this.queueCache.text;
      const text = (await read(F.queue)) ?? "";
      const curMtime = this.store.mtime?.(F.queue) ?? null;
      this.queueCache = curMtime !== null ? { mtime: curMtime, text } : null;
      return text;
    };

    const [entries, queue] = await Promise.all([
      Promise.all(paths.map(readProject)),
      readQueue(),
    ]);
    const all = entries.filter((x): x is { path: string; project: Project } => x !== null);
    assignColors(all);
    const rank = (p: string) => {
      const i = queue.indexOf(p.replace(/\.md$/, ""));
      return i < 0 ? Infinity : i;
    };
    const parsedQueue = parseQueue(queue);
    // 排队的按 排队.md 里的先后排在前面，想做的跟在后面
    const queued = parsedQueue.queue.map((item) => item.name);
    const queueRank = (p: string) => {
      const i = queued.indexOf(p.split("/").slice(-2, -1)[0]);
      return i < 0 ? queued.length : i;
    };
    const doingNames = parsedQueue.doing.map((item) => item.name);
    const doingRank = ({ path, project }: ProjectState["doing"][number]) => {
      // 修改一级标题不改变排队表里的目录名。旧表也可能直接写了标题。
      const byFolder = doingNames.indexOf(nameOf(path));
      const i = byFolder < 0 ? doingNames.indexOf(project.title) : byFolder;
      return i < 0 ? doingNames.length : i;
    };
    const active = all.filter((x) => !isArchivedProjectFile(x.path));
    const archived = all.filter((x) => isArchivedProjectFile(x.path));
    return {
      doing: active.filter((x) => x.project.status === "在做")
        .sort((a, b) => doingRank(a) - doingRank(b)),
      // 暂停的排在最后，带「暂停」标记（放弃的不列）
      later: active.filter(({ project }) => project.status === "想做" || project.status === "排队" || project.status === "暂停")
        .sort((a, b) => Number(a.project.status === "暂停") - Number(b.project.status === "暂停")
          || queueRank(a.path) - queueRank(b.path) || (rank(a.path) === rank(b.path) ? 0 : rank(a.path) - rank(b.path))),
      done: [
        ...active.filter(({ project }) => project.status === "完成" || project.status === "放弃"),
        ...archived.filter(({ project }) => project.status === "完成" || project.status === "放弃" || !project.status),
      ],
    };
  }

  async check(path: string, raw: string, done: boolean, today: string) {
    await this.local(path);
    let transition: "完成" | "在做" | undefined;
    const written = await this.store.update(path, (cur) => {
      if (cur === null) throw new Error(`找不到 ${path}`);
      const next = setActionDone(cur, raw, done, today);
      const before = parseProject(cur).status;
      const after = parseProject(next).status;
      transition = before !== after && (after === "完成" || after === "在做") ? after : undefined;
      return next;
    });
    if (written) this.invalidate(path);
    if (written && transition) await this.syncQueue(path, transition === "在做");
    return written ? transition : undefined;
  }

  /** 办完了、放弃：不用勾完行动，直接改状态；reopen 撤销 */
  async finish(path: string, today: string, status: "完成" | "放弃" = "完成") {
    await this.setStatus(path, { 状态: status, ...(status === "完成" ? { 完成: today } : {}) }, false);
  }
  async reopen(path: string) {
    await this.setStatus(path, { 状态: "在做", 完成: null }, true);
  }
  private async setStatus(path: string, changes: Record<string, string | null>, doing: boolean) {
    await this.local(path);
    await this.store.update(path, (cur) => {
      if (cur === null) throw new Error(`找不到 ${path}`);
      return setFrontmatter(cur, changes);
    });
    this.invalidate(path);
    await this.syncQueue(path, doing);
  }

  /** 排队.md 的在做名单跟着项目状态走（项目文件原地不动） */
  private async syncQueue(path: string, doing: boolean) {
    await this.local(F.queue);
    const name = path.split("/").slice(-2)[0];
    await this.store.update(F.queue, (cur) => (cur === null ? null : setQueueDoing(cur, name, doing)));
    this.invalidate(F.queue);
  }

  /** 排队 → 在做（用户在「想做和排队」点「开始做」就是确认）；名额满了抛 QueueFullError，不改 */
  async start(path: string): Promise<void> {
    const status = parseProject(await requireFile(this.store, path, this.opts.timeoutMs)).status;
    if (status !== "排队") throw new Error("这个项目还没写完计划");
    await this.move([{ path, to: "在做" }]);
  }

  /** 一批改在做 / 排队（确认题、「开始做」、换下一个再开工都走这里）。
   *  先查：文件都在本机、存在（否则 NotReadyError），要进在做的已写完计划，做完不超过 CAP（否则 QueueFullError）；
   *  查完才写，先排队再在做。按目标状态写：已经是目标状态也把 排队.md 名单补齐，中途失败重跑一次就补完。
   *  从在做换下来的排到「## 排队」最前，别的排末尾 */
  async move(moves: ProjectMove[]): Promise<void> {
    const t = this.opts.timeoutMs;
    if (!(await ensureLocal(this.store, F.queue, t))) {
      throw new NotReadyError(`iCloud 文件还没下载下来：${F.queue.split("/").slice(-2).join("/")}`);
    }
    const before = new Map<string, string | null>();
    let quickStart = false;
    for (const m of moves) {
      const text = await requireFile(this.store, m.path, t);
      before.set(m.path, parseProject(text).status);
      if (m.to === "在做" && isFirstSource(unquote(parseFrontmatter(text).fm["来源"] ?? ""))) quickStart = true;
    }
    for (const m of moves) {
      const status = before.get(m.path);
      if (m.to === "在做" && status !== "排队" && status !== "在做") throw new Error(`「${nameOf(m.path)}」还没写完计划`);
    }
    const { doing } = await this.load(true);
    const leaving = new Set(moves.filter((m) => m.to === "排队").map((m) => m.path));
    const entering = new Set(moves.filter((m) => m.to === "在做" && !doing.some((d) => d.path === m.path)).map((m) => m.path));
    if (doing.filter((d) => !leaving.has(d.path)).length + entering.size > CAP) throw new QueueFullError(doing);
    if (quickStart && !(await ensureLocal(this.store, F.status, t))) {
      throw new NotReadyError(`iCloud 文件还没下载下来：${F.status.split("/").slice(-2).join("/")}`);
    }
    try {
      for (const m of [...moves].sort((a, b) => (a.to === "在做" ? 1 : 0) - (b.to === "在做" ? 1 : 0))) {
        if (before.get(m.path) !== m.to) {
          const ok = await this.store.update(m.path, (cur) => (cur === null ? null : setFrontmatter(cur, { 状态: m.to })));
          if (!ok && parseProject((await this.store.read(m.path)) ?? "").status !== m.to) throw new Error(`更新项目状态失败：${nameOf(m.path)}`);
        }
        const name = nameOf(m.path);
        const wasDoing = before.get(m.path) === "在做";
        const emptyQueue = "---\n类型: 排队\n---\n# 排队\n\n## 在做（0/3）\n\n## 排队\n";
        await this.store.update(F.queue, (cur) => {
          const base = cur ?? emptyQueue;
          return m.to === "在做" ? setQueueDoing(base, name, true) : setQueueQueued(base, name, wasDoing);
        });
      }
      if (quickStart) await this.store.update(F.status, (cur) => cur?.replace(
        // 跳过过（[-]）再开工的也勾上
        /(^##[ \t]*开始[ \t]*\r?\n(?:(?!^##[ \t])[\s\S])*?^[ \t]*[-*][ \t]*)\[[ -]\]([ \t]*(?:第一个项目|快速开始)(?:[ \t（(].*)?$)/m,
        "$1[x]$2",
      ) ?? null);
    } finally {
      this.invalidate(...moves.map((m) => m.path), F.queue);
    }
  }

  /** ＋ 新项目：建文件（已经有就报错），返回路径 */
  async create(name: string, why: string, today: string): Promise<string> {
    const path = projectPath(name);
    await this.local(path);
    if ((await this.store.read(path)) !== null) throw new Error(`已有同名项目「${name}」`);
    const created = await this.store.update(path, (cur) => (cur === null ? newProjectText(name.trim(), why, today) : null));
    if (!created) throw new Error(`已有同名项目「${name}」`);
    this.invalidate(path);
    return path;
  }
}

/** 每个 Store 一份项目服务（示例库用自己的） */
export const projectService = perStore((store) => new ProjectService(store));
