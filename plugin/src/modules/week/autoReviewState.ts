// 自动回顾的周期识别与 .lifesystem/state.json 状态读写（ADR-0018）。
import type { App } from "obsidian";
import { isDate } from "../../day";
import { readDeviceState, updateDeviceState } from "../../deviceState";
import { unmaskIcloud, type Store } from "../../store";
import { REVIEW_ASK_DIR } from "./cycle";
import { quarterOf } from "./quarter";

export const ZERO_STREAK_LIMIT = 2;

export const WEEK_FILE = /^(\d{4}-W\d{2})\.md$/;
export const WEEK_ASK_FILE = /^(\d{4}-W\d{2}) 每周回顾 第(\d+)轮\.md$/;
export const QUARTER_FILE = /^(\d{4}-Q[1-4])\.md$/;
export const QUARTER_ASK_FILE = /^(\d{4}-Q[1-4]) 季度回顾 第(\d+)轮\.md$/;
export const QUARTER_SCALE_FILE = /^(\d{4}-\d{2}-\d{2}) 问卷 季度量表(?: \d+)?\.md$/;

export function addPeriod(list: string[] | undefined, value: string): string[] {
  return [...new Set([...(list ?? []), value])].sort();
}

export function removePeriod(list: string[] | undefined, value: string): string[] | undefined {
  if (!list) return undefined;
  const next = list.filter((x) => x !== value);
  return next.length ? next : undefined;
}

export const isReadOnly = (store: Store) => Boolean((store as { readOnly?: boolean }).readOnly);

/** 从询问文件路径识别它属于哪个回顾周期（每周回顾、季度回顾、季度量表） */
export function reviewPeriodOfAsk(path: string): { kind: "weekly"; period: string } | { kind: "quarter"; period: string } | null {
  if (!path.startsWith(`${REVIEW_ASK_DIR}/`)) return null;
  const name = unmaskIcloud(path.slice(REVIEW_ASK_DIR.length + 1));
  const w = WEEK_ASK_FILE.exec(name);
  if (w) return { kind: "weekly", period: w[1] };
  const q = QUARTER_ASK_FILE.exec(name);
  if (q) return { kind: "quarter", period: q[1] };
  const s = QUARTER_SCALE_FILE.exec(name);
  if (s && isDate(s[1])) return { kind: "quarter", period: quarterOf(s[1]) };
  return null;
}

async function setReviewSkipped(app: App, store: Store, path: string, skipped: boolean): Promise<boolean> {
  if (isReadOnly(store)) return false;
  const hit = reviewPeriodOfAsk(path);
  if (!hit) return false;
  await updateDeviceState(app, (st) => {
    if (!skipped && !st.autoReview) return;
    const ar = (st.autoReview ??= {});
    if (hit.kind === "weekly") {
      ar.weeklySkipped = skipped ? addPeriod(ar.weeklySkipped, hit.period) : removePeriod(ar.weeklySkipped, hit.period);
      if (skipped) ar.weeklyThin = removePeriod(ar.weeklyThin, hit.period);
    } else {
      ar.quarterSkipped = skipped ? addPeriod(ar.quarterSkipped, hit.period) : removePeriod(ar.quarterSkipped, hit.period);
      if (skipped) ar.quarterThin = removePeriod(ar.quarterThin, hit.period);
    }
  });
  return true;
}

/** 删掉或整轮跳过自动回顾询问/量表时，把该周期记成放弃（本周期不再自动重出） */
export const markReviewSkipped = (app: App, store: Store, path: string): Promise<boolean> =>
  setReviewSkipped(app, store, path, true);

/** 「重新答」恢复刚删掉的询问时，撤销该周期的放弃标记 */
export const unmarkReviewSkipped = (app: App, store: Store, path: string): Promise<boolean> =>
  setReviewSkipped(app, store, path, false);

/** 答了每周回顾的任意一题或手动开始后，清零连续 0 答计数并恢复自动出题 */
export async function resetWeeklyZeroStreak(app: App, store: Store): Promise<void> {
  if (isReadOnly(store)) return;
  const cur = await readDeviceState(app, { readOnly: true });
  if (!cur.autoReview?.weeklyZeroStreak) return;
  await updateDeviceState(app, (st) => {
    if (st.autoReview) delete st.autoReview.weeklyZeroStreak;
  });
}
