// 经历文件纯解析（零 Obsidian 运行时依赖，供工作台经历卡、上下文包和 CLI 共用）。
import { PALETTE } from "../../domains";
import { parseFrontmatter } from "../../frontmatter";
import { isIndex } from "../../files";
import { P } from "../../paths";
import type { Store } from "../../store";
import type { TimelineRow } from "./roadmap";

export interface ExperienceRow { path: string; title: string; when: string; role: string; summary: string; domain: string; skills: string[] }

export interface ExperienceMeta {
  file: string;
  row: ExperienceRow;
  domains: string[];
  org: string;
  sources: string[];
}

/** 行内列表「[a, "b"、c]」→ 各项（中英文逗号、顿号都算分隔，去引号） */
const inlineList = (v = "") =>
  v.replace(/^\[|\]$/g, "").split(/[,，、]/).map((x) => x.replace(/["']/g, "").trim()).filter(Boolean);

/** 从属性「来源」里抽出双链目标或纯文本条目，去掉引号、别名、小节锚点和 .md */
function parseSources(raw = ""): string[] {
  const links = [...raw.matchAll(/\[\[([^\]]+)\]\]/g)]
    .map((m) => m[1].split("|")[0].split("#")[0].replace(/\.md$/u, "").trim())
    .filter(Boolean);
  if (links.length) return links;
  return inlineList(raw).map((s) => s.replace(/\.md$/u, "").trim()).filter(Boolean);
}

export function parseExperienceMeta(path: string, text: string): ExperienceMeta {
  const { fm } = parseFrontmatter(text);
  const file = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/u, "");
  const skills = inlineList(fm["技能"]);
  const domains = inlineList(fm["领域"]);
  return {
    file,
    row: {
      path,
      title: file.replace(/^\d{4}-\d{2}\s+/u, ""),
      when: fm["时间"] ?? file.slice(0, 7),
      role: fm["角色"] ?? "",
      summary: fm["摘要"] ?? "",
      domain: domains[0] ?? "",
      skills,
    },
    domains,
    org: fm["组织"] ?? "",
    sources: parseSources(fm["来源"]),
  };
}

export function parseExperienceRow(path: string, text: string): { file: string; row: ExperienceRow } {
  const { file, row } = parseExperienceMeta(path, text);
  return { file, row };
}

/** 纯函数：经历文件 → 卡片的行。文件名 `YYYY-MM 名字.md`，按文件名倒序（开始年月新的在前） */
export function experienceRows(pages: { path: string; text: string }[]): ExperienceRow[] {
  return pages
    .map(({ path, text }) => parseExperienceRow(path, text))
    .sort((a, b) => b.file.localeCompare(a.file))
    .map(({ row }) => row);
}

const monthEnd = (m: string) =>
  `${m}-${String(new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate()).padStart(2, "0")}`;

/** 属性 时间 → 起止日：「2026-11 ～ 2027-03」从 11 月 1 日到 3 月底；只写一个月就是那一个月；结束写「至今」「现在」就到今天。
 *  读不出年月返回 null（这一段不画） */
export function experienceRange(when: string, today: string): { from: string; to: string } | null {
  const dates = [...when.matchAll(/(\d{4})[-./年](\d{1,2})(?:[-./月](\d{1,2}))?/gu)].map((m) => ({
    month: `${m[1]}-${m[2].padStart(2, "0")}`,
    day: m[3] ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null,
  }));
  if (!dates.length) return null;
  const from = dates[0].day ?? `${dates[0].month}-01`;
  const open = /至今|现在|今天/u.test(when) || (dates.length === 1 && /[～~—–至到]/u.test(when));
  const end = dates[dates.length - 1];
  const to = open ? today : end.day ?? monthEnd(end.month);
  return to < from ? { from, to: from } : { from, to };
}

/** 纯函数：经历 → 时间轴：所有经历放在同一行里，一段一块（写标题），按开始先后摆，时间重叠的才分到下一层；
 *  色块用领域的颜色（经历的领域多半不是方向页设的那几个，没有颜色变量时按出现先后从色板依次取色）；悬停看时间、角色、领域、技能、摘要，点了打开那一段 */
export function experienceTimeline(rows: ExperienceRow[], today: string): TimelineRow {
  const stages = rows.flatMap((r) => {
    const range = experienceRange(r.when, today);
    if (!range) return [];
    const tip = [r.title, r.when, r.role, r.domain, r.skills.length ? "技能：" + r.skills.join("、") : "", r.summary]
      .filter(Boolean)
      .join("\n");
    return [{ name: r.title, ...range, done: false, current: false, progress: null, tip, path: r.path, color: r.domain || undefined }];
  }).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const tints = new Map<string, string>();
  for (const s of stages) if (s.color && !tints.has(s.color)) tints.set(s.color, PALETTE[tints.size % PALETTE.length]);
  for (const s of stages) Object.assign(s, { tint: s.color ? tints.get(s.color) : undefined });
  return { path: P.experience, title: "", color: "default", status: null, stages };
}

/** 是否是 整理/33 经历/ 下的经历文件（不含索引） */
export const isExperiencePath = (path: string) =>
  path.startsWith(`${P.experience}/`) && !path.slice(P.experience.length + 1).includes("/") && path.endsWith(".md") && !isIndex(path);

/** 这份经历写过这个项目没有：属性 来源: 指向它，或正文里链到它的 项目.md（结项时常并进已有的一段工作经历，证据写在正文） */
export function mentionsProject(path: string, text: string, targets: ReadonlySet<string>): boolean {
  if (parseExperienceMeta(path, text).sources.some((s) => targets.has(s))) return true;
  return [...text.matchAll(/\[\[([^\]|#]+)/g)].some((m) => m[1].includes("/") && targets.has(m[1].trim().replace(/\.md$/u, "")));
}
export const projectTargets = (name: string, ...extra: string[]) =>
  new Set([`${P.projects}/${name}/项目`, `${P.projects}/归档/${name}/项目`, `${name}/项目`, name, ...extra]);

/** 检查 整理/33 经历/ 里是否已经有这个项目的经历 */
export async function hasProjectExperience(
  store: Pick<Store, "allPaths" | "readCached">,
  projectPath: string,
  projectName: string,
  archivedFolder?: string,
): Promise<boolean> {
  const expPaths = store.allPaths().filter(isExperiencePath);
  if (!expPaths.length) return false;
  const targets = projectTargets(projectName, projectPath.replace(/\.md$/u, ""), ...(archivedFolder ? [`${archivedFolder}/项目`] : []));
  const texts = await Promise.all(expPaths.map((p) => store.readCached(p).catch(() => null)));
  for (let i = 0; i < expPaths.length; i++) {
    const text = texts[i];
    if (!text) continue;
    if (mentionsProject(expPaths[i], text, targets)) return true;
  }
  return false;
}
