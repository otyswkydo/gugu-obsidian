// 收件箱攒批自动交给 AI 整理笔记（ADR-0019）：仅电脑端可写库运行，不在渲染里触发。
//   启动延后 20 秒首次检查，之后每次逻辑日换日（凌晨 4 点界线）检查一次；
//   收件箱待整理笔记满 5 篇、今天未自动排过、无进行中/失败整理任务、AI 可用时排一次「整理笔记」。
import type { App } from "obsidian";
import { checkAiAvailable, type AutoAiHub } from "../../ai/available";
import { AUTO_STARTUP_MS, LogicalDayScheduler } from "../../autoScheduler";
import { logicalToday } from "../../day";
import { readDeviceState, updateDeviceState } from "../../deviceState";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { P } from "../../paths";
import { hasActiveOrganizeJob } from "../../qa";
import type { Store } from "../../store";
import { inboxNotes } from "./inbox";

export const AUTO_ORGANIZE_MIN_NOTES = 5;
export const AUTO_ORGANIZE_STARTUP_MS = AUTO_STARTUP_MS;

export interface AutoOrganizeDeps {
  app: App;
  store: Store;
  hub: AutoAiHub;
  enabled: () => boolean;
  today?: () => string;
  onUpdate?: () => void;
}

export type AutoOrganizeOutcome =
  | "disabled"
  | "readonly"
  | "mobile"
  | "already-queued"
  | "in-progress"
  | "failed"
  | "ai-unavailable"
  | "below-threshold"
  | "queued";

const isReadOnly = (store: Store) => Boolean((store as { readOnly?: boolean }).readOnly);

/** 用户答过「留在收件箱」的（比如自己写的故事），整理时跳过，不算待整理，免得每天白跑一次 AI */
async function isParked(store: Store, path: string): Promise<boolean> {
  if (!path.endsWith(".md")) return false;
  const text = await store.readCached(path).catch(() => null);
  return text !== null && unquote(parseFrontmatter(text).fm["去向"] ?? "") === "留在收件箱";
}

/** 本地判断是否自动排一次「整理笔记」，返回通过或被哪一步拦下 */
export async function runAutoOrganize(
  deps: AutoOrganizeDeps,
  day = deps.today ? deps.today() : logicalToday(),
): Promise<AutoOrganizeOutcome> {
  // 1. 开关开着
  if (!deps.enabled()) return "disabled";
  // 2. 电脑端可写库
  if (isReadOnly(deps.store)) return "readonly";
  if (!deps.hub.canRun) return "mobile";

  const { app, store, hub } = deps;

  // 3. 今天（逻辑日）还没自动排过
  const st = await readDeviceState(app);
  if (st.autoOrganize?.queuedDays?.includes(day)) return "already-queued";

  // 4. 没有排着、在跑或本会话已失败的「整理笔记」任务
  if (hasActiveOrganizeJob(hub.queue.jobs)) return "in-progress";
  if (hub.queue.jobs.some((j) => j.action === "整理笔记" && j.status === "失败")) return "failed";

  // 5. AI 可用（复用不花额度检查，不可用时不记标记）
  if (!(await checkAiAvailable(hub))) return "ai-unavailable";

  // 6. 收件箱待整理笔记满 5 篇（复用收件箱卡的同一函数）
  const all = inboxNotes(
    store.allPaths().map((path) => ({ path, mtime: store.mtime?.(path) ?? undefined })),
  );
  const parked = await Promise.all(all.map((n) => isParked(store, n.path)));
  const notes = all.filter((_, i) => !parked[i]);
  if (notes.length < AUTO_ORGANIZE_MIN_NOTES) return "below-threshold";

  // 7. 记今天已自动排过（跨设备防重，失败当天也不重试），再排一次 AI「整理笔记」
  await updateDeviceState(app, (cur) => {
    const next = (cur.autoOrganize ??= {});
    next.queuedDays = [...new Set([...(next.queuedDays ?? []), day])].sort();
  });
  const names = notes.map((n) => n.path.slice(P.inbox.length + 1));
  await hub.request("整理笔记", `收件箱里这次要整理的 ${notes.length} 篇：${names.join("、")}`);
  deps.onUpdate?.();
  return "queued";
}

/** 调度器：启动延后 20 秒首次检查，之后每次逻辑日换日检查一次 */
export class AutoOrganizeScheduler extends LogicalDayScheduler<AutoOrganizeOutcome> {
  constructor(deps: AutoOrganizeDeps, delayMs = AUTO_ORGANIZE_STARTUP_MS) {
    super((day) => runAutoOrganize(deps, day), { today: deps.today, delayMs, label: "自动整理笔记检查" });
  }
}
