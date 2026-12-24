// 例行第三栏挂的项目（#179）：项目文件在 整理/23 项目/<名>/ 或 归档/<名>/ 下。
// 挂了项目的例行只在项目在做时显示（engine.shownRoutines），项目完成、放弃时插件在日志记坚持了几天（service.logEnded）。
import { P } from "../../paths";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { parseProject } from "../projects/projfile";
import type { Routine } from "./engine";

export interface LinkedProject { path: string; status: string | null; start: string; completed: string }

const pathsOf = (name: string) => [`${P.projects}/${name}/项目.md`, `${P.projects}/归档/${name}/项目.md`];
const namesOf = (routines: Routine[]) => new Set(routines.flatMap((r) => (r.project ? [r.project] : [])));
function linked(path: string, text: string): LinkedProject {
  const fm = parseFrontmatter(text).fm;
  return { path, status: parseProject(text).status, start: unquote(fm["开始"] ?? ""), completed: unquote(fm["完成"] ?? "") };
}

/** 插件用：库里找得到 项目.md 的才算（第三栏写的不是项目就没有这一项） */
export async function linkedProjects(routines: Routine[], read: (path: string) => Promise<string | null>): Promise<Map<string, LinkedProject>> {
  const out = new Map<string, LinkedProject>();
  for (const name of namesOf(routines)) {
    for (const path of pathsOf(name)) {
      const text = await read(path).catch(() => null);
      if (text !== null) { out.set(name, linked(path, text)); break; }
    }
  }
  return out;
}

/** 命令行用（同步读） */
export function linkedProjectsSync(routines: Routine[], read: (path: string) => string | null): Map<string, LinkedProject> {
  const out = new Map<string, LinkedProject>();
  for (const name of namesOf(routines)) {
    for (const path of pathsOf(name)) {
      const text = read(path);
      if (text !== null) { out.set(name, linked(path, text)); break; }
    }
  }
  return out;
}
