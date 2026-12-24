// 自动回顾的本地数据门槛判断（ADR-0018）：不调用 AI、只读库判断周期内数据是否够出题。
import { addDays, isDate, mondayOf } from "../../day";
import { isIndex } from "../../files";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { F, P } from "../../paths";
import type { Store } from "../../store";
import { parseCheckin } from "../checkin/log";
import { clueQuestions } from "../direction/openq";
import { logPath } from "../projects/logfile";
import { isOverdue } from "../projects/projfile";
import { ProjectService } from "../projects/service";
import { parseTable } from "../routines/engine";
import { linkedProjects } from "../routines/projects";
import { WEEK_FILE } from "./autoReviewState";
import { confirmedReportWeek } from "./cycle";
import { LOAD_LOG_PATH, collectLoad, collectRoutineRecords, parseLoadThresholds } from "./load";
import { quarterOf, quarterRange } from "./quarter";
import { REPORT_DIR } from "./report";

const DIARY_FILE = /(?:^|\/)(\d{4}-\d{2}-\d{2})\.md$/;
const INBOX_DATE = /^(\d{4}-\d{2}-\d{2})\b/;
const LOG_DATE = /^\s*[-*]\s*(\d{4}-\d{2}-\d{2})(?:\b|[^\d])/;

function bodyNonEmpty(text: string): boolean {
  const { end } = parseFrontmatter(text);
  return text.split(/\r?\n/).slice(end).some((line) => line.trim().length > 0);
}

function hasLogLineInRange(text: string | null, from: string, to: string): boolean {
  if (text === null) return false;
  for (const line of text.split(/\r?\n/)) {
    const m = LOG_DATE.exec(line);
    if (m && m[1] >= from && m[1] <= to) return true;
  }
  return false;
}

function hasNewQaAnswer(text: string, from: string, to: string): boolean {
  const norm = text.replace(/\r/g, "");
  const headings = [...norm.matchAll(/^##[ \t]+(\d{4}-\d{2}-\d{2})(?:[ \t]+\^([A-Za-z0-9_-]+))?[ \t]*$/gm)];
  for (let i = 0; i < headings.length; i++) {
    const m = headings[i];
    const date = m[1];
    if (date < from || date > to) continue;
    const start = (m.index ?? 0) + m[0].length;
    const end = headings[i + 1]?.index ?? norm.length;
    for (const line of norm.slice(start, end).split("\n")) {
      const t = line.trim();
      if (t && !t.startsWith(">")) return true;
    }
  }
  return false;
}

export interface ConfirmedWeekInfo {
  week: string;
  reviewed: string;
}

export async function readConfirmedWeeks(store: Store): Promise<{ confirmed: ConfirmedWeekInfo[]; drafts: string[] }> {
  const confirmed: ConfirmedWeekInfo[] = [];
  const drafts: string[] = [];
  for (const name of await store.list(REPORT_DIR)) {
    const m = WEEK_FILE.exec(name);
    if (!m) continue;
    const text = await store.read(`${REPORT_DIR}/${name}`);
    if (text === null) continue;
    const w = confirmedReportWeek(name, text);
    if (w) {
      const { fm } = parseFrontmatter(text);
      const date = unquote(fm["日期"] ?? "");
      const end = unquote(fm["覆盖"] ?? "").split(" 至 ")[1] ?? "";
      const reviewed = isDate(date) ? date : isDate(end) ? end : addDays(mondayOf(w), 6);
      confirmed.push({ week: w, reviewed });
    } else if (/^状态[:：]\s*草稿\s*$/m.test(text.split(/\n---/)[0])) {
      drafts.push(m[1]);
    }
  }
  confirmed.sort((a, b) => a.week.localeCompare(b.week));
  drafts.sort();
  return { confirmed, drafts };
}

/** 每周数据门槛（覆盖范围 [from, end] 内命中任一条才出题） */
export async function hasWeeklyData(
  store: Store,
  from: string,
  end: string,
  confirmed?: ConfirmedWeekInfo[],
): Promise<boolean> {
  const confirmedList = confirmed ?? (await readConfirmedWeeks(store)).confirmed;
  // 5) 本月第一次回顾（已有过确认周报且本月还没有确认过周报）
  if (confirmedList.length > 0 && !confirmedList.some((c) => c.reviewed.slice(0, 7) === end.slice(0, 7))) {
    return true;
  }

  // 1) 有逾期行动或积压过提醒线 + 2) 在做项目有日志行或做完了行动/阶段
  const read = (p: string) => store.read(p).catch(() => null);
  const { doing, done: doneProjects } = await new ProjectService(store).load();
  for (const { path, project } of doing) {
    for (const s of project.stages) {
      if (s.done && s.to >= from && s.to <= end) return true;
      for (const a of s.actions) {
        if (!a.done && isOverdue(a.due, end)) return true;
        if (a.done && a.doneOn && a.doneOn >= from && a.doneOn <= end) return true;
      }
    }
    if (hasLogLineInRange(await read(logPath(path)), from, end)) return true;
  }
  for (const { path } of doneProjects) {
    const text = await read(path);
    if (text !== null) {
      const completed = unquote(parseFrontmatter(text).fm["完成"] ?? "");
      if (isDate(completed) && completed >= from && completed <= end) return true;
    }
  }

  const readMonths = async (dir: string) => {
    const names = (await store.list(dir)).filter((n) => /^\d{4}-\d{2}\.md$/.test(n)).sort();
    return Promise.all(names.map(async (n) => (await read(`${dir}/${n}`)) ?? ""));
  };
  const [checkinTexts, routineMonths, routineTable, routineJoins, loadLog] = await Promise.all([
    readMonths(P.checkin),
    readMonths(P.routineRecords),
    read(F.routineTable),
    read(F.routineJoins),
    read(LOAD_LOG_PATH),
  ]);
  const routines = parseTable(routineTable ?? "").routines;
  const linked = await linkedProjects(routines, read);
  const { shown, records } = collectRoutineRecords(routines, linked, routineMonths, routineJoins, end);
  const load = collectLoad(doing.map((d) => d.project), checkinTexts, { routines: shown, records, log: loadLog, today: end });
  if (load.triggered || load.now.backlog >= parseLoadThresholds(loadLog).cold) return true;

  // 3) 有例行打卡记录，或日记、记一笔、心情签到合计 ≥ 2 天
  for (const rec of records.values()) {
    for (const d of rec.dates) {
      if (d >= from && d <= end) return true;
    }
  }

  const activityDays = new Set<string>();
  for (const text of checkinTexts) {
    for (const [date, vals] of parseCheckin(text).days) {
      if (date >= from && date <= end && vals.has("心情")) activityDays.add(date);
    }
  }
  const all = store.allPaths();
  for (const p of all) {
    if (p.startsWith(`${P.diary}/`)) {
      const m = DIARY_FILE.exec(p);
      if (m && m[1] >= from && m[1] <= end && !activityDays.has(m[1])) {
        const text = await read(p);
        if (text !== null && bodyNonEmpty(text)) activityDays.add(m[1]);
      }
    } else if (p.startsWith(`${P.inbox}/`) && p.endsWith(".md")) {
      const name = p.slice(P.inbox.length + 1);
      if (!name.includes("/")) {
        const m = INBOX_DATE.exec(name);
        if (m && m[1] >= from && m[1] <= end) activityDays.add(m[1]);
      }
    }
    if (activityDays.size >= 2) return true;
  }

  // 4) 待复盘流程卡、新增问答、开放问题线索
  if ((await clueQuestions(store, from, end)).length > 0) return true;

  for (const p of all) {
    if (p.startsWith(`${P.flows}/`) && p.includes("/归档/") && p.endsWith(".md")) {
      const rel = p.slice(P.flows.length + 1);
      const parts = rel.split("/");
      // <流程名>/归档/<卡文件夹>/<卡名>.md
      if (parts.length === 4 && parts[1] === "归档") {
        const text = await read(p);
        if (text !== null && !unquote(parseFrontmatter(text).fm["复盘"] ?? "")) return true;
      }
    } else if (p.startsWith(`${P.qa}/`) && p.endsWith(".md") && !isIndex(p)) {
      const rel = p.slice(P.qa.length + 1);
      if (!rel.split("/").some((seg) => seg === "归档" || seg.startsWith("."))) {
        const text = await read(p);
        if (text !== null && hasNewQaAnswer(text, from, end)) return true;
      }
    }
  }

  return false;
}

/** 季度数据门槛：整季有确认周报、项目日志、日记任一条即过；三者都没有才跳过 */
export async function hasQuarterData(store: Store, quarter: string): Promise<boolean> {
  const { start, end } = quarterRange(quarter);
  const { confirmed } = await readConfirmedWeeks(store);
  if (confirmed.some(({ week }) => quarterOf(addDays(mondayOf(week), 3)) === quarter)) return true;

  const read = (p: string) => store.read(p).catch(() => null);
  for (const p of store.allPaths()) {
    if (p.startsWith(`${P.projects}/`) && p.endsWith("/日志.md")) {
      if (hasLogLineInRange(await read(p), start, end)) return true;
    } else if (p.startsWith(`${P.diary}/`)) {
      const m = DIARY_FILE.exec(p);
      if (m && m[1] >= start && m[1] <= end) {
        const text = await read(p);
        if (text !== null && bodyNonEmpty(text)) return true;
      }
    }
  }
  return false;
}
