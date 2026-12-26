// 「下周最重要的 3 件」里的一件事 ↔ 项目行动、待办里的那一条。周报里不打勾（整理/41 复盘/索引.md），
// 做没做完、排在哪天都从那一条上认，不写回周报：取消勾选、改期，再画时跟着变。
import { addDays, mondayOf } from "../../day";
import type { ProjectState } from "../projects/service";
import { TODO_PATH, type Todo } from "../todo/todofile";
import { linkName, type Report } from "./report";

export interface Top3Match {
  kind: "action" | "todo";
  path: string;
  /** 复选框后面的原文（不含 ✅），写回时用来找这一行 */
  raw: string;
  done: boolean;
  scheduled: string | null;
}

const squash = (s: string) => s.replace(/\s+/g, "");
/** 插件从周报加的待办，名字后面带着「（[[周报|W52 周报]]）」 */
const FROM_REPORT = /（\[\[[^\]]*\]\]）\s*$/u;

/** 周报里的一件事对应哪一条；都没有是 null。
 *  先后：插件从这份周报加的那条 → 周报写明的来源里的 → 名字一样的 → 没做完的 → 项目行动。
 *  做完的只认：写周报前后（那一周的周六起）做完的，免得把以前同名的那件当成它；名字不全一样时，还要在写明的来源里。 */
export function matchTop3(item: Report["top3"][number], week: string, projects: ProjectState, todos: Todo[], reportFile: string): Top3Match | null {
  const key = squash(item.text);
  const since = addDays(mondayOf(week), 5);
  const recent = (doneOn: string | null) => !doneOn || doneOn >= since; // 手工打的勾没有日期
  const source = item.source?.replace(/#.*$/, "") ?? "";
  const all = [...projects.doing, ...projects.later, ...projects.done];
  const fromProject = all.some(({ path }) => sameProject(path, source));
  const link = reportFile.replace(/\.md$/, "");
  let best: Top3Match | null = null;
  let bestRank = -1;
  const offer = (m: Top3Match, rank: boolean[]) => {
    const n = rank.reduce((sum, yes) => sum * 2 + Number(yes), 0);
    if (n > bestRank) [best, bestRank] = [m, n];
  };

  for (const { path, project } of all) {
    const own = sameProject(path, source);
    if (fromProject && !own) continue; // 别的项目里同名的不是它
    const active = projects.doing.some((p) => p.path === path);
    for (const a of project.stages.flatMap((s) => s.actions)) {
      const name = squash(a.text);
      const exact = name === key;
      if (!exact && !(name && (name.includes(key) || key.includes(name)))) continue;
      if (a.done ? !recent(a.doneOn) || (!exact && !own) : !active) continue;
      offer({ kind: "action", path, raw: a.raw, done: a.done, scheduled: a.scheduled }, [false, own, exact, !a.done, true]);
    }
  }
  const fromTodo = source === TODO_PATH.replace(/\.md$/, "");
  for (const t of todos) {
    const exact = squash(t.text.replace(FROM_REPORT, "")) === key;
    if (!exact && !t.text.includes(item.text)) continue;
    const linked = exact && (t.raw.includes(`[[${link}|`) || t.raw.includes(`[[${link}]]`));
    if (t.done && (!recent(t.doneOn) || (!exact && !fromTodo))) continue;
    offer({ kind: "todo", path: TODO_PATH, raw: t.raw, done: t.done, scheduled: t.block.date }, [linked, fromTodo, exact, !t.done, false]);
  }
  return best;
}

/** 周报写的来源是不是这个项目（归档以后文件夹换了地方，按项目名认） */
const sameProject = (path: string, source: string) => /(^|\/)项目$/.test(source) && linkName(path.replace(/\.md$/, "")) === linkName(source);
