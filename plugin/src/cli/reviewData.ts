// 每周 / 季度回顾统计的明细数据（src/cli/stats.ts review 用）：复用各模块现有 parser，只列路径、数字和必要原文行。
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { addDays, isDate, isoWeek, weekDays, weekSerial, weekStart } from "../day";
import { isIndex } from "../files";
import { parseFrontmatter, unquote } from "../frontmatter";
import { archivedCards } from "../flow/board";
import { recordEmpty } from "../flow/card";
import { parseFlow, parseTransitions, poolStep } from "../flow/flowfile";
import { cardStepDays } from "../flow/stats";
import { shownDomains } from "../domains";
import { parseCheckin } from "../modules/checkin/log";
import { parseOpenQ } from "../modules/direction/openq";
import { parsePortrait, weeklyFollowups } from "../modules/direction/portrait";
import { DEEPEN, isItemLine, parseStart } from "../modules/onboarding/progress";
import { logPath } from "../modules/projects/logfile";
import { currentStage, projectProgress, isOverdue, parseProject, type Project } from "../modules/projects/projfile";
import { parseTodos } from "../modules/todo/todofile";
import { confirmedReportWeek } from "../modules/week/cycle";
import { REPORT_DIR } from "../modules/week/report";
import { F, P } from "../paths";

export type ReadRel = (rel: string) => string | null;

function listEntries(root: string, dir: string, wantDir: boolean): string[] {
  try {
    return readdirSync(join(root, dir), { withFileTypes: true })
      .filter((e) => (wantDir ? e.isDirectory() : e.isFile()))
      .map((e) => e.name)
      .sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

interface ProjectEntry {
  name: string;
  path: string;
  archived: boolean;
  project: Project;
  completed: string;
  course: string;
}

function loadProjects(root: string, read: ReadRel): ProjectEntry[] {
  const out: ProjectEntry[] = [];
  const collect = (base: string, archived: boolean) => {
    for (const sub of listEntries(root, base, true)) {
      if (!archived && sub === "归档") continue;
      const path = `${base}/${sub}/项目.md`;
      const text = read(path);
      if (text === null) continue;
      const { fm } = parseFrontmatter(text);
      out.push({
        name: sub,
        path,
        archived,
        project: parseProject(text),
        completed: unquote(fm["完成"] ?? ""),
        course: unquote(fm["课程"] ?? ""),
      });
    }
  };
  collect(P.projects, false);
  collect(`${P.projects}/归档`, true);
  return out;
}

function countLogLines(logText: string | null, from: string, to: string): number | null {
  if (logText === null) return null;
  let n = 0;
  for (const line of logText.split(/\r?\n/)) {
    const m = /^\s*[-*]\s*(\d{4}-\d{2}-\d{2})(?:\b|[^\d])/.exec(line);
    if (m && m[1] >= from && m[1] <= to) n++;
  }
  return n;
}

export interface DiaryItem {
  date: string;
  kind: "开心" | "困扰" | "其他";
  id: string | null;
  text: string;
}

function parseDiaryFile(date: string, text: string): DiaryItem[] {
  const { end } = parseFrontmatter(text);
  const lines = text.split(/\r?\n/).slice(end);
  const items: DiaryItem[] = [];
  let cur: { kind: DiaryItem["kind"]; parts: string[] } | null = null;
  let sawBlank = false;
  const flush = () => {
    if (!cur) return;
    const raw = cur.parts.join(" ").trim();
    const idMatch = /(?:^|\s+)\^([A-Za-z0-9_-]+)\s*$/.exec(raw);
    const id = idMatch ? idMatch[1] : null;
    const cleaned = (idMatch ? raw.slice(0, idMatch.index) : raw).trim();
    if (cleaned) items.push({ date, kind: cur.kind, id, text: cleaned });
    cur = null;
    sawBlank = false;
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      // 插件写多段日记时续行缩进两格（空行也带缩进），要看下一非空行是否顶格再决定是否分界
      if (cur) sawBlank = true;
      continue;
    }
    const indented = /^[ \t]/.test(line);
    const head = !indented ? /^(?:[-*]\s+)?(开心|困扰|其他)[：:]\s*(.*)$/.exec(trimmed) : null;
    if (head) {
      flush();
      cur = { kind: head[1] as DiaryItem["kind"], parts: head[2] ? [head[2]] : [] };
    } else if (cur && (!sawBlank || indented)) {
      cur.parts.push(trimmed);
      sawBlank = false;
    } else {
      flush();
    }
  }
  flush();
  return items;
}

function diaryItemsInRange(root: string, read: ReadRel, from: string, to: string): DiaryItem[] {
  const fromYear = from.slice(0, 4);
  const toYear = to.slice(0, 4);
  const files: { date: string; rel: string }[] = [];
  for (const year of listEntries(root, P.diary, true)) {
    if (!/^\d{4}$/.test(year) || year < fromYear || year > toYear) continue;
    for (const name of listEntries(root, `${P.diary}/${year}`, false)) {
      const m = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(name);
      if (m && m[1] >= from && m[1] <= to) files.push({ date: m[1], rel: `${P.diary}/${year}/${name}` });
    }
  }
  for (const name of listEntries(root, P.diary, false)) {
    const m = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(name);
    if (m && m[1] >= from && m[1] <= to) files.push({ date: m[1], rel: `${P.diary}/${name}` });
  }
  files.sort((a, b) => a.date.localeCompare(b.date) || a.rel.localeCompare(b.rel));
  const out: DiaryItem[] = [];
  for (const f of files) {
    const text = read(f.rel);
    if (text !== null) out.push(...parseDiaryFile(f.date, text));
  }
  return out;
}

function projectsSection(projects: ProjectEntry[], read: ReadRel, from: string, end: string, routines: Map<string, string[]>): string {
  const doing = projects.filter((e) => !e.archived && e.project.status === "在做");
  if (!doing.length) return "无";
  const lines: string[] = [];
  for (const { name, path, project: p, course } of doing) {
    const cur = currentStage(p);
    const stageLabel = cur ? `${cur.n} · ${cur.name}` : "无当前阶段";
    // 覆盖的这段时间过完了项目才开始：没有进展可问
    const starts = p.start ?? p.stages[0]?.from ?? "";
    if (isDate(starts) && starts > end) {
      lines.push(`- ${path}｜这段时间还没开始（${starts} 起）`);
      continue;
    }
    const logCount = countLogLines(read(logPath(path)), from, end);
    const logLabel = logCount === null ? "无日志" : `本周期日志 ${logCount} 行`;
    const courseLabel = course ? `｜课程：${course}` : "";
    const mine = routines.get(name);
    const routineLabel = mine?.length ? `｜例行：${mine.join("、")}` : "";
    const progress = projectProgress(p);
    lines.push(`- ${path}｜当前阶段：${stageLabel}｜${logLabel}${courseLabel}${routineLabel}｜项目进度：${progress === null ? "无" : progress + "%"}`);
    const actions = p.stages.flatMap((s) => s.actions);
    for (const a of actions) {
      if (!a.done && a.block.rolled >= 3) lines.push(`  - 顺延（↻${a.block.rolled}）：${a.raw}`);
    }
    for (const a of actions) {
      if (!a.done && isOverdue(a.due, end)) lines.push(`  - 逾期（${a.due}）：${a.raw}`);
    }
  }
  return lines.join("\n");
}

function completedThisWeekSection(projects: ProjectEntry[], from: string, today: string): string {
  const done = projects.filter(
    (e) => e.project.status === "完成" && isDate(e.completed) && e.completed >= from && e.completed <= today,
  );
  if (!done.length) return "无";
  return done.map((e) => `- ${e.path}｜完成：${e.completed}${e.archived ? "（已归档）" : ""}`).join("\n");
}


export function readFlowMeta(read: ReadRel, flowName: string) {
  const flowText = read(`${P.flows}/${flowName}/流程.md`);
  const flow = flowText === null ? null : parseFlow(flowText, flowName);
  const pool = flow ? poolStep(flow) : null;
  const trans = parseTransitions(read(`${P.flows}/${flowName}/流转.md`));
  return { flow, pool, trans };
}

function unreviewedFlowCardsSection(root: string, read: ReadRel, today: string): string {
  const cards: { path: string; archivedOn: string; emptyRecord: boolean; stays: string }[] = [];
  for (const flowName of listEntries(root, P.flows, true)) {
    const archiveDir = `${P.flows}/${flowName}/归档`;
    const cardDirs = listEntries(root, archiveDir, true);
    if (!cardDirs.length) continue;
    const { pool, trans } = readFlowMeta(read, flowName);
    const files = cardDirs.flatMap(folder => {
      const dir = `${archiveDir}/${folder}`;
      return listEntries(root, dir, false).map(file => ({ path: `${dir}/${file}`, fm: null }));
    });
    for (const { name, path, date } of archivedCards({ name: flowName }, files, trans)) {
      const text = read(path);
      if (text === null) continue;
      const { fm } = parseFrontmatter(text);
      if (unquote(fm["复盘"] ?? "")) continue;
      const archivedOn = date ?? unquote(fm["日期"] ?? "");
      const stepStays = cardStepDays(name, trans, today, pool);
      const stays = stepStays.length ? stepStays.map((s) => `${s.step} ${s.days} 天`).join("、") : "";
      cards.push({ path, archivedOn, emptyRecord: recordEmpty(text), stays });
    }
  }
  if (!cards.length) return "无";
  cards.sort((a, b) => b.archivedOn.localeCompare(a.archivedOn) || a.path.localeCompare(b.path));
  return cards.slice(0, 3).map((c) => `- ${c.path}${c.emptyRecord ? "｜记录为空" : ""}${c.stays ? `｜各步停留：${c.stays}` : ""}`).join("\n");
}

const EXAM_RE = /考试|期中|期末|测验|答辩|exam|final|midterm|quiz/i;
const EXTERNAL_EVENT_RE = /考试|期中|期末|测验|答辩|截止|提交|汇报|面试|deadline|exam|due|quiz|final|midterm/i;

function externalScheduleSection(read: ReadRel, today: string): string {
  const twoWeeks = addDays(today, 14);
  const threeWeeks = addDays(today, 21);
  const rows: { date: string; line: string }[] = [];

  const todos = parseTodos(read(F.todo)).filter((t) => !t.done && !t.fromRoutine);
  for (const t of todos) {
    const d = t.due ?? t.block.date;
    // 外部安排只列考试和截止（#151），取快递这类普通待办不算
    if (!d || !EXTERNAL_EVENT_RE.test(t.raw)) continue;
    if ((d >= today && d <= twoWeeks) || (d > twoWeeks && d <= threeWeeks && EXAM_RE.test(t.raw))) {
      rows.push({ date: d, line: `- 待办（${d}）：${t.raw}` });
    }
  }

  const seenWeeks = new Set<string>();
  for (let mon = weekStart(today); mon <= weekStart(threeWeeks); mon = addDays(mon, 7)) {
    const w = isoWeek(mon);
    if (seenWeeks.has(w)) continue;
    seenWeeks.add(w);
    const text = read(`${P.schedule}/${w}.md`);
    if (text === null) continue;
    const days = weekDays(w);
    const cal = /^##[ \t]+日历[ \t]*$(?:\n((?:(?!^##[ \t])[\s\S])*))?/m.exec(text.replace(/\r/g, ""))?.[1] ?? "";
    for (const line of cal.split("\n")) {
      const m = /^\s*-\s*(\d{2}-\d{2})\s+(.*)$/.exec(line);
      if (!m) continue;
      const date = days.find((d) => d.endsWith(`-${m[1]}`));
      if (!date || date < today) continue;
      const rest = m[2].trim();
      if ((date <= twoWeeks && EXTERNAL_EVENT_RE.test(rest)) || (date > twoWeeks && date <= threeWeeks && EXAM_RE.test(rest))) {
        rows.push({ date, line: `- 日程（${date}）：${rest}` });
      }
    }
  }

  if (!rows.length) return "无";
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.line.localeCompare(b.line));
  return rows.map((r) => r.line).join("\n");
}

/** 开放问题（挂着的和归档的）文件名 → 全文：看哪条困扰已经被某个问题引用了 */
function openqTexts(root: string, read: ReadRel): [string, string][] {
  return [P.openq, `${P.openq}/归档`].flatMap((dir) => listEntries(root, dir, false)
    .filter((n) => n.endsWith(".md") && !isIndex(`${dir}/${n}`))
    .flatMap((n): [string, string][] => {
      const text = read(`${dir}/${n}`);
      return text === null ? [] : [[n.replace(/\.md$/, ""), text]];
    }));
}

function diarySection(root: string, read: ReadRel, from: string, today: string): string {
  const entries = diaryItemsInRange(root, read, from, today);
  const happy = entries.filter((e) => e.kind === "开心");
  const trouble = entries.filter((e) => e.kind === "困扰");
  const lines = [`开心 ${happy.length} 条、困扰 ${trouble.length} 条`];
  const qs = trouble.some((e) => e.id) ? openqTexts(root, read) : [];
  for (const e of trouble) {
    const ref = e.id ? `[[${e.date}#^${e.id}]]` : `[[${e.date}]]`;
    // 已经挂成开放问题的（方向页写一段话交 AI 挂上的，或者记成了某个问题的线索）：标出来，周回顾不再问要不要挂
    const hung = e.id ? qs.find(([, text]) => text.includes(ref))?.[0] : undefined;
    lines.push(`- ${ref} 困扰：${e.text}${hung ? `（已在开放问题「${hung}」里）` : ""}`);
  }
  return lines.join("\n");
}

function qaFiles(root: string, dir: string): string[] {
  const out: string[] = [];
  for (const name of listEntries(root, dir, false)) {
    const rel = `${dir}/${name}`;
    if (name.endsWith(".md") && !isIndex(rel)) out.push(rel);
  }
  for (const sub of listEntries(root, dir, true)) {
    if (sub === "归档" || sub.startsWith(".")) continue;
    out.push(...qaFiles(root, `${dir}/${sub}`));
  }
  return out;
}

function newQaSection(root: string, read: ReadRel, from: string, to: string): string {
  const rows: { date: string; path: string; id: string; line: string }[] = [];
  for (const path of qaFiles(root, P.qa)) {
    const text = read(path);
    if (text === null) continue;
    const norm = text.replace(/\r/g, "");
    const headings = [...norm.matchAll(/^##[ \t]+(\d{4}-\d{2}-\d{2})(?:[ \t]+\^([A-Za-z0-9_-]+))?[ \t]*$/gm)];
    const stem = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
    const relUnderQa = path.slice(P.qa.length + 1);
    const category = relUnderQa.includes("/") ? relUnderQa.slice(0, relUnderQa.indexOf("/")) : "";
    for (let i = 0; i < headings.length; i++) {
      const m = headings[i];
      const date = m[1];
      if (date < from || date > to) continue;
      const id = m[2] ?? "";
      const start = (m.index ?? 0) + m[0].length;
      const end = headings[i + 1]?.index ?? norm.length;
      const bodyLines = norm.slice(start, end).split("\n");
      const qParts: string[] = [];
      const aParts: string[] = [];
      let seenBody = false;
      for (const l of bodyLines) {
        const t = l.trim();
        if (!t) continue;
        if (!seenBody && t.startsWith(">")) qParts.push(t.replace(/^>\s?/, "").trim());
        else { seenBody = true; aParts.push(t); }
      }
      const answer = aParts.join(" ").trim();
      if (!answer) continue;
      const question = qParts.join(" ").trim();
      const link = id ? `[[${stem}#^${id}]]` : `[[${stem}]]`;
      const meta = category ? `${date}｜${category}` : date;
      rows.push({ date, path, id, line: `- ${link}（${meta}）${question ? `问：${question}｜` : ""}答：${answer}` });
    }
  }
  if (!rows.length) return "无";
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path) || a.id.localeCompare(b.id));
  return rows.map((r) => r.line).join("\n");
}

function quarterTroublesSection(root: string, read: ReadRel, start: string, end: string): string {
  const trouble = diaryItemsInRange(root, read, start, end).filter((e) => e.kind === "困扰");
  if (!trouble.length) return "无";
  return trouble.map((e) => `- ${e.id ? `[[${e.date}#^${e.id}]]` : `[[${e.date}]]`} 困扰：${e.text}`).join("\n");
}

const CLUES_PER_WEEK = 3;

/** 导入线索.md 里还没消化的条目，每周回顾看 3 条，AI 不用另外翻文件。
 *  提炼不出的线索留在原处，所以起点按周轮换（第 k 周从第 3k 条起、绕回开头），不让同几条一直挡着后面的 */
function importCluesSection(read: ReadRel, today: string): string {
  const text = read(F.importClues);
  if (text === null) return "无";
  const { end } = parseFrontmatter(text);
  const items = text.split(/\r?\n/).slice(end).filter((l) => /^[-*]\s+\S/u.test(l)).map((l) => l.replace(/^[-*]\s+/, "- ").trimEnd());
  if (!items.length) return "无";
  if (items.length <= CLUES_PER_WEEK) return items.join("\n");
  const start = (weekSerial(today) * CLUES_PER_WEEK) % items.length;
  const shown = Array.from({ length: CLUES_PER_WEEK }, (_, i) => items[(start + i) % items.length]);
  return [...shown, `（共 ${items.length} 条，这周看这 ${CLUES_PER_WEEK} 条，下周换别的）`].join("\n");
}

/** 画像里这周要顺带问的（以前方向页的「补一轮」）；升级前出的画像追问还没处理完就先不加，免得同一条问两遍 */
function portraitFollowupSection(root: string, read: ReadRel): string {
  const dir = `${P.portrait}/询问`;
  const open = listEntries(root, dir, false).filter((name) => name.endsWith(".md")).some((name) => {
    const { fm } = parseFrontmatter(read(`${dir}/${name}`) ?? "");
    return !fm["问卷"] && ["待答", "已答"].includes(unquote(fm["状态"] ?? ""));
  });
  if (open) return "无";
  return weeklyFollowups(parsePortrait(read(F.portrait))).map(({ kind, line, conclusion }) =>
    [`- ${kind === "不对" ? "点过「不对」" : kind}：${line.replace(/^-\s+/, "")}`,
      ...(conclusion ? [`  - 原结论：${conclusion.replace(/^-\s+/, "")}`] : [])].join("\n")).join("\n") || "无";
}

/** 提取 Markdown 某个二级标题下的有效行（去掉列表符号和占位行） */
function extractSectionItems(text: string | null, heading: string): string[] {
  if (text === null) return [];
  const { end } = parseFrontmatter(text);
  const lines = text.split(/\r?\n/).slice(end);
  const out: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      if (inside) break;
      inside = line.trim() === `## ${heading}`;
      continue;
    }
    if (!inside) continue;
    const raw = line.trim().replace(/^[-*]\s+/, "").trim();
    if (!raw || /^[…\.]+$/.test(raw)) continue;
    if (/^(?:无|暂无|本周无调整|没有|（无）|\(无\))[。.]?$/.test(raw)) continue;
    if (/^(?:开始|停止|继续|放下|交给别人)[:：]\s*[…\.]*$/.test(raw)) continue;
    out.push(raw);
  }
  return out;
}

/** 上周定的调整：目标周之前最近一份周报（已确认优先）的「调整」「学到一条」+ 系统总结的「下一步」 */
export function lastAdjustmentsSection(root: string, read: ReadRel, week: string): string {
  const confirmed: { week: string; text: string }[] = [];
  const fallback: { week: string; text: string }[] = [];
  for (const name of listEntries(root, REPORT_DIR, false)) {
    const m = /^(\d{4}-W\d{2})\.md$/.exec(name);
    if (!m || m[1] >= week) continue;
    const text = read(`${REPORT_DIR}/${name}`);
    if (text === null) continue;
    if (confirmedReportWeek(name, text)) confirmed.push({ week: m[1], text });
    else fallback.push({ week: m[1], text });
  }
  const prev = (confirmed.length ? confirmed : fallback).sort((a, b) => a.week.localeCompare(b.week)).pop() ?? null;
  const rows: string[] = [];
  if (prev) {
    for (const item of extractSectionItems(prev.text, "调整")) rows.push(`- 调整：${item}`);
    for (const item of extractSectionItems(prev.text, "学到一条")) rows.push(`- 学到：${item}`);
  }
  for (const item of extractSectionItems(read(`${P.review}/系统总结.md`), "下一步")) {
    rows.push(`- 下一步：${item}`);
  }
  return rows.length ? rows.join("\n") : "无";
}

/** routines：项目名 → 挂它的例行本周期次数（stats.ts 算好传进来），写在项目那一行末尾。today：外部安排照旧从 today 往后看 */
export function weeklyExtraSections(
  root: string,
  read: ReadRel,
  from: string,
  end: string,
  routines: Map<string, string[]>,
  today = end,
): string[] {
  const projects = loadProjects(root, read);
  return [
    "## 项目",
    projectsSection(projects, read, from, end, routines),
    "",
    "## 本周完成",
    completedThisWeekSection(projects, from, end),
    "",
    "## 待复盘流程卡",
    unreviewedFlowCardsSection(root, read, today),
    "",
    "## 外部安排",
    externalScheduleSection(read, today),
    "",
    "## 日记",
    diarySection(root, read, from, end),
    "",
    "## 新增问答",
    newQaSection(root, read, from, end),
    "",
    "## 画像追问",
    portraitFollowupSection(root, read),
    "",
    "## 未消化的导入线索",
    importCluesSection(read, end),
  ];
}

function directionProjectsSection(allProjects: ProjectEntry[], root: string, read: ReadRel, start: string, end: string): string {
  const visions = new Map<string, { path: string; status: string }>();
  for (const name of listEntries(root, P.vision, false)) {
    if (!name.endsWith(".md") || isIndex(`${P.vision}/${name}`)) continue;
    const path = `${P.vision}/${name}`;
    const text = read(path);
    if (text === null) continue;
    const { fm } = parseFrontmatter(text);
    const stem = name.replace(/\.md$/, "");
    visions.set(stem, { path, status: unquote(fm["状态"] ?? "") || "草稿" });
  }
  const baseDomains = shownDomains(read(F.preferences));
  const extraDomains = [...visions.keys()].filter((d) => !baseDomains.includes(d)).sort((a, b) => a.localeCompare(b, "zh"));
  const domains = [...new Set([...baseDomains, ...extraDomains])];
  const projects = allProjects.filter((e) => {
    const st = e.project.status;
    if (!e.archived && (st === "在做" || st === "排队")) return true;
    if (st === "完成") return !e.archived || (isDate(e.completed) && e.completed >= start && e.completed <= end);
    return false;
  });
  const fmt = (e: ProjectEntry) => {
    const doneStages = e.project.stages.filter((s) => s.done).length;
    const total = e.project.stages.length;
    const cur = currentStage(e.project);
    const prog = total
      ? (cur ? `已完成 ${doneStages}/${total} 段，当前 ${cur.n} · ${cur.name}` : `已完成 ${doneStages}/${total} 段`)
      : "未排阶段";
    const st = `${e.project.status ?? "未标状态"}${e.archived ? "·已归档" : ""}`;
    return `${e.name}（${st}，${prog}）`;
  };
  const lines: string[] = [];
  for (const domain of domains) {
    const v = visions.get(domain);
    const matched = projects.filter((e) => e.project.domains.includes(domain));
    if (!v && !matched.length) continue;
    const head = v ? `${domain}（愿景：${v.status}，${v.path}）` : `${domain}（愿景：还没聊过）`;
    lines.push(`- ${head}｜${matched.length ? matched.map(fmt).join("；") : "无项目"}`);
  }
  const unassigned = projects.filter((e) => !e.project.domains.some((d) => domains.includes(d)));
  if (unassigned.length) lines.push(`- 未归领域｜${unassigned.map(fmt).join("；")}`);
  return lines.join("\n") || "无";
}

function lowMoodSection(root: string, read: ReadRel, start: string, end: string): string {
  const lowDays: { date: string; mood: number }[] = [];
  for (const name of listEntries(root, P.checkin, false)) {
    if (!/^\d{4}-\d{2}\.md$/.test(name)) continue;
    for (const [date, vals] of parseCheckin(read(`${P.checkin}/${name}`) ?? "").days) {
      const m = vals.get("心情");
      if (date >= start && date <= end && m !== undefined && (m === 1 || m === 2)) lowDays.push({ date, mood: m });
    }
  }
  if (!lowDays.length) return "无";
  lowDays.sort((a, b) => a.date.localeCompare(b.date));
  const items = diaryItemsInRange(root, read, start, end);
  const byDate = new Map<string, DiaryItem[]>();
  for (const it of items) (byDate.get(it.date) ?? byDate.set(it.date, []).get(it.date)!).push(it);
  return lowDays.map(({ date, mood }) => {
    const ds = byDate.get(date) ?? [];
    const note = ds.length
      ? ds.map((e) => `${e.id ? `[[${date}#^${e.id}]] ` : ""}${e.kind}：${e.text}`).join("；")
      : "当天无日记";
    return `- ${date}（心情 ${mood}）：${note}`;
  }).join("\n");
}

function unarchivedCompletedSection(projects: ProjectEntry[]): string {
  const lines: string[] = [];
  for (const e of projects) {
    if (e.archived) continue;
    const p = e.project;
    if (p.status === "完成") {
      lines.push(`- ${e.path}｜完成：${e.completed || "未写日期"}`);
    } else if (p.status === "在做" && !p.badStages.length && p.stages.length > 0 && p.stages.every((s) => s.done && s.actions.every((a) => a.done))) {
      lines.push(`- ${e.path}｜状态仍为在做（全部阶段已完成）`);
    }
  }
  return lines.join("\n") || "无";
}

function openQuestionsSection(root: string, read: ReadRel, start: string, end: string): string {
  const readDir = (dir: string) => listEntries(root, dir, false)
    .filter((n) => n.endsWith(".md") && !isIndex(`${dir}/${n}`))
    .flatMap((n) => {
      const path = `${dir}/${n}`;
      const text = read(path);
      const q = text === null ? null : parseOpenQ(path, text);
      return q ? [q] : [];
    });
  const open = readDir(P.openq).filter((q) => q.state === "开放");
  const archived = readDir(`${P.openq}/归档`);
  const inRange = (d: string) => isDate(d) && d >= start && d <= end;
  const added = [...open, ...archived].filter((q) => inRange(q.since) || inRange(q.rehung));
  const ended = archived.filter((q) => inRange(q.ended));

  const lines = [`当前挂着：${open.length} 条${open.length >= 12 ? "（已到软上限 12 条）" : ""}`];
  if (open.length >= 12) {
    for (const q of open) lines.push(`  - 挂着：${q.path}`);
  }
  if (added.length) {
    lines.push("本季新挂：");
    for (const q of added) lines.push(`- ${q.path}（${inRange(q.since) ? `挂上：${q.since}` : `重新挂上：${q.rehung}`}）`);
  } else {
    lines.push("本季新挂：无");
  }
  if (ended.length) {
    lines.push("本季结束：");
    for (const q of ended) {
      const tail = [q.to ? `去向：${q.to}` : "", q.reason ? `原因：${q.reason}` : ""].filter(Boolean).join("｜");
      lines.push(`- ${q.path}｜结局：${q.state}｜结束：${q.ended}${tail ? `｜${tail}` : ""}`);
    }
  } else {
    lines.push("本季结束：无");
  }
  return lines.join("\n");
}

function deepenChecklistSection(read: ReadRel): string {
  const md = read(F.status);
  if (!parseStart(md)) return "无开始清单";
  const body = /^##\s*开始\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(md!)?.[1] ?? "";
  const rawLines = body.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[-*]\s/.test(l));
  const lines: string[] = [];
  for (const d of DEEPEN) {
    const found = rawLines.find((l) => isItemLine(l, d));
    if (!found) {
      lines.push(`- ${d.name}：缺行（按未做）`);
      continue;
    }
    const noMore = /不再提[：:]\s*(\d{4}-\d{2}-\d{2})/.exec(found);
    if (noMore) lines.push(`- ${d.name}：不再提（${noMore[1]}）`);
    else if (/不再提/.test(found)) lines.push(`- ${d.name}：不再提`);
    else if (/^\s*[-*]\s*\[x\]/i.test(found) || /[✓✔]/.test(found)) lines.push(`- ${d.name}：已做`);
    else if (/^\s*[-*]\s*\[-\]/.test(found)) lines.push(`- ${d.name}：已跳过`);
    else lines.push(`- ${d.name}：未做`);
  }
  return lines.join("\n");
}

/** 本季资产复用：项目日志、流程台卡片记录里带日期、行尾写了「用了 [[页名]]」的行（写法见 project 技能「先查以前攒下的」） */
function assetReuseSection(root: string, read: ReadRel, start: string, end: string): string {
  const pages = new Map<string, number>();
  let lines = 0;
  const walk = (dir: string) => {
    for (const name of listEntries(root, dir, false)) {
      if (!name.endsWith(".md") || isIndex(`${dir}/${name}`)) continue;
      for (const line of (read(`${dir}/${name}`) ?? "").split(/\r?\n/)) {
        const date = /^\s*[-*]\s*(\d{4}-\d{2}-\d{2})/.exec(line)?.[1];
        const used = /用了\s*((?:\[\[[^\]]+\]\][、,，\s]*)+)/u.exec(line)?.[1];
        if (!date || !used || date < start || date > end) continue;
        lines++;
        for (const [, link] of used.matchAll(/\[\[([^\]|#]+)/g)) {
          const page = link.split("/").pop()!.replace(/\.md$/, "").trim();
          pages.set(page, (pages.get(page) ?? 0) + 1);
        }
      }
    }
    for (const sub of listEntries(root, dir, true)) if (!sub.startsWith(".") && sub !== "询问") walk(`${dir}/${sub}`);
  };
  walk(P.projects);
  walk(P.flows);
  if (!lines) return "无";
  const top = [...pages].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh")).slice(0, 5);
  return [`用上 ${lines} 次，${pages.size} 页`, ...top.map(([page, n]) => `- [[${page}]]：${n} 次`)].join("\n");
}

export function quarterExtraSections(root: string, read: ReadRel, start: string, end: string): string[] {
  const projects = loadProjects(root, read);
  return [
    "## 方向与项目",
    directionProjectsSection(projects, root, read, start, end),
    "",
    "## 本季困扰",
    quarterTroublesSection(root, read, start, end),
    "",
    "## 心情低谷",
    lowMoodSection(root, read, start, end),
    "",
    "## 完成未归档项目",
    unarchivedCompletedSection(projects),
    "",
    "## 开放问题",
    openQuestionsSection(root, read, start, end),
    "",
    "## 加深清单",
    deepenChecklistSection(read),
    "",
    "## 本季资产复用",
    assetReuseSection(root, read, start, end),
    "",
    "## 新增问答",
    newQaSection(root, read, start, end),
  ];
}
