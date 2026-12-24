import { linkText } from "../../frontmatter";
// 方向页愿景：按领域列出（已确认 / 草稿 / 还没聊过），领域下挂在做的项目和「排队 N · 想做 N」。纯函数。
//   愿景文件 整理/12 愿景/<领域>.md，属性 状态（已确认 / 草稿，缺省按草稿）；项目的归属看项目文件的 领域 属性。
//   计数和工作台「想做和排队」同一份：项目文件状态是 排队 / 想做 的；项目没写领域时按 排队.md 那一行的 `｜领域:`。
import { queueSummary, projectProgress, type Project } from "../projects/projfile";
import { P } from "../../paths";
import { isIndex } from "../../files";

import type { Queue } from "../projects/queuefile";

/** 各领域的愿景文件：整理/12 愿景/<领域>.md（询问/、归档/ 里的和索引不算，和 validate 同一个判断） */
export const isVisionFile = (path: string) =>
  path.startsWith(P.vision + "/") && path.endsWith(".md") && !path.slice(P.vision.length + 1).includes("/") && !isIndex(path);
/** 聊过了（有了草稿或已确认）：状态不是「还没聊过」；没写状态按草稿 */
export const visionStarted = (status: string | null) => status !== "还没聊过";

export interface VisionFile { path: string; basename: string; status: string | null; summary: string | null }
export type Queued = { name: string; status: string };
/** pct：项目进度（projfile.ts 的 projectProgress）；没有阶段时是 null（不画进度条）。due：最后一个阶段的结束日，没有阶段时取项目截止日 */
export interface VisionProject { path: string; title: string; pct: number | null; due: string | null; /** 做到第几段：「第 1/3 段」 */ at: string }
export interface DomainRow {
  domain: string;
  state: "已确认" | "草稿" | "还没聊过";
  file: string | null;
  summary: string | null;
  projects: VisionProject[];
  /** 这个领域下还没开始的项目（排队、想做） */
  queued: Queued[];
}

export interface VisionProjectInput { path: string; project: Project }

const folderName = (path: string) => path.split("/").slice(-2, -1)[0] ?? path;

const stageAt = ({ stages }: Project) => {
  const now = stages.findIndex((s) => !s.done);
  return !stages.length ? "" : now < 0 ? "已做完" : `第 ${now + 1}/${stages.length} 段`;
};
const asProject = ({ path, project }: VisionProjectInput): VisionProject => ({
  path,
  title: project.title || folderName(path),
  pct: projectProgress(project),
  at: stageAt(project),
  due: project.stages[project.stages.length - 1]?.to ?? project.due,
});

const bare = (s: string) => linkText(s).replace(/[（(].*$/, "").trim();

export function domainRows(
  domains: string[],
  visions: VisionFile[],
  doing: VisionProjectInput[],
  /** 工作台「想做和排队」那份：状态是 排队 / 想做 的项目 */
  later: VisionProjectInput[],
  queue: Queue,
): DomainRow[] {
  const lineDomains = new Map(queue.queue.map((q) => [bare(q.name), q.domains]));
  const laterDomains = later.map(({ path, project }) =>
    project.domains.length ? project.domains : lineDomains.get(folderName(path)) ?? lineDomains.get(project.title) ?? []);
  const extraDomains = [...new Set(visions.map((v) => v.basename).filter((b) => !domains.includes(b)))]
    .sort((a, b) => a.localeCompare(b, "zh"));
  return [...new Set([...domains, ...extraDomains])].map((domain) => {
    const v = visions.find((x) => x.basename === domain);
    return {
      domain,
      state: !v || !visionStarted(v.status) ? "还没聊过" : v.status === "已确认" ? "已确认" : "草稿",
      file: v?.path ?? null,
      summary: v?.summary ?? null,
      projects: doing.filter((p) => p.project.domains.includes(domain)).map(asProject),
      queued: later.filter((_, i) => laterDomains[i].includes(domain))
        .map(({ path, project }) => ({ name: project.title || folderName(path), status: project.status ?? "想做" })),
    };
  });
}

/** 愿景行尾唯一的控件：还没聊过给「聊聊」、草稿给「接着聊」（都走补一轮愿景）；已确认只给「⋯」（拆成项目、改愿景） */
export function visionTail(r: DomainRow): "chat" | "continue" | "menu" {
  return r.state === "已确认" ? "menu" : r.state === "草稿" ? "continue" : "chat";
}

/** 还没开始的收成一行计数，和工作台同一个写法：「排队 2 · 想做 2」；没有返回空串 */
export const queuedCount = (q: Queued[]): string => queueSummary(q.map(({ status }) => ({ project: { status } })));

/** 领域不在清单里（或没写领域）的在做项目：愿景卡末尾的「未归领域」 */
export function unassignedProjects(domains: string[], doing: VisionProjectInput[]): VisionProject[] {
  return doing.filter((p) => !p.project.domains.some((d) => domains.includes(d))).map(asProject);
}
