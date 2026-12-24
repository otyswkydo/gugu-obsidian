// 每周回顾、季度回顾到点自动出题（ADR-0018）：仅桌面可写库运行，渲染不调用。
//   每周：逻辑日进入周一后出上一整周 P（本周内开机补出一次）；8 步本地判断，达门槛才叫 AI。
//   季度：新季度第 1 天起 30 天内先本地出 8 题量表，计分成功后自动排 AI「季度回顾」第 1 轮。
//   状态读写在 autoReviewState.ts，本地数据门槛在 autoReviewData.ts，复盘页顶部三格解析在 reviewBar.ts。
import type { App } from "obsidian";
import { isDate, logicalToday } from "../../day";
import { readDeviceState, updateDeviceState, type AutoReviewState } from "../../deviceState";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { unmaskIcloud, type Store } from "../../store";
import { checkAiAvailable, isAiUnavailable, type AutoAiHub } from "../../ai/available";
import { AUTO_STARTUP_MS, LogicalDayScheduler } from "../../autoScheduler";
import { conflictBase, isPending, parseAsk, plan, type AskDoc } from "../ask/askfile";
import {
  QUARTER_ASK_FILE,
  QUARTER_FILE,
  QUARTER_SCALE_FILE,
  WEEK_ASK_FILE,
  ZERO_STREAK_LIMIT,
  addPeriod,
  isReadOnly,
  markReviewSkipped,
  removePeriod,
  resetWeeklyZeroStreak,
  reviewPeriodOfAsk,
  unmarkReviewSkipped,
} from "./autoReviewState";
import { hasQuarterData, hasWeeklyData, readConfirmedWeeks } from "./autoReviewData";
import {
  pickPrimarySlot,
  resolveQuarterBar,
  resolveSelfcheckBar,
  resolveWeeklyBar,
  type ReviewBarView,
} from "./reviewBar";
import {
  QUARTER_DIR,
  REVIEW_ASK_DIR,
  prevIsoWeek,
  reviewCycleFor,
  reviewEnd,
  reviewParamWithClues,
  type ReviewState,
} from "./cycle";
import {
  inQuarterCatchup,
  prevQuarter,
  quarterHasBody,
  quarterHasScale,
  quarterOf,
  quarterParam,
  quarterReportPath,
  quarterScaleHistory,
  type QuarterState,
} from "./quarter";
import { makeQuarterScales } from "./quarterScales";

export const AUTO_REVIEW_STARTUP_MS = AUTO_STARTUP_MS;
export type AutoReviewHub = AutoAiHub;

export interface AutoReviewDeps {
  app: App;
  store: Store;
  hub: AutoReviewHub;
  enabled: () => boolean;
  today?: () => string;
  onUpdate?: () => void;
}

export type WeeklyAutoOutcome =
  | "disabled"
  | "confirmed"
  | "in-progress"
  | "paused"
  | "exists"
  | "already-queued"
  | "skipped"
  | "thin"
  | "failed"
  | "ai-unavailable"
  | "queued";

export type QuarterAutoOutcome =
  | "not-due"
  | "disabled"
  | "confirmed"
  | "in-progress"
  | "exists"
  | "already-queued"
  | "skipped"
  | "thin"
  | "failed"
  | "ai-unavailable"
  | "created-scale"
  | "queued-ai";

export {
  ZERO_STREAK_LIMIT,
  isAiUnavailable,
  reviewPeriodOfAsk,
  markReviewSkipped,
  unmarkReviewSkipped,
  resetWeeklyZeroStreak,
  hasWeeklyData,
  hasQuarterData,
  resolveWeeklyBar,
  resolveQuarterBar,
  resolveSelfcheckBar,
  pickPrimarySlot,
  type ReviewBarView,
};

function hasAnyAnswer(doc: AskDoc): boolean {
  return plan(doc).answered > 0 || doc.questions.some((q) => (q.files?.length ?? 0) > 0);
}

async function trashWithConflicts(store: Store, dir: string, base: string, names: string[]) {
  for (const n of names) {
    if (conflictBase(n, names) !== base) continue;
    store.quietly?.(`${dir}/${n}`);
    await store.trash(`${dir}/${n}`);
  }
  store.quietly?.(`${dir}/${base}`);
  await store.trash(`${dir}/${base}`);
}

/** 扫描待答目录里的同类回顾询问：识别进行中、目标周期已有、以及更早周期的 0 答轮次 */
async function scanReviewAsks(
  store: Store,
  donePeriods: readonly string[],
  targetPeriod: string,
  periodOf: (name: string) => string | null,
): Promise<{ askNames: string[]; inProgress: boolean; hasTarget: boolean; earlierZero: { period: string; name: string }[] }> {
  const askNames = await store.list(REVIEW_ASK_DIR);
  const earlierZero: { period: string; name: string }[] = [];
  let hasTarget = false;
  for (const rawName of askNames) {
    const period = periodOf(unmaskIcloud(rawName));
    if (!period || donePeriods.includes(period)) continue;
    const text = await store.read(`${REVIEW_ASK_DIR}/${rawName}`);
    if (text === null) continue;
    const doc = parseAsk(text);
    if (doc.status === "已答") return { askNames, inProgress: true, hasTarget, earlierZero };
    if (isPending(text)) {
      if (hasAnyAnswer(doc)) return { askNames, inProgress: true, hasTarget, earlierZero };
      if (period < targetPeriod) earlierZero.push({ period, name: rawName });
      else if (period === targetPeriod) hasTarget = true;
    }
  }
  return { askNames, inProgress: false, hasTarget, earlierZero };
}

/** 检查并执行每周回顾自动出题（8 步本地门槛） */
async function checkWeeklyAuto(
  deps: AutoReviewDeps,
  today: string,
  aiCheck: () => Promise<boolean>,
): Promise<WeeklyAutoOutcome> {
  if (!deps.enabled()) return "disabled";
  const { app, store, hub } = deps;
  const targetWeek = prevIsoWeek(today);

  const { confirmed, drafts } = await readConfirmedWeeks(store);
  const doneWeeks = confirmed.map((c) => c.week);
  const latestDone = doneWeeks[doneWeeks.length - 1] ?? null;

  // 2. 已确认
  if (doneWeeks.includes(targetWeek)) return "confirmed";

  // 3. 进行中的同类回顾（未确认草稿、已答批改中、待答且答过 ≥1 题、AI 正在跑）
  if (drafts.some((w) => !doneWeeks.includes(w) && (!latestDone || w > latestDone))) return "in-progress";
  if (hub.queue.jobs.some((j) =>
    (j.status === "排队" || j.status === "运行中") && (
      j.action === "每周回顾" ||
      (j.action === "批改并出下一轮" && reviewPeriodOfAsk(j.param)?.kind === "weekly")
    ))) {
    return "in-progress";
  }

  const scan = await scanReviewAsks(store, doneWeeks, targetWeek, (name) => WEEK_ASK_FILE.exec(name)?.[1] ?? null);
  if (scan.inProgress) return "in-progress";

  // 4. 清理更早一周 0 答轮次，并计入连续 0 答次数；满 2 次暂停
  let st = await readDeviceState(app);
  if (scan.earlierZero.length) {
    const sweptWeeks = new Set<string>();
    for (const item of scan.earlierZero) {
      await trashWithConflicts(store, REVIEW_ASK_DIR, item.name, scan.askNames);
      sweptWeeks.add(item.period);
    }
    st = await updateDeviceState(app, (cur) => {
      const ar = (cur.autoReview ??= {});
      ar.weeklyZeroStreak = (ar.weeklyZeroStreak ?? 0) + sweptWeeks.size;
    });
    deps.onUpdate?.();
  }
  const ar: AutoReviewState = st.autoReview ?? {};
  if ((ar.weeklyZeroStreak ?? 0) >= ZERO_STREAK_LIMIT) return "paused";

  // 5. P 已经出过、已排过、被删过、已因数据太少跳过、或本会话已失败
  if (scan.hasTarget) return "exists";
  if (ar.weeklyQueued?.includes(targetWeek)) return "already-queued";
  if (ar.weeklySkipped?.includes(targetWeek)) return "skipped";
  if (ar.weeklyThin?.includes(targetWeek)) return "thin";
  if (hub.queue.jobs.some((j) => j.action === "每周回顾" && j.status === "失败")) return "failed";

  // 6. AI 不可用：静默跳过，不记标记
  if (!(await aiCheck())) return "ai-unavailable";

  // 7. 数据门槛
  const cycle = reviewCycleFor(targetWeek, doneWeeks);
  const end = reviewEnd(targetWeek, today);
  if (!(await hasWeeklyData(store, cycle.from, end, confirmed))) {
    await updateDeviceState(app, (cur) => {
      const next = (cur.autoReview ??= {});
      next.weeklyThin = addPeriod(next.weeklyThin, targetWeek);
    });
    deps.onUpdate?.();
    return "thin";
  }

  // 8. 排入 AI「每周回顾」并记已自动排过
  const param = await reviewParamWithClues(store, cycle, today);
  await updateDeviceState(app, (cur) => {
    const next = (cur.autoReview ??= {});
    next.weeklyQueued = addPeriod(next.weeklyQueued, targetWeek);
    next.weeklyThin = removePeriod(next.weeklyThin, targetWeek);
    next.weeklySkipped = removePeriod(next.weeklySkipped, targetWeek);
  });
  await hub.request("每周回顾", param);
  deps.onUpdate?.();
  return "queued";
}

/** 季度量表计分成功后自动排 AI「季度回顾」第 1 轮（任何入口计分都会调这里） */
export async function afterQuarterScaleScored(deps: AutoReviewDeps, quarter: string): Promise<QuarterAutoOutcome> {
  const { app, store, hub } = deps;
  if (isReadOnly(store) || !hub.canRun) return "disabled";
  const today = deps.today ? deps.today() : logicalToday();

  const reportText = await store.read(quarterReportPath(quarter));
  if (reportText !== null) {
    const status = unquote(parseFrontmatter(reportText).fm["状态"] ?? "");
    if (status === "已确认") return "confirmed";
    if (status === "草稿" && quarterHasBody(reportText)) return "in-progress";
  }

  const askNames = await store.list(REVIEW_ASK_DIR);
  for (const rawName of askNames) {
    const m = QUARTER_ASK_FILE.exec(unmaskIcloud(rawName));
    if (m && m[1] === quarter) return "exists";
  }
  if (hub.queue.jobs.some((j) => (j.status === "排队" || j.status === "运行中") && j.action === "季度回顾")) {
    return "in-progress";
  }
  if (!(await checkAiAvailable(hub))) return "ai-unavailable";

  await updateDeviceState(app, (cur) => {
    const next = (cur.autoReview ??= {});
    next.quarterQueued = addPeriod(next.quarterQueued, quarter);
    next.quarterSkipped = removePeriod(next.quarterSkipped, quarter);
    next.quarterThin = removePeriod(next.quarterThin, quarter);
  });
  await hub.request("季度回顾", quarterParam(quarter, today));
  deps.onUpdate?.();
  return "queued-ai";
}

/** 检查并执行季度回顾自动出题（季初 30 天内先本地出量表；已计分未排 AI 则补排 AI） */
async function checkQuarterAuto(
  deps: AutoReviewDeps,
  today: string,
  aiCheck: () => Promise<boolean>,
): Promise<QuarterAutoOutcome> {
  if (!deps.enabled()) return "disabled";
  const { app, store, hub } = deps;

  const doneQuarters: string[] = [];
  const draftQuarters: string[] = [];
  const reportByQ = new Map<string, string>();
  for (const name of await store.list(QUARTER_DIR)) {
    const m = QUARTER_FILE.exec(name);
    if (!m) continue;
    const text = await store.read(`${QUARTER_DIR}/${name}`);
    if (text === null) continue;
    reportByQ.set(m[1], text);
    const status = unquote(parseFrontmatter(text).fm["状态"] ?? "");
    if (status === "已确认") doneQuarters.push(m[1]);
    else if (status === "草稿" && quarterHasBody(text)) draftQuarters.push(m[1]);
  }
  doneQuarters.sort();
  draftQuarters.sort();
  const latestDone = doneQuarters[doneQuarters.length - 1] ?? null;

  // 若某个季度已经答完并计分了量表、但还没出第 1 轮（如当时 AI 未登录），在任何时候都能补排第 1 轮
  const inWindow = inQuarterCatchup(today);
  const targetQuarter = prevQuarter(quarterOf(today));
  const st = await readDeviceState(app);
  const ar: AutoReviewState = st.autoReview ?? {};

  const scoredPending = [...reportByQ.entries()]
    .filter(([q, text]) => !doneQuarters.includes(q) && (!latestDone || q > latestDone) && !quarterHasBody(text) && quarterHasScale(text))
    .map(([q]) => q)
    .sort()
    .pop() ?? null;

  if (!inWindow && !scoredPending) return "not-due";
  const q = inWindow ? targetQuarter : scoredPending!;

  // 2. 已确认
  if (doneQuarters.includes(q)) return "confirmed";

  // 3. 进行中的同类回顾
  if (draftQuarters.some((x) => !doneQuarters.includes(x) && (!latestDone || x > latestDone))) return "in-progress";
  if (hub.queue.jobs.some((j) =>
    (j.status === "排队" || j.status === "运行中") && (
      j.action === "季度回顾" ||
      (j.action === "批改并出下一轮" && reviewPeriodOfAsk(j.param)?.kind === "quarter")
    ))) {
    return "in-progress";
  }

  const scan = await scanReviewAsks(store, doneQuarters, q, (name) => {
    const rm = QUARTER_ASK_FILE.exec(name);
    if (rm) return rm[1];
    const sm = QUARTER_SCALE_FILE.exec(name);
    return sm && isDate(sm[1]) ? quarterOf(sm[1]) : null;
  });
  if (scan.inProgress) return "in-progress";

  // 4. 清理更早一季 0 答询问/量表（避免待答堆积）
  for (const item of scan.earlierZero) {
    await trashWithConflicts(store, REVIEW_ASK_DIR, item.name, scan.askNames);
  }

  // 5. 已有轮次/量表、已排过、被删过、已因数据太少跳过、或本会话失败
  if (scan.hasTarget) return "exists";
  if (ar.quarterQueued?.includes(q)) return "already-queued";
  if (ar.quarterSkipped?.includes(q)) return "skipped";
  if (ar.quarterThin?.includes(q)) return "thin";
  if (hub.queue.jobs.some((j) => j.action === "季度回顾" && j.status === "失败")) return "failed";

  // 检查本季量表记录（读 .lifesystem/state.json；旧库未记录时扫一次归档补上）
  let scaleScored = quarterHasScale(reportByQ.get(q) ?? null);
  let scaleDiscarded = false;
  const hist = await quarterScaleHistory(store, q);
  if (hist === "scored") scaleScored = true;
  else if (hist === "discarded" && !scaleScored) scaleDiscarded = true;
  if (scaleDiscarded && !scaleScored) return "skipped";

  // 6. AI 不可用：静默跳过，不记标记
  if (!(await aiCheck())) return "ai-unavailable";

  // 量表已计分但还没排 AI → 直接补排 AI「季度回顾」第 1 轮
  if (scaleScored) {
    await updateDeviceState(app, (cur) => {
      const next = (cur.autoReview ??= {});
      next.quarterQueued = addPeriod(next.quarterQueued, q);
      next.quarterThin = removePeriod(next.quarterThin, q);
    });
    await hub.request("季度回顾", quarterParam(q, today));
    deps.onUpdate?.();
    return "queued-ai";
  }

  if (!inWindow) return "not-due";

  // 7. 季度数据门槛
  if (!(await hasQuarterData(store, q))) {
    await updateDeviceState(app, (cur) => {
      const next = (cur.autoReview ??= {});
      next.quarterThin = addPeriod(next.quarterThin, q);
    });
    deps.onUpdate?.();
    return "thin";
  }

  // 8. 第 1 步：本地免费生成 8 题季度量表
  await makeQuarterScales(app, store, q, today);
  deps.onUpdate?.();
  return "created-scale";
}

/** 一次完整的自动回顾检查：先每周、后季度（共享一次不花额度的 AI 可用性检查） */
export async function runAutoReview(
  deps: AutoReviewDeps,
  today = deps.today ? deps.today() : logicalToday(),
): Promise<{ weekly: WeeklyAutoOutcome; quarter: QuarterAutoOutcome }> {
  if (isReadOnly(deps.store) || !deps.hub.canRun) {
    return { weekly: "disabled", quarter: "disabled" };
  }
  let aiPromise: Promise<boolean> | null = null;
  const aiCheck = () => (aiPromise ??= checkAiAvailable(deps.hub));
  const weekly = await checkWeeklyAuto(deps, today, aiCheck);
  const quarter = await checkQuarterAuto(deps, today, aiCheck);
  return { weekly, quarter };
}

/** 手动触发每周回顾（「开始」或「⋯ → 现在出题」）：清零暂停计数和跳过标记，立刻按锁定周排 AI */
export async function triggerManualWeekly(
  app: App,
  store: Store,
  w: Pick<ReviewState, "week" | "from" | "missed">,
  today: string,
  ai: (action: string, param: string) => Promise<void> | void,
): Promise<void> {
  if (!isReadOnly(store)) {
    await updateDeviceState(app, (cur) => {
      const next = (cur.autoReview ??= {});
      delete next.weeklyZeroStreak;
      next.weeklySkipped = removePeriod(next.weeklySkipped, w.week);
      next.weeklyThin = removePeriod(next.weeklyThin, w.week);
    });
  }
  await ai("每周回顾", await reviewParamWithClues(store, w, today));
}

/** 手动触发季度回顾（「开始」或「⋯ → 现在出题」）：先出量表（已计分或在手机上则直接排 AI）；返回新建/已有的量表路径 */
export async function triggerManualQuarter(
  app: App,
  store: Store,
  qs: Pick<QuarterState, "quarter" | "scalePending" | "scaleScored">,
  today: string,
  ai: (action: string, param: string) => Promise<void> | void,
  isDesktop: boolean,
): Promise<{ scalePath: string | null }> {
  if (!isReadOnly(store)) {
    await updateDeviceState(app, (cur) => {
      const next = (cur.autoReview ??= {});
      next.quarterSkipped = removePeriod(next.quarterSkipped, qs.quarter);
      next.quarterThin = removePeriod(next.quarterThin, qs.quarter);
    });
  }
  if (qs.scalePending) return { scalePath: qs.scalePending.path };
  if (qs.scaleScored || !isDesktop) {
    await ai("季度回顾", quarterParam(qs.quarter, today));
    return { scalePath: null };
  }
  const scalePath = await makeQuarterScales(app, store, qs.quarter, today, { force: true });
  if (!scalePath) {
    await ai("季度回顾", quarterParam(qs.quarter, today));
  }
  return { scalePath };
}

/** 调度器：启动延后 20 秒首次检查，之后每分钟看逻辑日换日；也支持事件触发重查（串行防重入） */
export class AutoReviewScheduler extends LogicalDayScheduler<{ weekly: WeeklyAutoOutcome; quarter: QuarterAutoOutcome }> {
  constructor(deps: AutoReviewDeps, delayMs = AUTO_REVIEW_STARTUP_MS) {
    super((day) => runAutoReview(deps, day), { today: deps.today, delayMs, label: "自动回顾检查" });
  }
}
