// 流程台的统计（设计第 5.5 节、#152），纯函数。步骤名不写死，只按结构判断。样例见 test/fixtures/flow-sample.json。
//   停留：卡片进入某一步（「→ 它」那一行）到离开（下一行的旧步骤正是它）。只算离开日在最近 90 天里的。池子（第一步带 缓冲:）不参加。
//   产出：「→ 归档」那一行（完成并归档）。流转里一行归档都没有的旧数据：进入最后一步那一行。上一次产出 ＋ 节拍 = 下一篇该出的日子。
//   选中：每张卡第一次进入池子以外的步骤那天。上一次产出之后（严格晚于）第一次选中隔了几天；还没选中就算到今天。超过节拍 → 选题慢了。
import { ARCHIVED, lastStep, poolStep, type Flow, type Transition } from "./flowfile";
import { diffDays } from "../day";

const WINDOW_DAYS = 90;

const byDate = (trans: Transition[]) => trans.map((t, i) => ({ t, i })).sort((a, b) => a.t.date.localeCompare(b.t.date) || a.i - b.i).map((x) => x.t);

export interface Stay {
  card: string;
  step: string;
  from: string;
  to: string | null;
}

/** 每张卡在每一步的停留（to = null 表示还在这一步） */
export function stays(trans: Transition[]): Stay[] {
  const out: Stay[] = [];
  const open = new Map<string, Stay>();
  for (const t of byDate(trans)) {
    const cur = open.get(t.card);
    if (cur && cur.to === null && cur.step === t.from) cur.to = t.date; // 旧步骤对得上才算离开（同 flow_stats.py）
    const s: Stay = { card: t.card, step: t.to, from: t.date, to: null };
    out.push(s);
    open.set(t.card, s);
  }
  return out;
}

export interface StepAvg {
  step: string;
  avg: number;
  n: number;
}

export function stepAverages(flow: Flow, trans: Transition[], today: string): StepAvg[] {
  const sums = new Map<string, { d: number; n: number }>();
  const pool = poolStep(flow);
  for (const s of stays(trans)) {
    if (s.to === null || s.step === pool || s.step === ARCHIVED) continue;
    if (diffDays(today, s.to) > WINDOW_DAYS) continue;
    const e = sums.get(s.step) ?? { d: 0, n: 0 };
    e.d += diffDays(s.to, s.from);
    e.n++;
    sums.set(s.step, e);
  }
  const order = [...flow.steps.map((x) => x.name), ...[...sums.keys()].filter((k) => !flow.steps.some((x) => x.name === k))];
  return order.filter((k) => sums.has(k)).map((k) => ({ step: k, avg: sums.get(k)!.d / sums.get(k)!.n, n: sums.get(k)!.n }));
}

/** 产出的日子：「→ 归档」那一行；一行都没有的旧数据，用进入最后一步那一行 */
function outputDates(flow: Flow, trans: Transition[]): string[] {
  const rows = byDate(trans);
  const archived = rows.filter((t) => t.to === ARCHIVED);
  if (archived.length) return archived.map((t) => t.date);
  const last = lastStep(flow);
  return rows.filter((t) => t.to === last).map((t) => t.date);
}

/** 选中的日子：每张卡第一次进入池子以外的步骤那天 */
function pickDates(flow: Flow, trans: Transition[]): string[] {
  const pool = poolStep(flow);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of byDate(trans)) if (t.to !== pool && t.to !== ARCHIVED && !seen.has(t.card)) (seen.add(t.card), out.push(t.date));
  return out;
}

export interface Beat {
  lastPublish: string | null;
  /** 离下一篇该发还有几天（负数 = 晚了） */
  dueIn: number | null;
}

export function beat(flow: Flow, trans: Transition[], today: string): Beat {
  const pubs = outputDates(flow, trans);
  const lastPublish = pubs.length ? pubs.reduce((a, b) => (b > a ? b : a)) : null;
  const dueIn = flow.beat && lastPublish ? flow.beat - diffDays(today, lastPublish) : null;
  return { lastPublish, dueIn };
}

export interface TopicGap {
  days: number;
  /** 上一次产出后还没选中新的 */
  open: boolean;
  slow: boolean;
}

/** 上一次产出到下一次选中隔了几天；没产出过 → null */
export function topicGap(flow: Flow, trans: Transition[], today: string): TopicGap | null {
  const { lastPublish } = beat(flow, trans, today);
  if (!lastPublish) return null;
  const picked = pickDates(flow, trans).find((d) => d > lastPublish);
  const days = diffDays(picked ?? today, lastPublish);
  return { days, open: !picked, slow: flow.beat !== null && days > flow.beat };
}

/** 卡片在当前这一步待了几天（流转记录里最后一次进入它；没记过 = 0） */
export function daysInStep(card: string, step: string, trans: Transition[], today: string): number {
  let since: string | null = null;
  for (const t of byDate(trans)) if (t.card === card) since = t.to === step ? t.date : null;
  return since ? Math.max(0, diffDays(today, since)) : 0;
}

export interface CardStepStay {
  step: string;
  days: number;
  ongoing: boolean;
}

/** 单张卡在每一步停了几天（跳过池子和归档；同一步重进会累加；仍在某步的算到 today） */
export function cardStepDays(card: string, trans: Transition[], today: string, pool: string | null = null): CardStepStay[] {
  const order: string[] = [];
  const byStep = new Map<string, { days: number; ongoing: boolean }>();
  for (const s of stays(trans)) {
    if (s.card !== card || s.step === ARCHIVED || (pool !== null && s.step === pool)) continue;
    const days = Math.max(0, diffDays(s.to ?? today, s.from));
    const cur = byStep.get(s.step);
    if (cur) {
      cur.days += days;
      if (s.to === null) cur.ongoing = true;
    } else {
      order.push(s.step);
      byStep.set(s.step, { days, ongoing: s.to === null });
    }
  }
  return order.map((step) => ({ step, ...byStep.get(step)! }));
}

/** 卡住：只对写了节拍的流程算；一张卡在一步停满节拍的一半（向上取整）天。没写节拍 = 简单看板，不算 */
const stuckAfter = (beat: number | null) => (beat === null ? null : Math.ceil(beat / 2));
export const isStuck = (beat: number | null, days: number) => {
  const n = stuckAfter(beat);
  return n !== null && days >= n;
};
