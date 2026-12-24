// 删除一轮询问：待答列表的删除、面板「⋯ → 删除这轮」、当场跳完整轮。
//   一般的询问连同它的冲突副本（「名字 2.md」）移进库废纸篓，能找回；回原来的入口再点一次会重新出。
//   自动出的每周/季度回顾轮次和季度量表：除移进废纸篓/归档外，还把该周期记成放弃（.lifesystem/state.json），本周期不再自动重出。
//   周日、季末的旧回顾提醒：等于「这次先不做」，改已答并归档。
//   季度量表：移进归档（查到归档里有本季量表就不再生成；计分只看询问目录里已答的），这一季不测。
import type { App } from "obsidian";
import { mustBeLocal, type Store } from "../../store";
import { parseFrontmatter, setFrontmatter, unquote } from "../../frontmatter";
import { isDate } from "../../day";
import { markReviewSkipped, unmarkReviewSkipped } from "../week/autoReview";
import { quarterOf, recordQuarterScale } from "../week/quarter";
import { SURVEY as QUARTER_SURVEY } from "../week/quarterScales";
import { allSkipped, clearAnswers, conflictBase, parseAsk } from "./askfile";
import { archiveAsk } from "./rounds";

type DiscardHow = "trash" | "reminder" | "archive";
export interface Discarded { how: DiscardHow; snapshot: string }

/** 旧库遗留兼容（ADR-0015、ADR-0018 边界）：周日、季末回顾提醒（属性 提醒:）删掉按「先不做」改已答并归档。
 *  退役条件：下个库结构大版本升级（ADR-0006）或确认存量库 整理/41 复盘/询问/ 已无带「提醒:」属性的遗留询问后删除。 */
const isReminder = (text: string) => !!unquote(parseFrontmatter(text).fm["提醒"] ?? "");

/** 删掉一轮。onlyIfAllSkipped：先从磁盘重读，整轮还是全跳过才删（另一台设备刚补了回答就不删，返回 null） */
export async function discardAsk(store: Store, path: string, opts: { onlyIfAllSkipped?: boolean; app?: App } = {}): Promise<Discarded | null> {
  await mustBeLocal(store, path, `iCloud 文件还没下载下来，先不删：${path.split("/").pop()}`);
  const raw = await store.read(path);
  if (raw === null) throw new Error(`找不到 ${path}`);
  const doc = parseAsk(raw);
  if (opts.onlyIfAllSkipped && (doc.status !== "待答" || !allSkipped(doc))) return null;
  const dir = path.slice(0, path.lastIndexOf("/"));
  const base = path.slice(dir.length + 1);
  // 删完面板还开着（「这一轮已跳过」）：这几个文件的删除、改名事件不重画页面，不然弹窗会被关掉
  for (const p of [path, `${dir}/归档/${base}`]) store.quietly?.(p);
  if (isReminder(raw)) {
    await store.update(path, (cur) => (cur === null ? null : setFrontmatter(cur, { 状态: "已答" })));
    await archiveAsk(store, path);
    return { how: "reminder", snapshot: raw };
  }
  if (doc.survey === QUARTER_SURVEY) {
    await archiveAsk(store, path);
    const dm = /^(\d{4}-\d{2}-\d{2}) /.exec(base);
    if (dm && isDate(dm[1])) await recordQuarterScale(store, quarterOf(dm[1]), "discarded");
    if (opts.app) await markReviewSkipped(opts.app, store, path);
    return { how: "archive", snapshot: raw };
  }
  const names = await store.list(dir);
  for (const n of names) {
    if (conflictBase(n, names) !== base) continue;
    store.quietly?.(`${dir}/${n}`);
    await store.trash(`${dir}/${n}`);
  }
  await store.trash(path);
  if (opts.app) await markReviewSkipped(opts.app, store, path);
  return { how: "trash", snapshot: raw };
}

/** 删掉后「重新答」：原路径还空着才把清空了回答的原文写回；已经有同步回来的文件就不动，返回 false */
export async function restoreAsk(store: Store, path: string, snapshot: string, opts: { app?: App } = {}): Promise<boolean> {
  const ok = await store.update(path, (cur) => (cur === null ? clearAnswers(snapshot) : null));
  if (ok && opts.app) await unmarkReviewSkipped(opts.app, store, path);
  return ok;
}
