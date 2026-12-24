import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { ReadFile } from "./io";
import { F, P } from "../paths";
import { parseTable, periodStats, projectPeriodCounts } from "../modules/routines/engine";
import { linkedProjectsSync } from "../modules/routines/projects";
import { beat, cardStepDays, stepAverages, topicGap } from "../flow/stats";
import { cardFace } from "../flow/board";
import { flowCards, parseFlow, parseTransitions, poolStep } from "../flow/flowfile";
import { parseProject } from "../modules/projects/projfile";
import { LOAD_LOG_PATH, collectLoad, collectRoutineRecords, loadLogRows, renderLoad } from "../modules/week/load";
import { confirmedReportWeek, isIsoWeek, reviewCycle, reviewCycleFor, reviewEnd } from "../modules/week/cycle";
import { isQuarter, quarterOf, quarterRange } from "../modules/week/quarter";
import { REPORT_DIR } from "../modules/week/report";
import { addDays, diffDays, isDate, mondayOf } from "../day";
import { parseFrontmatter, unquote } from "../frontmatter";
import { lastAdjustmentsSection, quarterExtraSections, readFlowMeta, weeklyExtraSections } from "./reviewData";

function fileNames(root: string, dir: string, accepts: (name: string) => boolean): string[] {
  try {
    return readdirSync(join(root, dir), { withFileTypes: true })
      .filter((entry) => entry.isFile() && accepts(entry.name)).map((entry) => entry.name).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

function monthFiles(root: string, read: ReadFile, folder: string): string[] {
  return fileNames(root, folder, (name) => /^\d{4}-\d{2}\.md$/.test(name)).map((name) => read(`${folder}/${name}`) ?? "");
}

/** 例行和完成记录；shown = 挂了项目的只留项目在做的（和主页一样，#179），记录按整张表建 */
function routineRecords(root: string, read: ReadFile, today: string, table: string) {
  const folders = new Set([...fileDirs(root, P.projects), ...fileDirs(root, `${P.projects}/归档`)]);
  const routines = parseTable(table, folders).routines;
  const projects = linkedProjectsSync(routines, read);
  return collectRoutineRecords(routines, projects, monthFiles(root, read, P.routineRecords), read(F.routineJoins), today);
}

function fileDirs(root: string, dir: string): string[] {
  try {
    return readdirSync(join(root, dir), { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name);
  } catch {
    return [];
  }
}

export function routinesOutput(root: string, read: ReadFile, today: string, days: number, table = read(F.routineTable)): string {
  if (!Number.isInteger(days) || days < 1) throw new Error("--days 必须是正整数");
  if (table === null) throw new Error("找不到例行表.md");
  const { shown, records: rec } = routineRecords(root, read, today, table);
  const s = periodStats(shown, rec, today, days), start = addDays(today, 1 - days);
  return [`${start}–${today}（完成/到期）`, `稳：${s.steady.join("、") || "无"}`, `拖：${s.late.join("、") || "无"}`, `从没做过：${s.never.join("、") || "无"}`, ...(s.habits.length ? [`习惯（打卡天数）：${s.habits.join("、")}`] : [])].join("\n");
}

/** 每周回顾项目行用：项目名 → 挂它的例行这段时间的次数 */
function projectRoutines(root: string, read: ReadFile, from: string, today: string) {
  const { routines, records } = routineRecords(root, read, today, read(F.routineTable) ?? "");
  return projectPeriodCounts(routines, records, today, diffDays(today, from) + 1);
}

export function loadOutput(root: string, read: ReadFile, today: string): string {
  const doing = fileDirs(root, P.projects).filter((name) => name !== "归档").flatMap((name) => {
    const text = read(`${P.projects}/${name}/项目.md`);
    const project = text === null ? null : parseProject(text);
    return project?.status === "在做" ? [project] : [];
  });
  const { shown: routines, records } = routineRecords(root, read, today, read(F.routineTable) ?? "");
  const checkins = monthFiles(root, read, P.checkin);
  return renderLoad(collectLoad(doing, checkins, { routines, records, log: read(LOAD_LOG_PATH), today }));
}

export function flowOutput(root: string, read: ReadFile, today: string, heading = "##"): string {
  const dir = join(root, P.flows); const output: string[] = [];
  let names: string[] = []; try { names = readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name).sort(); } catch {} // 还没有流程台文件夹
  for (const name of names) {
    const text = read(`${P.flows}/${name}/流程.md`); if (text === null) continue;
    const flow = parseFlow(text, name); if (!flow) continue;
    const trans = parseTransitions(read(`${P.flows}/${name}/流转.md`)), avg = stepAverages(flow, trans, today), b = beat(flow, trans, today), gap = topicGap(flow, trans, today);
    const lines = [`${heading} ${name}`];
    const pool = poolStep(flow);
    const files = (() => { try { return readdirSync(join(root, P.flows, name), { withFileTypes: true }).filter((x) => x.isDirectory()).flatMap((x) => { const path = `${P.flows}/${name}/${x.name}/${x.name}.md`, text = read(path); return text === null ? [] : [{ path, fm: parseFrontmatter(text).fm }]; }); } catch { return []; } })();
    const cards = flowCards(flow, files);
    // 卡住：同看板卡面（写了节拍才算；池子、搁置的不算）
    const fmOf = new Map(files.map((f) => [f.path, f.fm]));
    const stuck = cards.flatMap((c) => {
      const step = c.step || flow.steps[0].name;
      const face = cardFace(flow, { key: c.path, name: c.name, step, nav: { path: c.path, fm: fmOf.get(c.path) ?? {}, text: "" } }, trans, today);
      return face.stuck ? [`${c.name}（${step}，${face.when}）`] : [];
    });
    if (stuck.length) lines.push(`- 卡住：${stuck.join("、")}`);
    if (avg.length) lines.push(`- 平均停留：${avg.map((x) => `${x.step} ${x.avg.toFixed(1)} 天`).join("、")}`);
    let bufferHint: string | null = null;
    if (pool !== null && flow.steps[0].buffer !== null) {
      // 池子里的卡（旧卡没写 步骤: 也算在池子），评估是可做的
      const n = cards.filter((x) => (!x.step || x.step === pool) && x.assess === "可做").length, need = flow.steps[0].buffer;
      lines.push(`- 缓冲：可做 ${n} / ${need}`);
      if (n < need) bufferHint = `- 提示：「${pool}」里可做的 ${n} 张，少于缓冲 ${need} 张：评估一张`;
    }
    if (flow.beat) lines.push(`- 节拍：每 ${flow.beat} 天一篇，${b.dueIn === null ? "还没有产出，算不出下次" : b.dueIn >= 0 ? `离下次还有 ${b.dueIn} 天` : `已经超过 ${-b.dueIn} 天`}`);
    if (flow.beat === null) lines.push("- 节拍不固定");
    if (gap?.slow) lines.push(`- 提示：${gap.open ? `上次归档后 ${gap.days} 天还没选中下一个` : `上次归档后隔了 ${gap.days} 天才选中下一个`}，超过节拍 ${flow.beat} 天`);
    if (bufferHint) lines.push(bufferHint);
    output.push(lines.join("\n"));
  }
  return output.join("\n");
}

export function cardFlowOutput(read: ReadFile, flowName: string, cardName: string, today: string): string {
  const { pool, trans } = readFlowMeta(read, flowName);
  const list = cardStepDays(cardName, trans, today, pool);
  const head = `## ${flowName} / ${cardName}`;
  if (!list.length) return `${head}\n- 无流转记录`;
  const detail = list.map((s) => `${s.step} ${s.days} 天${s.ongoing ? "（进行中）" : ""}`).join("、");
  return `${head}\n- 各步停留：${detail}`;
}

export function reviewOutput(root: string, read: ReadFile, today: string, quarter?: string, targetWeek?: string): string {
  function sections(period: string[], start: string, end: string, load: string[], extra: string[]): string {
    const routines = routinesOutput(root, read, end, diffDays(end, start) + 1, read(F.routineTable) ?? "");
    return [
      ...period,
      "",
      "## 例行",
      routines,
      "",
      "## 流程台",
      flowOutput(root, read, today, "###") || "没有",
      "",
      ...load,
      "",
      ...extra,
    ].join("\n");
  }

  if (quarter !== undefined && targetWeek !== undefined) {
    throw new Error("--quarter 和 --week 不能同时指定");
  }
  if (quarter !== undefined) {
    if (!isQuarter(quarter)) throw new Error("--quarter 请用 YYYY-Qn（Q1–Q4）");
    if (!isDate(today)) throw new Error("--today 请用有效的 YYYY-MM-DD");
    const { start, end } = quarterRange(quarter);
    const log = read(LOAD_LOG_PATH);
    // ISO 周按周四归入季度，跨季度的一周只计算一次。
    const rows = loadLogRows(log).filter(({ week }) => quarterOf(addDays(mondayOf(week), 3)) === quarter);
    const perWeek = new Map(rows.map(({ week, triggered }) => [week, triggered]));
    const triggered = [...perWeek.values()].filter(Boolean).length;
    const retained = new Set(rows.map(({ line }) => line));
    const original = (log ?? "").split(/\r?\n/).filter(
      (line) => retained.has(line) || new RegExp(`^\\s*[-*]\\s*${quarter}\\s*[:：]`).test(line),
    );
    return sections(["## 周期", `周期：${quarter}`, `覆盖：${start} 至 ${end}`], start, end, [
      "## 减负记录",
      ...original,
      `触发 ${triggered} 周 / 未触发 ${perWeek.size - triggered} 周`,
    ], quarterExtraSections(root, read, start, end));
  }
  if (!isDate(today)) throw new Error("--today 请用有效的 YYYY-MM-DD");
  if (targetWeek !== undefined && !isIsoWeek(targetWeek)) {
    throw new Error("--week 请用有效的 YYYY-Www");
  }
  const confirmed: string[] = [];
  const confirmedDates: string[] = [];
  for (const name of fileNames(root, REPORT_DIR, (n) => /^\d{4}-W\d{2}\.md$/.test(n))) {
    const text = read(`${REPORT_DIR}/${name}`);
    const week = confirmedReportWeek(name, text);
    if (!week || text === null) continue;
    confirmed.push(week);
    const { fm } = parseFrontmatter(text);
    // 有回顾日期用实际日期；只写覆盖范围的用末日，两者都没写按周日归月。
    const date = unquote(fm["日期"] ?? "");
    const covEnd = unquote(fm["覆盖"] ?? "").split(" 至 ")[1] ?? "";
    confirmedDates.push(isDate(date) ? date : isDate(covEnd) ? covEnd : addDays(mondayOf(week), 6));
  }
  const { week, from, missed } = targetWeek ? reviewCycleFor(targetWeek, confirmed) : reviewCycle(today, confirmed);
  const end = targetWeek ? reviewEnd(week, today) : today;
  const firstThisMonth = !confirmedDates.some((d) => d.slice(0, 7) === end.slice(0, 7));
  return sections([
    "## 周期",
    `周期：${week}`,
    `覆盖：${from} 至 ${end}`,
    `漏掉的周：${missed.join("、") || "无"}`,
    `本月首次回顾：${firstThisMonth ? "是" : "否"}`,
    "",
    "## 上周定的调整",
    lastAdjustmentsSection(root, read, week),
  ], from, end, ["## 减负", loadOutput(root, read, end)], weeklyExtraSections(root, read, from, end, projectRoutines(root, read, from, end), today));
}
