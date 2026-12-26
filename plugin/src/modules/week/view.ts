// 复盘页的画图和分组（#126，纯函数）：调整的色调、最近 8 周图的坐标和悬浮说明、历次报告按季度分组。
import { type LoadReport, type LoadWeek } from "./load";
import { quarterOf } from "./quarter";
import type { AdjustKind } from "./report";
import { addDays, mondayOf } from "../../day";

/** 调整五类的标签色：开始 = 绿，停止 = 红，继续 = 蓝，放下 / 交给别人 = 灰 */
export const ADJUST_TONE: Record<AdjustKind, string> = { start: "is-go", stop: "is-stop", keep: "is-keep", drop: "is-neutral", hand: "is-neutral" };

/** 图的坐标。viewBox 320 × 123，对齐原型 */
export const CHART = { W: 320, H: 123, start: 22, end: 294, base: 97, extent: 77 } as const;
/** 纵轴上限：至少 8，且装得下减负提醒线（冷启动阈值，读自减负记录.md 的属性）和最高的柱；取 4 的倍数，五个刻度都是整数、间隔一样 */
const top = (series: LoadWeek[], line: number) => Math.ceil(Math.max(8, line, ...series.map((w) => w.backlog)) / 4) * 4;
export const weekX = (i: number) => 42 + i * 33;
export const backlogY = (n: number, max: number) => CHART.base - (n / max) * CHART.extent;
export const moodY = (n: number) => CHART.base - ((n - 1) / 4) * CHART.extent;
export const chartMax = top;

/** 心情折线：没记的周断开，单点不画线 */
export function moodSegments(series: LoadWeek[]): string[][] {
  const groups: string[][] = [[]];
  series.forEach((w, i) => {
    if (w.mood === null) groups.push([]);
    else groups[groups.length - 1].push(`${weekX(i)},${moodY(w.mood)}`);
  });
  return groups.filter((g) => g.length > 1);
}

/** 「11月3日–9日」「10月27日–11月2日」 */
export function weekRange(monday: string): string {
  const end = addDays(monday, 6), m = (d: string) => +d.slice(5, 7), d = (x: string) => +x.slice(8, 10);
  return `${m(monday)}月${d(monday)}日–${m(monday) === m(end) ? "" : `${m(end)}月`}${d(end)}日`;
}

/** 悬浮说明，每行一句：周号和日期、积压分项、平均心情、超线的周提醒减负 */
export function weekTip(w: LoadWeek): string[] {
  const lines = [`${w.week.replace(/^\d{4}-/, "")}　${weekRange(w.monday)}`];
  if (!w.recorded) lines.push("没有积压记录");
  else if (!w.backlog) lines.push("没有积压");
  else lines.push(`积压 ${w.backlog}：${[w.actions ? `逾期行动 ${w.actions}` : "", w.reminders ? `漏做提醒 ${w.reminders}` : ""].filter(Boolean).join("，")}`);
  if (w.mood !== null) lines.push(`平均心情 ${w.mood.toFixed(1)}`);
  return lines;
}

/** 图下面那句：为什么说这周偏重。柱子没过提醒线也会触发（近 8 周最高、心情偏低），图上看不出，所以写明原因 */
export function loadNote(r: Pick<LoadReport, "now" | "causes" | "ask">): string {
  const say = {
    cold: `积压 ${r.now.backlog} 件，到了提醒线`,
    top: `积压 ${r.now.backlog} 件，是近 8 周最高`,
    mood: "这周心情比平时低",
  };
  // 原因本身带逗号：有两条时用分号隔开
  return [...r.causes.map((c) => say[c]), ...(r.ask ? ["每周回顾会问要不要减负"] : [])].join(r.causes.length > 1 ? "；" : "，");
}

export const overLine = (w: LoadWeek, line: number) => w.recorded && w.backlog > line;

export interface HistoryGroup { quarter: string; quarterReport: boolean; weeks: string[] }

/** 历次报告：按季度分组（新 → 旧），每组有季报（如果有）和这一季的周报 */
export function historyGroups(weeks: string[], quarters: string[]): HistoryGroup[] {
  const by = new Map<string, HistoryGroup>();
  const get = (q: string) => by.get(q) ?? (by.set(q, { quarter: q, quarterReport: false, weeks: [] }), by.get(q)!);
  for (const q of quarters) get(q).quarterReport = true;
  for (const w of weeks) get(quarterOf(mondayOf(w))).weeks.push(w);
  for (const g of by.values()) g.weeks.sort().reverse();
  return [...by.values()].sort((a, b) => b.quarter.localeCompare(a.quarter));
}
