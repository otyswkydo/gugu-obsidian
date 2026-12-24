// 复盘的周期规则：每个周期一份周报（YYYY-Www），漏做的周期合并进这一次；复盘页顶部每周回顾、季度回顾、自检的状态文字。读文件，不写。
//   周报：整理/41 复盘/周报/YYYY-Www.md，`状态: 已确认` 才算做完（第 2 轮确认草稿时是 `状态: 草稿`）
//   季报：整理/41 复盘/季度/YYYY-Qn.md
//   自检：自检记录 整理/41 复盘/自检.md 第一行是日期；自检询问 整理/41 复盘/询问/YYYY-MM-DD 自检.md
//   每周回顾的询问文件：整理/41 复盘/询问/<YYYY-Www> 每周回顾 第N轮.md（最多三轮）
import type { Store } from "../../store";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { P } from "../../paths";
import { isPending, OTHER, parseAsk, plan, progress, type AskDoc } from "../ask/askfile";
import { REPORT_DIR, reportPath } from "./report";
import { clueQuestions } from "../direction/openq";
import { addDays, isoWeek, mondayOf, weekStart, cnDate, slashDate } from "../../day";

export const QUARTER_DIR = `${P.review}/季度`;
const SELFCHECK_PATH = `${P.review}/自检.md`;
export const REVIEW_ASK_DIR = `${P.review}/询问`;

const WEEK_FILE = /^(\d{4}-W\d{2})\.md$/;
const WEEK_ASK_FILE = /^(\d{4}-W\d{2}) 每周回顾 第(\d+)轮\.md$/;
const short = (w: string) => w.replace(/^\d{4}-/, "");

export function isIsoWeek(week: string): boolean {
  return /^\d{4}-W\d{2}$/.test(week) && isoWeek(mondayOf(week)) === week;
}

/** 刚结束的上一整周（2026-11-18 所在 W47 → 2026-W46） */
export function prevIsoWeek(today: string): string {
  return isoWeek(addDays(weekStart(today), -7));
}

/** 这次回顾覆盖的最后一天：目标周的周日和 today 取较早者 */
export function reviewEnd(week: string, today: string): string {
  const sunday = addDays(mondayOf(week), 6);
  return sunday < today ? sunday : today;
}

const reportStatus = (text: string) => unquote(parseFrontmatter(text).fm["状态"] ?? "");

export function confirmedReportWeek(name: string, text: string | null): string | null {
  const m = WEEK_FILE.exec(name);
  return m && text !== null && reportStatus(text) === "已确认" ? m[1] : null;
}


export interface ReviewState {
  /** 锁定的周报编号（进行中周期优先，否则为刚结束的上一整周 P） */
  week: string;
  /** 该周的周报已经做完（状态: 已确认） */
  done: boolean;
  /** 最近一份做完的周报（早于 week）；没有就是 null */
  last: string | null;
  /** 上次回顾之后、week 之前漏掉的周（旧 → 新），都合并进这一次 */
  missed: string[];
  /** 这次回顾覆盖的第一天：上次回顾那周的下一周周一；还没做过就是 week 的周一 */
  from: string;
  /** 这次回顾覆盖的最后一天：min(week 的周日, today) */
  to: string;
  /** week 的周报写好了草稿、等用户在复盘页点「确认」或「修改」（没有待答或批改中的轮次时才算） */
  draft: boolean;
  /** 做到一半的询问：第几轮、已答几题 / 共几题 */
  round: { n: number; done: number; total: number } | null;
  /** 待答轮次的文件路径 */
  roundPath: string | null;
  /** 有已答未归档的轮次（正在批改或等批改） */
  grading: boolean;
  /** 每周回顾的基础状态文字 */
  status: string;
  /** 按钮：开始 / 继续；已完成或处理中没有按钮 */
  button: "开始" | "继续" | null;
}

/** 按指定目标周算覆盖范围和漏掉的周 */
export function reviewCycleFor(week: string, done: string[]) {
  const monday = mondayOf(week);
  const isDone = done.includes(week);
  const last = done.filter((w) => w < week).sort().pop() ?? null;
  const from = last ? addDays(mondayOf(last), 7) : monday;
  const missed: string[] = [];
  for (let w = from; w < monday; w = addDays(w, 7)) missed.push(isoWeek(w));
  return { week, done: isDone, last, from, missed };
}

/** 每周回顾的周期只由今天和已确认的周报决定（无 --week 时 CLI 沿用）。 */
export function reviewCycle(today: string, done: string[]) {
  return reviewCycleFor(isoWeek(weekStart(today)), done);
}

/** 每周回顾那一条：进行中的周期优先（未归档轮次、未确认草稿），没有再看目标周 P = prevIsoWeek(today)。 */
export async function weeklyState(store: Store, today: string): Promise<ReviewState> {
  const done: string[] = [];
  const drafts: string[] = [];
  for (const name of await store.list(REPORT_DIR)) {
    if (!WEEK_FILE.test(name)) continue;
    const text = await store.read(`${REPORT_DIR}/${name}`);
    const confirmed = confirmedReportWeek(name, text);
    if (confirmed) done.push(confirmed);
    else if (text !== null && reportStatus(text) === "草稿") drafts.push(name.replace(/\.md$/, ""));
  }
  done.sort();
  drafts.sort();
  const latestDone = done[done.length - 1] ?? null;
  const activeDrafts = drafts.filter((w) => !done.includes(w) && (!latestDone || w > latestDone));

  const pendingByWeek = new Map<string, { n: number; done: number; total: number; answered: number; path: string }>();
  const gradingWeeks = new Set<string>();
  const activeCandidates: string[] = [...activeDrafts];

  for (const name of await store.list(REVIEW_ASK_DIR)) {
    const m = WEEK_ASK_FILE.exec(name);
    if (!m) continue;
    const w = m[1];
    if (done.includes(w)) continue;
    const path = `${REVIEW_ASK_DIR}/${name}`;
    const text = await store.read(path);
    if (text === null) continue;
    const doc = parseAsk(text);
    if (isPending(text)) {
      activeCandidates.push(w);
      const p = progress(doc);
      const prev = pendingByWeek.get(w);
      if (!prev || +m[2] > prev.n) {
        pendingByWeek.set(w, { n: +m[2], ...p, answered: plan(doc).answered, path });
      }
    } else if (doc.status === "已答") {
      activeCandidates.push(w);
      gradingWeeks.add(w);
    }
  }

  const curWeek = isoWeek(weekStart(today));
  const prevWeek = prevIsoWeek(today);
  const week = activeCandidates.length
    ? [...new Set(activeCandidates)].sort().pop()!
    : done.includes(curWeek)
      ? curWeek
      : prevWeek;

  const cycle = reviewCycleFor(week, done);
  const { done: isDone, last, missed } = cycle;
  const to = reviewEnd(week, today);

  let answered = false;
  for (const name of await store.list(`${REVIEW_ASK_DIR}/归档`)) {
    if (!name.startsWith(`${week} 每周回顾 第`) || !name.endsWith("轮.md")) continue;
    const text = await store.read(`${REVIEW_ASK_DIR}/归档/${name}`);
    // 只算真写了回答的题：整轮跳过的不算开始过
    if (text !== null && plan(parseAsk(text)).answered > 0) answered = true;
  }
  const pend = !isDone ? pendingByWeek.get(week) ?? null : null;
  if (pend && pend.answered > 0) answered = true;
  const round = pend ? { n: pend.n, done: pend.done, total: pend.total } : null;
  const roundPath = pend ? pend.path : null;
  const grading = !isDone && !round && gradingWeeks.has(week);
  const draft = !isDone && !round && !grading && drafts.includes(week);

  let status: string;
  let button: ReviewState["button"];
  if (isDone) {
    status = `${short(week)} 已完成`;
    button = null;
  } else if (round) {
    const wkPrefix = week !== curWeek ? `${short(week)} ` : "";
    const rnPrefix = round.n > 1 ? `第 ${round.n} 轮 ` : "";
    status = `${wkPrefix}${rnPrefix}已答 ${round.done}/${round.total}`;
    button = "继续";
  } else if (grading) {
    status = "处理中…";
    button = null;
  } else if (draft) {
    status = "草稿待确认";
    button = "继续";
  } else if (missed.length) {
    status = `隔了 ${missed.length} 周未做`;
    button = answered ? "继续" : "开始";
  } else if (last) {
    status = `上次 ${cnDate(mondayOf(last))}`;
    button = answered ? "继续" : "开始";
  } else {
    status = "未做过";
    button = answered ? "继续" : "开始";
  }
  return { ...cycle, to, draft, round, roundPath, grading, status, button };
}

export interface SelfcheckState {
  /** 自检的状态，只写一个 */
  status: string;
  /** 有题待答时的自检询问路径（按钮「继续」打开它）；没有是 null */
  pendingPath: string | null;
  /** 答完了、AI 正在按答案改：这时只有提示条、没有按钮 */
  grading: boolean;
}

const SELFCHECK_ASK = /^(\d{4}-\d{2}-\d{2}) 自检(?:-(\d+))?\.md$/;
/** 最新的一份自检询问：先比日期，同一天撞名的 -2、-3 排在原名后面 */
const latestSelfcheck = (names: string[]) => names
  .map((n) => ({ n, m: SELFCHECK_ASK.exec(n) }))
  .filter((x): x is { n: string; m: RegExpExecArray } => !!x.m)
  .sort((a, b) => a.m[1].localeCompare(b.m[1]) || Number(a.m[2] ?? 1) - Number(b.m[2] ?? 1))
  .pop()?.n;

/** 「改了 N 条」：选「照建议改」或写了「其他」的题 */
function changedCount(doc: AskDoc): number {
  return doc.questions.filter((q) => {
    const a = q.answer.trim();
    return a.startsWith(OTHER) || q.options.find((o) => o.key === a)?.label === "照建议改";
  }).length;
}

/** 自检（#180）：自检询问 整理/41 复盘/询问/YYYY-MM-DD 自检.md 待答 → 继续；已答未归档 → 处理中；
 *  否则看自检记录（自检.md）第一行的日期，再从它链接的那份归档自检询问数改了几条 */
export async function selfcheckState(store: Store): Promise<SelfcheckState> {
  const latest = latestSelfcheck(await store.list(REVIEW_ASK_DIR));
  const text = latest ? await store.read(`${REVIEW_ASK_DIR}/${latest}`) : null;
  if (latest && text !== null) {
    const doc = parseAsk(text);
    if (doc.kind === "询问" && doc.status === "待答") {
      const p = progress(doc);
      return { status: `已答 ${p.done}/${p.total}`, pendingPath: `${REVIEW_ASK_DIR}/${latest}`, grading: false };
    }
    if (doc.status === "已答") return { status: "处理中…", pendingPath: null, grading: true };
  }
  const record = (await store.read(SELFCHECK_PATH)) ?? "";
  const date = /\d{4}-\d{2}-\d{2}/.exec(record.split(/\r?\n/)[0])?.[0];
  if (!date) return { status: "未做过", pendingPath: null, grading: false };
  let detail = "";
  if (/^没发现问题\s*$/m.test(record)) detail = "没发现问题";
  else {
    // 只数自检记录链接的那一份（「出了 N 题，在待答：[[YYYY-MM-DD 自检]]」）：同一天后来只记录不出题时不沿用旧的
    const link = /\[\[(?:[^\]|]*\/)?(\d{4}-\d{2}-\d{2} 自检(?:-\d+)?)(?:\|[^\]]*)?\]\]/.exec(record)?.[1];
    const done = link ? await store.read(`${REVIEW_ASK_DIR}/归档/${link}.md`) : null;
    if (done !== null) {
      const n = changedCount(parseAsk(done));
      detail = n ? `改了 ${n} 条` : "都先不改";
    }
  }
  return { status: detail ? `${slashDate(date)} ${detail}` : `上次 ${slashDate(date)}`, pendingPath: null, grading: false };
}

/** 交给 AI「每周回顾」的参数：锁定目标周期编号和覆盖终点（min(目标周周日, today)），漏做的写明 */
export function reviewParam(s: Pick<ReviewState, "week" | "from" | "missed">, today: string): string {
  const end = reviewEnd(s.week, today);
  const range = s.missed.length ? `覆盖 ${s.from} 到 ${end}，其中漏掉 ${s.missed.join("、")}，合并进 ${s.week} 这一份` : `覆盖 ${s.from} 到 ${end}`;
  return `周期 ${s.week}（周报 ${reportPath(s.week)}，review 参数 --week ${s.week}）；${range}；逻辑日 ${today}`;
}

/** 完整参数：reviewParam + 本周期的开放问题确认题（有才附，原样交给 AI 放在第 1 轮最后） */
export async function reviewParamWithClues(store: Store, s: Pick<ReviewState, "week" | "from" | "missed">, today: string): Promise<string> {
  const end = reviewEnd(s.week, today);
  const qs = await clueQuestions(store, s.from, end);
  return qs ? `${reviewParam(s, today)}\n\n开放问题确认题（原样放在第 1 轮最后）：\n${qs}` : reviewParam(s, today);
}
