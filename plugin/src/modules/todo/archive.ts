// 做完的待办挪去归档（每周回顾确认周报时）：先按完成年份写归档再从 待办.md 删，中途失败也不丢。
import { todoArchivePath } from "../../paths";
import type { Store } from "../../store";
import { mondayOf } from "../../day";
import { setFrontmatter } from "../../frontmatter";
import { TODO_PATH, appendTodoArchive, splitDoneBefore } from "./todofile";

/** 周报改成「已确认」（复盘页「确认」、确认题都走这里）：同时把那一周以前做完的待办挪去归档 */
export async function confirmWeeklyReport(store: Store, path: string) {
  await store.update(path, (cur) => (cur === null ? null : setFrontmatter(cur, { 状态: "已确认" })));
  const week = /(\d{4}-W\d{2})\.md$/.exec(path)?.[1];
  if (week) await archiveDoneTodos(store, mondayOf(week)).catch((e) => console.error("[咕咕] 待办归档", e));
}

/** before 以前做完的待办按完成年份挪到 整理/21 日程/归档/待办-YYYY.md；返回挪了几条 */
export async function archiveDoneTodos(store: Store, before: string): Promise<number> {
  const cur = await store.read(TODO_PATH).catch(() => null);
  const split = cur === null ? null : splitDoneBefore(cur, before);
  if (!split) return 0;
  for (const [year, lines] of [...split.byYear.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    await store.update(todoArchivePath(year), (a) => appendTodoArchive(a, lines));
  }
  let n = 0;
  await store.update(TODO_PATH, (now) => {
    const s = now === null ? null : splitDoneBefore(now, before);
    n = s ? s.moved.filter((l) => /^\s*[-*]\s+\[[xX]\]/.test(l)).length : 0;
    return s ? s.keep : now;
  });
  return n;
}
