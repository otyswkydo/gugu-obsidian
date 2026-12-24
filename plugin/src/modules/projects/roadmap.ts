// 路线图和经历卡的时间轴数据（参考 Linear、Notion 的 timeline）：横轴按天（没有季视图），月份只是表头分段，每个项目一行，阶段色块，今天一条竖线。
import { colorOf, currentStage, dueShort, isOverdue, type Project } from "./projfile";
import { diffDays } from "../../day";

interface Bar {
  name: string;
  /** 距起点第几天（包含） */
  from: number;
  to: number;
  current: boolean;
  done: boolean;
  /** 时间重叠的阶段分层摆：第几层 */
  lane: number;
  /** 悬停显示：「2026-12-03～2027-01-10」 */
  range: string;
  /** 这一阶段的行动勾了几个：「3/7」；没有行动 = null */
  progress: string | null;
  /** 悬停另写的说明（经历卡用）；没有就用 名字、起止、进度 */
  tip?: string;
  /** 点这一块打开的文件（经历卡：一块一段经历）；没有就打开这一行的文件 */
  path?: string;
  /** 这一块自己的颜色（经历卡：领域）；没有就用这一行的 */
  color?: string;
  /** color 不是设好的领域（没有 --lh-c-<名> 变量）时退回的色板颜色（经历卡按领域依次分配） */
  tint?: string;
}
interface Row {
  path: string;
  title: string;
  color: string;
  status: string | null;
  bars: Bar[];
  /** 这一行有几层 */
  lanes: number;
  /** 截止日：画成一面小旗；day 是截止那天（只写到月 = 月底），late = 过了还没做完 */
  due: { day: number; label: string; late: boolean } | null;
}
export interface MonthCol {
  key: string;
  /** 这个月第一天距起点的天数 */
  at: number;
  days: number;
}
// 没有可用的日号时沿用每月 1 号，保留 YYYY-MM 的写法。
const withDay = (d: string) => (+d.slice(8, 10) ? d : `${d.slice(0, 7)}-01`);
const addMonth = (m: string, n: number) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 7);
const monthDays = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();

/** 时间轴上的一行：项目（路线图）或一段经历（经历卡）；stages 是这一行的色块，起止写 YYYY-MM-DD 或 YYYY-MM */
export interface TimelineRow {
  path: string;
  title: string;
  color: string;
  status: string | null;
  stages: { name: string; from: string; to: string; done: boolean; current: boolean; progress: string | null; tip?: string; path?: string; color?: string; tint?: string }[];
  /** 截止日 YYYY-MM-DD 或 YYYY-MM；做完了的不算逾期 */
  due?: string | null;
}

/** 按月分段的时间轴：起点是最早那个月的 1 号，终点是最晚那个月的月底（至少排到今天后 4 个月）；重叠的色块分层摆 */
export function timeline(input: TimelineRow[], today: string) {
  const now = today.slice(0, 7);
  const stages = input.flatMap((r) => r.stages);
  const stageStart = [now, ...stages.map((s) => s.from.slice(0, 7))].sort()[0];
  const dueMonths = input.flatMap((r) => r.due ? [r.due.slice(0, 7)] : []);
  const first = [stageStart, ...dueMonths].sort()[0];
  const last = [now, addMonth(stageStart, 4), ...stages.map((s) => s.to.slice(0, 7)), ...dueMonths].sort().pop()!;
  const start = `${first}-01`;
  const startDay = withDay(start);
  const months: MonthCol[] = [];
  for (let m = first, at = 0; m <= last; m = addMonth(m, 1)) {
    months.push({ key: m, at, days: monthDays(m) });
    at += monthDays(m);
  }
  const rows: Row[] = input.map(({ path, title, color, status, stages, due }) => {
    // 每一层记下最后一个色块结束在哪天；能接上就放进去，接不上就开新的一层
    const ends: number[] = [];
    const bars = stages.map((s) => {
      const from = diffDays(withDay(s.from), startDay);
      const to = diffDays(withDay(s.to), startDay);
      let lane = ends.findIndex((e) => e < from);
      if (lane < 0) lane = ends.length;
      ends[lane] = to;
      return { name: s.name, from, to, current: s.current, done: s.done, lane, range: `${s.from}～${s.to}`, progress: s.progress, tip: s.tip, path: s.path, color: s.color, tint: s.tint };
    });
    // 只写到月的截止日算那个月最后一天
    const dueDay = due?.length === 7 ? `${due}-${String(monthDays(due)).padStart(2, "0")}` : due;
    const dueMark = due && dueDay ? { day: diffDays(dueDay, startDay), label: `${dueShort(due)} 截止`, late: status !== "完成" && status !== "放弃" && isOverdue(due, today) } : null;
    return { path, title, color, status, bars, lanes: Math.max(1, ends.length), due: dueMark };
  });
  const days = months.reduce((n, m) => n + m.days, 0);
  return { start, days, months, rows, today: diffDays(withDay(today), startDay) };
}
export type Timeline = ReturnType<typeof timeline>;

export function roadmap(projects: { path: string; project: Project }[], today: string) {
  return timeline(projects.map(({ path, project }) => {
    const cur = currentStage(project);
    return {
      path, title: project.title, color: colorOf(project), status: project.status, due: project.due,
      stages: project.stages.map((s) => {
        const done = s.actions.filter((a) => a.done).length;
        // 只有在做的项目，当前阶段才算「正在进行」（排队的还没开始）
        return { name: s.name, from: s.from, to: s.to, done: s.done, current: s === cur && project.status === "在做", progress: s.actions.length ? `${done}/${s.actions.length}` : null };
      }),
    };
  }), today);
}

/** 每月同宽，月内保留日期比例。结束位置可传最后一天后的边界。 */
export function monthOffset(months: MonthCol[], day: number): number {
  const index = months.findIndex((m) => day < m.at + m.days);
  if (index < 0) return months.length;
  const month = months[index];
  return index + (day - month.at) / month.days;
}
