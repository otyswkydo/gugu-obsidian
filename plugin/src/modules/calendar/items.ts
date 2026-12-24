// 日历上除了苹果日历事件以外的条目：带 📅 / ⏳ 的行动、阶段的开始和结束、
// 整理/21 日程/待办.md 里没做完、带 📅 的待办。
import { colorOf, type Project } from "../projects/projfile";
import { TODO_PATH, type Todo } from "../todo/todofile";

// 月历和日、周时间轴必须使用同一份同步身份。
export const actionKey = (path: string, text: string) => `action:${path}:${text}`;
export const todoKey = (text: string) => `todo:${text}`;

export interface Item {
  date: string;
  kind: "阶段开始" | "阶段结束" | "计划做" | "截止" | "待办";
  title: string;
  color: string;
  path: string;
  done: boolean;
  /** 行动（计划做、截止）：复选框后面的原文，拖到别的天时用来找这一行改 ⏳ */
  raw?: string;
  blockKey?: string;
}
const ORDER = ["阶段开始", "计划做", "截止", "待办", "阶段结束"];

export function calendarItems(
  projects: { path: string; project: Project }[],
  from: string,
  to: string,
  todos: Todo[] = [],
): Item[] {
  const out: Item[] = [];
  for (const t of todos) if (!t.done && t.due) out.push({
    date: t.due, kind: "待办", title: t.text, color: "todo", path: TODO_PATH, done: false, raw: t.raw,
    blockKey: !t.fromRoutine && t.block.date === t.due && t.block.start && t.block.end ? todoKey(t.text) : undefined,
  });
  for (const { path, project: p } of projects) {
    const color = colorOf(p);
    const name = p.title.replace(/\s*[（(].*$/, "");
    for (const s of p.stages) {
      out.push({ date: s.from, kind: "阶段开始", title: `${name}　${s.name}`, color, path, done: s.done });
      out.push({ date: s.to, kind: "阶段结束", title: `${name}　${s.name}`, color, path, done: s.done });
      for (const a of s.actions) {
        if (a.scheduled) out.push({
          date: a.scheduled, kind: "计划做", title: a.text, color, path, done: a.done, raw: a.raw,
          blockKey: a.block.start && a.block.end ? actionKey(path, a.text) : undefined,
        });
        if (a.due) out.push({ date: a.due, kind: "截止", title: a.text, color, path, done: a.done, raw: a.raw });
      }
    }
  }
  return out
    .filter((i) => i.date >= from && i.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

export const isMonthItem = (item: Pick<Item, "kind">) =>
  item.kind === "计划做" || item.kind === "截止" || item.kind === "待办";
