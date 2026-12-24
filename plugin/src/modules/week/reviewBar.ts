// 复盘页顶部三格状态解析（纯函数，不写库、不调 AI，ADR-0005 / ADR-0018）。
import { cnDate, mondayOf } from "../../day";
import type { AutoReviewState } from "../../deviceState";
import type { Job } from "../../ai/queue";
import { ZERO_STREAK_LIMIT } from "./autoReviewState";
import type { ReviewState, SelfcheckState } from "./cycle";
import type { QuarterState } from "./quarter";

type PrimaryTier = 1 | 2 | 3 | 4 | null;

export interface ReviewBarView {
  status: string;
  action: "continue" | "draft" | "start" | "retry" | null;
  primaryTier: PrimaryTier;
  /** 点标题可打开周报/季报 */
  clickableTitle: boolean;
  /** 右上角显示 ⋯ → 现在出题 */
  showMore: boolean;
  /** 没到点/已完成/已跳过/等待中的灰态 */
  muted: boolean;
  failedJobId?: number;
}

interface BarResolveOpts {
  today: string;
  autoReview: boolean;
  isDesktop: boolean;
  aiUnavailable: boolean;
  jobs: readonly Job[];
  state?: AutoReviewState;
}

const bar = (status: string, extra: Partial<ReviewBarView> = {}): ReviewBarView => ({
  status,
  action: null,
  primaryTier: null,
  clickableTitle: false,
  showMore: false,
  muted: false,
  ...extra,
});

const activeJobFor = (jobs: readonly Job[], action: string) =>
  jobs.find((j) => j.action === action && (j.status === "排队" || j.status === "运行中"));

const failedJobFor = (jobs: readonly Job[], action: string) =>
  jobs.find((j) => j.action === action && j.status === "失败");

const shortPeriod = (p: string) => p.replace(/^\d{4}-/, "");

function commonBar(
  opts: { draft: boolean; done: boolean; period: string; active: Job | undefined; failed: Job | undefined },
): ReviewBarView | null {
  if (opts.draft) return bar("草稿待确认", { action: "draft", primaryTier: 1, clickableTitle: true });
  if (opts.active) return bar("出题中…");
  if (opts.done) return bar(`${shortPeriod(opts.period)} 已完成`, { clickableTitle: true, muted: true });
  if (opts.failed) return bar("出题失败", { action: "retry", failedJobId: opts.failed.id });
  return null;
}

function autoWaitStatus(opts: BarResolveOpts): ReviewBarView | null {
  if (!opts.isDesktop) return bar("待电脑出题", { showMore: true, muted: true });
  if (opts.aiUnavailable) return bar("未连接 AI", { showMore: true, muted: true });
  return null;
}

/** 复盘页顶部「每周回顾」格的显示状态 */
export function resolveWeeklyBar(w: ReviewState, opts: BarResolveOpts): ReviewBarView {
  if (w.round) return bar(w.status, { action: "continue", primaryTier: 2 });
  if (w.grading) return bar("处理中…");
  const common = commonBar({
    draft: w.draft, done: w.done, period: w.week,
    active: activeJobFor(opts.jobs, "每周回顾"), failed: failedJobFor(opts.jobs, "每周回顾"),
  });
  if (common) return common;
  if (!opts.autoReview) {
    const status = w.missed.length ? `隔了 ${w.missed.length} 周未做` : w.last ? `上次 ${cnDate(mondayOf(w.last))}` : "未做过";
    return bar(status, { action: "start" });
  }
  const ar = opts.state;
  if ((ar?.weeklyZeroStreak ?? 0) >= ZERO_STREAK_LIMIT) return bar("已暂停自动出题", { action: "start", showMore: true, muted: true });
  if (ar?.weeklySkipped?.includes(w.week)) return bar("上周已跳过", { showMore: true, muted: true });
  if (ar?.weeklyThin?.includes(w.week)) return bar("上周记录太少，已跳过", { showMore: true, muted: true });
  // 排过却没有题（AI 失败后重开了 Obsidian，队列里的失败记录没了）：还是报出题失败，能重试
  if (ar?.weeklyQueued?.includes(w.week)) return bar("出题失败", { action: "retry" });
  return autoWaitStatus(opts) ?? bar("周一出题", { showMore: true, muted: true });
}

/** 复盘页顶部「季度回顾」格的显示状态 */
export function resolveQuarterBar(qs: QuarterState, opts: BarResolveOpts): ReviewBarView {
  if (qs.scalePending) return bar(`量表 ${qs.scalePending.done}/${qs.scalePending.total}`, { action: "continue", primaryTier: 3 });
  if (qs.round) {
    const rn = qs.round.n > 1 ? `第 ${qs.round.n} 轮 ` : "";
    return bar(`${rn}已答 ${qs.round.done}/${qs.round.total}`, { action: "continue", primaryTier: 3 });
  }
  if (qs.grading) return bar("处理中…");
  if (qs.scaleAnsweredPath) return bar("量表 8/8", { action: "continue", primaryTier: 3 });
  const common = commonBar({
    draft: qs.draft, done: qs.done, period: qs.quarter,
    active: activeJobFor(opts.jobs, "季度回顾"), failed: failedJobFor(opts.jobs, "季度回顾"),
  });
  if (common) return common;
  if (!opts.autoReview) return bar("本季未开始", { action: "start" });
  const ar = opts.state;
  if (ar?.quarterSkipped?.includes(qs.quarter) || (qs.scaleDiscarded && !qs.scaleScored)) {
    return bar("本季已跳过", { showMore: true, muted: true });
  }
  if (ar?.quarterThin?.includes(qs.quarter)) return bar("本季记录太少，已跳过", { showMore: true, muted: true });
  if (ar?.quarterQueued?.includes(qs.quarter)) return bar("出题失败", { action: "retry" });
  if (qs.due || qs.scaleScored) {
    const wait = autoWaitStatus(opts);
    if (wait) return wait;
  }
  return bar(`${cnDate(qs.nextTrigger)}出题`, { showMore: true, muted: true });
}

/** 复盘页顶部「自检」格的显示状态 */
export function resolveSelfcheckBar(sc: SelfcheckState, jobs: readonly Job[]): ReviewBarView {
  if (sc.pendingPath) return bar(sc.status, { action: "continue", primaryTier: 4 });
  if (sc.grading || activeJobFor(jobs, "自检")) return bar("处理中…");
  return bar(sc.status, { action: "start" });
}

/** 决定顶部三格里哪一格获得唯一的主按钮（草稿确认 > 每周继续 > 季度继续 > 自检继续） */
export function pickPrimarySlot(bars: { weekly: ReviewBarView; quarter: ReviewBarView; selfcheck: ReviewBarView }): "weekly" | "quarter" | "selfcheck" | null {
  const entries = (["weekly", "quarter", "selfcheck"] as const)
    .map((key) => ({ key, tier: bars[key].primaryTier }))
    .filter((x): x is { key: "weekly" | "quarter" | "selfcheck"; tier: 1 | 2 | 3 | 4 } => x.tier !== null)
    .sort((a, b) => a.tier - b.tier);
  return entries[0]?.key ?? null;
}
