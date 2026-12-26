import { readFrontmatter } from "../../frontmatter";
// 减负追问的数：每周积压、心情基线、是否触发、最近 8 周序列。纯函数，命令行和复盘页共用（规则见 spec #40「减负追问」）。
//   积压 = 逾期行动数 + 过去 7 天到期没做的提醒次数。进行中的项目和 `↻3` 不计入。
//   每周记下「是否触发」和「有用 / 没用」：整理/41 复盘/减负记录.md，一周一行
//     - 2026-W47：触发，有用 / - 2026-W47：触发，没用 / - 2026-W46：未触发
import { parseCheckin } from "../checkin/log";
import type { Project } from "../projects/projfile";
import { P } from "../../paths";
import { buildRecords } from "../routines/records";
import { dueCount, shownRoutines, type Rec, type Routine } from "../routines/engine";
import { addDays, isoWeek, weekStart } from "../../day";

export const LOAD_LOG_PATH = `${P.review}/减负记录.md`;

/** 复盘 8 周图（含前 8 周对比与心情基线）需要读取的月份范围 [from, to]（YYYY-MM） */
export function loadMonthWindow(today: string, maxInterval = 0): { checkinFrom: string; routineFrom: string; to: string } {
  const thisMonday = weekStart(today);
  const checkinFrom = addDays(thisMonday, -56).slice(0, 7);
  const routineFrom = addDays(thisMonday, -56 - Math.max(7, maxInterval)).slice(0, 7);
  return { checkinFrom, routineFrom, to: today.slice(0, 7) };
}

interface LoadAction { done: boolean; doneOn: string | null; due: string | null }

export interface LoadInput {
  /** 在做的项目里的全部行动 */
  actions: LoadAction[];
  routines: Routine[];
  records: Map<string, Rec>;
  /** 每天的心情 1–5 */
  mood: Map<string, number>;
  /** 减负记录.md 的原文 */
  log: string | null;
  today: string;
}

/** CLI 和复盘页分别读取磁盘和 Store，这里统一采集在做项目的行动和签到心情。 */
export function collectLoad(doing: Project[], checkins: string[], input: Omit<LoadInput, "actions" | "mood">): LoadReport {
  const actions = doing.flatMap((p) => p.stages.flatMap((s) => s.actions));
  const mood = new Map<string, number>();
  for (const text of checkins) {
    for (const [day, values] of parseCheckin(text).days) {
      const value = values.get("心情");
      if (value && value >= 1 && value <= 5) mood.set(day, value);
    }
  }
  return computeLoad({ ...input, actions, mood });
}

/** 记录按整张例行表建立；显示和积压只计入仍适用的提醒。 */
export function collectRoutineRecords(routines: Routine[], projects: ReadonlyMap<string, { status: string | null }>,
  months: string[], joins: string | null, today: string) {
  return {
    routines,
    shown: shownRoutines(routines, (name) => projects.get(name)?.status),
    records: buildRecords(months, joins, routines, today).records,
  };
}

export interface LoadWeek {
  week: string;
  monday: string;
  /** 这周有积压记录；false 时下面的数没有意义 */
  recorded: boolean;
  actions: number;
  reminders: number;
  backlog: number;
  /** 这周心情均值（那周没记就是 null）和记了几天 */
  mood: number | null;
  moodDays: number;
}

export interface LoadReport {
  week: string;
  now: LoadWeek;
  base: { mean: number; std: number; days: number } | null;
  /** 触发了没有，和判定依据 */
  triggered: boolean;
  reasons: string[];
  /** 判定依据的种类，主页图下面写成一句话（view.ts loadNote）：积压到了提醒线、积压是近 8 周最高、心情偏低 */
  causes: ("cold" | "top" | "mood")[];
  /** 触发了、而且上周没有选「没用」：这次回顾要问 */
  ask: boolean;
  muted: boolean;
  /** 最近 8 周，旧 → 新，最后一个是这周 */
  series: LoadWeek[];
  /** 这 8 周有没有东西可画：心情、到期或做完的行动、到期的提醒，有一样就算。习惯不进积压，只有习惯的不算 */
  hasData: boolean;
}

const EPS = 1e-9;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const std = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };

/** 过去 7 天（到 end 为止）到期没做的提醒次数：每次到期只算一次，从没做过的算一次 */
function missedReminders(routines: Routine[], records: Map<string, Rec>, end: string, days = 7): number {
  const start = addDays(end, 1 - days);
  let total = 0;
  routines.forEach((r, i) => {
    if (r.habit || r.weekdays) return;
    const rec = records.get(r.name);
    if (!rec) return;
    const dates = new Set([...rec.dates].filter((d) => d <= end));
    if (!dates.size) { if (rec.added <= end) total++; return; }
    const count = dueCount(i, r, { added: rec.added, dates }, start, days);
    const got = [...dates].filter((d) => d >= start && d <= end).length;
    total += Math.max(0, count - got);
  });
  return total;
}

const LOG_LINE = /^\s*[-*]\s*(\d{4}-W\d{2})\s*[：:]\s*(未触发|触发)(?:\s*[，,]\s*(有用|没用))?/;
export function loadLogRows(text: string | null) {
  return (text ?? "").split(/\r?\n/).flatMap((line) => {
    const m = LOG_LINE.exec(line);
    return m ? [{ line, week: m[1], triggered: m[2] === "触发", useful: m[3] ? m[3] === "有用" : null }] : [];
  });
}

/** 减负记录：周编号 → 是否触发、有用还是没用 */
function parseLoadLog(text: string | null): Map<string, { triggered: boolean; useful: boolean | null }> {
  return new Map(loadLogRows(text).map(({ week, triggered, useful }) => [week, { triggered, useful }]));
}

export interface LoadThresholds { cold: number; floor: number }
const DEFAULT_THRESHOLDS: LoadThresholds = { cold: 5, floor: 3 };
/** 「一档」= ±1；下限：冷启动阈值 2，异常下限 1 */
const MIN_THRESHOLDS: LoadThresholds = { cold: 2, floor: 1 };

/** 减负记录.md 属性里的 `冷启动阈值`（默认 5）和 `异常下限`（默认 3）；没写或写得不对就用默认值 */
export function parseLoadThresholds(text: string | null): LoadThresholds {
  const out = { ...DEFAULT_THRESHOLDS };
  const lines = (text ?? "").split(/\r?\n/);
  const { fm, body } = readFrontmatter(lines);
  const pick = (key: string, min: number, dflt: number) => {
    const value = fm[key] ?? "";
    return body <= lines.length && /^\d+$/u.test(value) && +value >= min ? +value : dflt;
  };
  out.cold = pick("冷启动阈值", MIN_THRESHOLDS.cold, DEFAULT_THRESHOLDS.cold);
  out.floor = pick("异常下限", MIN_THRESHOLDS.floor, DEFAULT_THRESHOLDS.floor);
  return out;
}

export function computeLoad(inp: LoadInput): LoadReport {
  const { today } = inp;
  const thisMonday = weekStart(today);
  // 最早有数据的那天：之前的周没有积压记录
  const dates = [...inp.records.values()].map((r) => r.added).filter(Boolean);
  for (const a of inp.actions) for (const d of [a.due, a.doneOn]) if (d && d.length === 10) dates.push(d);
  const first = dates.sort()[0] ?? null;

  const moodOf = (from: string, to: string) => {
    const xs: number[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) { const v = inp.mood.get(d); if (v) xs.push(v); }
    return xs;
  };
  const weekAt = (monday: string): LoadWeek => {
    const end = addDays(monday, 6) < today ? addDays(monday, 6) : today;
    const recorded = first !== null && end >= first;
    const actions = inp.actions.filter((a) => a.due?.length === 10 && a.due < end && (!a.done || (a.doneOn !== null && a.doneOn > end))).length;
    const reminders = recorded ? missedReminders(inp.routines, inp.records, end) : 0;
    const ms = moodOf(monday, end);
    return { week: isoWeek(monday), monday, recorded, actions: recorded ? actions : 0, reminders, backlog: recorded ? actions + reminders : 0, mood: ms.length ? mean(ms) : null, moodDays: ms.length };
  };
  const series = Array.from({ length: 8 }, (_, i) => weekAt(addDays(thisMonday, -7 * (7 - i))));
  const now = series[7];
  const prior = Array.from({ length: 8 }, (_, i) => weekAt(addDays(thisMonday, -7 * (8 - i)))).filter((w) => w.recorded);

  const th = parseLoadThresholds(inp.log);
  const reasons: string[] = [];
  const causes: LoadReport["causes"] = [];
  let triggered = false;
  if (prior.length < 4) {
    if (now.backlog >= th.cold) { triggered = true; causes.push("cold"); reasons.push(`冷启动（有积压记录的周 ${prior.length} 周，不满 4 周）：积压 ${now.backlog} ≥ ${th.cold}`); }
  } else {
    const top = Math.max(...prior.map((w) => w.backlog));
    if (now.backlog >= top && now.backlog >= th.floor) { triggered = true; causes.push("top"); reasons.push(`积压异常：${now.backlog} ≥ 前 8 周最高 ${top}，并且 ≥ ${th.floor}`); }
  }
  const baseMoods = moodOf(addDays(thisMonday, -56), addDays(thisMonday, -1));
  const base = baseMoods.length >= 28 ? { mean: mean(baseMoods), std: std(baseMoods), days: baseMoods.length } : null;
  if (base && now.moodDays >= 4 && now.mood !== null && now.backlog >= 1) {
    const gap = Math.max(0.5, base.std);
    if (base.mean - now.mood >= gap - EPS) { triggered = true; causes.push("mood"); reasons.push(`心情偏低：本周均值 ${now.mood.toFixed(2)}，比基线 ${base.mean.toFixed(2)} 低 ${(base.mean - now.mood).toFixed(2)} ≥ ${gap.toFixed(2)}，积压 ${now.backlog} ≥ 1`); }
  }

  const from = series[0].monday, inWindow = (d: string | null) => d !== null && d.length === 10 && d >= from && d <= today;
  const hasData = series.some((w) => w.mood !== null || w.backlog > 0)
    || inp.actions.some((a) => inWindow(a.due) || inWindow(a.doneOn))
    || inp.routines.some((r) => { const added = inp.records.get(r.name)?.added; return !r.habit && !r.weekdays && !!added && added <= today; });

  const log = parseLoadLog(inp.log);
  const muted = log.get(isoWeek(addDays(thisMonday, -7)))?.useful === false;
  return { week: now.week, now, base, triggered, reasons, causes, ask: triggered && !muted, muted: triggered && muted, series, hasData };
}

const f2 = (n: number) => n.toFixed(2);
export function renderLoad(r: LoadReport): string {
  const out = [`减负（${r.week}）`];
  out.push(`本周积压：${r.now.backlog}（逾期行动 ${r.now.actions}、漏做提醒 ${r.now.reminders}）`);
  out.push(r.base ? `心情基线：${f2(r.base.mean)}（前 8 周 ${r.base.days} 天，标准差 ${f2(r.base.std)}）` : "心情基线：记录不足，不判断");
  out.push(r.now.mood !== null ? `本周心情：${f2(r.now.mood)}（${r.now.moodDays} 天）` : "本周心情：没有记录");
  out.push(`触发：${r.triggered ? "是" : "否"}${r.reasons.length ? `（${r.reasons.join("；")}）` : ""}`);
  out.push(`追问：${r.ask ? "问" : r.muted ? "不问（上周选了「没用」）" : "不问"}`);
  out.push("最近 8 周：");
  for (const w of r.series) out.push(`- ${w.week}：${w.recorded ? `积压 ${w.backlog}（行动 ${w.actions}、提醒 ${w.reminders}）` : "积压 无记录"}，心情 ${w.mood !== null ? `${f2(w.mood)}（${w.moodDays} 天）` : "无记录"}`);
  return out.join("\n");
}
