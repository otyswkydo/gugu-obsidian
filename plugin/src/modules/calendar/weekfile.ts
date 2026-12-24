// 整理/21 日程/YYYY-Www.md：一周一个文件，只有 ## 日历：插件从苹果日历导出的只读快照（每天更新，给 AI 看用户哪天有事）。
// 不再有时间块（2026-11-15 工作台改版）：要排的事用行动上的 ⏳ 日期，日历卡片里拖到别的天就是改 ⏳。
// 旧文件里留着的「## 时间块」一节原样不动。
import { P } from "../../paths";
import { weekday, weekDays, slashDate } from "../../day";
import { coversDay, eventDays, isMultiDay } from "./span";

const SCHEDULE_DIR = P.schedule;
export interface CalLine {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendar: string;
}

export const weekPath = (week: string) => `${SCHEDULE_DIR}/${week}.md`;

const CAL_NOTE = "<!-- 插件从苹果日历导出的只读快照，每天更新；不要手改 -->";
function calLine(e: CalLine) {
  const d = e.start.slice(0, 10);
  if (isMultiDay(e)) {
    const { first, last } = eventDays(e);
    const end = e.end.slice(0, 10) === last ? e.end.slice(11) : "24:00";
    const when = e.allDay ? "全天" : `${e.start.slice(11)}–${end}`;
    return `- ${slashDate(first)} ${weekday(first)} – ${slashDate(last)} ${weekday(last)} ${when} ${e.title}（${e.calendar}）`;
  }
  const when = e.allDay ? "全天" : `${e.start.slice(11)}–${e.end.slice(0, 10) === d ? e.end.slice(11) : e.end.replace("T", " ").slice(5)}`;
  return `- ${d.slice(5)} ${weekday(d)} ${when} ${e.title}（${e.calendar}）`;
}

/** 写入（或更新）这一周的日历快照：只换 ## 日历 那一节；文件不存在就新建 */
export function renderCalendarSection(text: string | null, week: string, events: CalLine[]): string {
  const days = weekDays(week);
  const lines = events.filter((e) => days.some((day) => coversDay(e, day))).map(calLine);
  const section = ["## 日历", CAL_NOTE, ...(lines.length ? lines : ["（这一周日历上没有事）"]), ""];
  if (text === null) {
    const [a, b] = [days[0], days[6]];
    return [
      "---", "类型: 日程", `周: ${week}`, `起止: ${a} ～ ${b}`, "---",
      `# ${week.slice(0, 4)} 年第 ${+week.slice(6)} 周（${slashDate(a)} – ${slashDate(b)}）`, "",
      ...section,
    ].join("\n");
  }
  const all = text.split("\n");
  const s = all.findIndex((l) => /^##\s+日历\s*$/.test(l));
  if (s < 0) return text.replace(/\n*$/, "\n\n") + section.join("\n");
  let e = all.findIndex((l, i) => i > s && /^##\s+/.test(l));
  if (e < 0) e = all.length;
  all.splice(s, e - s, ...section);
  return all.join("\n");
}
