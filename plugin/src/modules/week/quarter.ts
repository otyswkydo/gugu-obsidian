import { isPending, parseAsk, plan, progress } from "../ask/askfile";
// 季度回顾的规则：新季度第一天起（30 天内补出）自动先出 8 题季度量表，计分后由 AI 出第 1 轮；一个季度一份季报（YYYY-Qn，`状态: 已确认` 才算做完）。
import { unmaskIcloud, type Store } from "../../store";
import { readAskHistory, updateAskHistory } from "../../vault/askHistory";
import { parseFrontmatter, setFrontmatter, unquote } from "../../frontmatter";
import { QUARTER_DIR, REVIEW_ASK_DIR } from "./cycle";
import { addDays, cnDate, diffDays, isDate, p2 } from "../../day";

export const quarterReportPath = (q: string) => `${QUARTER_DIR}/${q}.md`;
/** 确认季报草稿，写回时重新核对目标类型。 */
export async function confirmQuarterReport(store: Store, path: string) {
  await store.update(path, (cur) => {
    if (cur === null || unquote(parseFrontmatter(cur).fm["类型"] ?? "") !== "季报") throw new Error("确认目标须为季报");
    return setFrontmatter(cur, { 状态: "已确认" });
  });
}

export const quarterParam = (q: string, today: string) => `周期 ${q}（季报 ${quarterReportPath(q)}）；逻辑日 ${today}`;

/** 旧库遗留兼容（ADR-0015、ADR-0018 边界）：季末提醒（属性 提醒:）选了什么；不是提醒返回 null。
 *  退役条件：下个库结构大版本升级（ADR-0006）或确认存量库 整理/41 复盘/询问/ 已无带「提醒:」属性的遗留询问后删除。 */
const reminderAnswer = (text: string) =>
  unquote(parseFrontmatter(text).fm["提醒"] ?? "") ? (parseAsk(text).questions[0]?.answer.trim() ?? "") : null;
/** 这一轮算不算开始过季度回顾：提醒只有答了 A（现在做）才算；其余轮次要真写了回答（跳过不算） */
const startedRound = (text: string) => {
  const a = reminderAnswer(text);
  return a !== null ? a === "A" : plan(parseAsk(text)).answered > 0;
};

const QUARTER = /^(\d{4})-Q([1-4])$/;
const QUARTER_FILE = /^(\d{4}-Q[1-4])\.md$/;
const QUARTER_ASK_FILE = /^(\d{4}-Q[1-4]) 季度回顾 第(\d+)轮\.md$/;
const QUARTER_SCALE_FILE = /^(\d{4}-\d{2}-\d{2}) 问卷 季度量表(?: \d+)?\.md$/;
const short = (q: string) => q.replace(/^\d{4}-/, "");

export const isQuarter = (q: string) => QUARTER.test(q);
/** 季初补出宽限天数（含第 1 天共 30 天） */
const QUARTER_CATCHUP_DAYS = 30;

/** 季度的第一天和最后一天 */
export function quarterRange(q: string): { start: string; end: string } {
  const m = QUARTER.exec(q)!;
  const sm = (+m[2] - 1) * 3 + 1;
  const em = sm + 2;
  const last = new Date(Date.UTC(+m[1], em, 0)).getUTCDate();
  return { start: `${m[1]}-${p2(sm)}-01`, end: `${m[1]}-${p2(em)}-${p2(last)}` };
}

export const quarterOf = (date: string) => `${date.slice(0, 4)}-Q${Math.floor((+date.slice(5, 7) - 1) / 3) + 1}`;

/** 上一个季度：2027-Q1 → 2026-Q4 */
export function prevQuarter(q: string): string {
  return quarterOf(addDays(quarterRange(q).start, -1));
}

/** 下一个季度的第一天：2026-Q1 → 2026-04-01，2026-Q4 → 2027-01-01 */
function nextQuarterStart(q: string): string {
  return addDays(quarterRange(q).end, 1);
}

/** 今天是否处于本季前 30 天内（新季度第 1 天起补出上一季） */
export function inQuarterCatchup(today: string): boolean {
  const start = quarterRange(quarterOf(today)).start;
  const delta = diffDays(today, start);
  return delta >= 0 && delta < QUARTER_CATCHUP_DAYS;
}

/** 季报正文有「## 本季盘点」才算写好了季报草稿（只有 ## 状态量表 不算草稿） */
export const quarterHasBody = (text: string | null) => text !== null && /^##[ \t]+本季盘点[ \t]*$/m.test(text);
/** 季报正文已有「## 状态量表」 */
export const quarterHasScale = (text: string | null) => text !== null && /^##[ \t]+状态量表[ \t]*$/m.test(text);

/** 记录某季量表已计分或已放弃到 .lifesystem/state.json（决定 1：不再靠扫归档判断本季做过没有） */
export async function recordQuarterScale(store: Store, quarter: string, status: "scored" | "discarded"): Promise<void> {
  if (!isQuarter(quarter)) return;
  try {
    await updateAskHistory(store, (h) => {
      const prev = h.quarterScales?.[quarter];
      // 已计分不被后续放弃覆盖
      if (prev === "scored" && status === "discarded") return;
      h.quarterScales = { ...(h.quarterScales ?? {}), [quarter]: status };
    });
  } catch {
    // 只读库或最小测试实现不挡主流程
  }
}

/** 查询某季量表是否做过（scored / discarded）：先读 .lifesystem/state.json；旧库没有记录时扫一次归档补上 */
export async function quarterScaleHistory(
  store: Store,
  quarter: string,
  opts: { readOnly?: boolean } = {},
): Promise<"scored" | "discarded" | null> {
  const h = await readAskHistory(store);
  const direct = h.quarterScales?.[quarter];
  if (direct) return direct;
  if (h.quarterScalesBackfilled) return null;

  const found: Record<string, "scored" | "discarded"> = {};
  for (const rawName of await store.list(`${REVIEW_ASK_DIR}/归档`)) {
    const name = unmaskIcloud(rawName);
    const sm = QUARTER_SCALE_FILE.exec(name);
    if (!sm || !isDate(sm[1])) continue;
    const q = quarterOf(sm[1]);
    const text = await store.read(`${REVIEW_ASK_DIR}/归档/${rawName}`);
    if (text === null) continue;
    if (parseAsk(text).status === "已答") found[q] = "scored";
    else if (found[q] !== "scored") found[q] = "discarded";
  }
  if (!opts.readOnly) {
    try {
      await updateAskHistory(store, (cur) => {
        cur.quarterScalesBackfilled = true;
        if (Object.keys(found).length) {
          const merged: Record<string, "scored" | "discarded"> = { ...(cur.quarterScales ?? {}) };
          for (const [q, status] of Object.entries(found)) {
            if (merged[q] !== "scored") merged[q] = status;
          }
          cur.quarterScales = merged;
        }
      });
    } catch {
      // 只读库不写
    }
  }
  return found[quarter] ?? null;
}

export interface QuarterState {
  /** 锁定的季度编号（进行中的周期优先；否则季初 30 天内为上一季，其余为当前季） */
  quarter: string;
  /** 这个季度的季报已确认 */
  done: boolean;
  /** 正处于到点补出窗口内（季初 30 天内、目标为刚结束的上一季且未确认） */
  due: boolean;
  /** 下一次到点出题的日期（YYYY-MM-DD） */
  nextTrigger: string;
  /** 季报已写成草稿（含 ## 本季盘点）、没有待答或批改中轮次：复盘页出「修改」「确认」（ADR-0010） */
  draft: boolean;
  /** 待答的季度量表 */
  scalePending: { path: string; done: number; total: number } | null;
  /** 已答完但还没计分的季度量表 */
  scaleAnsweredPath: string | null;
  /** 本季量表已计分 */
  scaleScored: boolean;
  /** 本季量表被用户删掉归档（未计分） */
  scaleDiscarded: boolean;
  /** 待答的季度回顾轮次 */
  round: { n: number; done: number; total: number; path: string } | null;
  /** 有已答未归档的季度回顾轮次（正在批改） */
  grading: boolean;
  /** 待答询问路径（轮次或量表） */
  pendingPath: string | null;
  status: string;
  /** 开始 / 继续；已完成或处理中没有按钮 */
  button: "开始" | "继续" | null;
}

// 和 validate 用同一个属性读法（允许行末 # 注释、引号）
const confirmed = (text: string | null) => text !== null && unquote(parseFrontmatter(text).fm["状态"] ?? "") === "已确认";

export async function quarterState(store: Store, today: string): Promise<QuarterState> {
  const done: string[] = [];
  const reportTextByQ = new Map<string, string>();
  const draftReports: string[] = [];

  for (const name of await store.list(QUARTER_DIR)) {
    const m = QUARTER_FILE.exec(name);
    if (!m) continue;
    const q = m[1];
    const text = await store.read(`${QUARTER_DIR}/${name}`);
    if (text === null) continue;
    reportTextByQ.set(q, text);
    if (confirmed(text)) done.push(q);
    else if (unquote(parseFrontmatter(text).fm["状态"] ?? "") === "草稿" && quarterHasBody(text)) draftReports.push(q);
  }
  done.sort();
  draftReports.sort();
  const latestDone = done[done.length - 1] ?? null;
  const activeDrafts = draftReports.filter((q) => !done.includes(q) && (!latestDone || q > latestDone));

  const pendingRoundByQ = new Map<string, { n: number; done: number; total: number; answered: number; path: string }>();
  const gradingQs = new Set<string>();
  const scalePendingByQ = new Map<string, { path: string; done: number; total: number }>();
  const scaleAnsweredByQ = new Map<string, string>();
  const activeCandidates: string[] = [...activeDrafts];

  for (const rawName of await store.list(REVIEW_ASK_DIR)) {
    const name = unmaskIcloud(rawName);
    const path = `${REVIEW_ASK_DIR}/${rawName}`;
    const rm = QUARTER_ASK_FILE.exec(name);
    const sm = rm ? null : QUARTER_SCALE_FILE.exec(name);
    const q = rm ? rm[1] : sm && isDate(sm[1]) ? quarterOf(sm[1]) : null;
    if (!q || done.includes(q)) continue;
    const text = await store.read(path);
    if (text === null) continue;
    const doc = parseAsk(text);
    const pending = isPending(text);
    if (!pending && doc.status !== "已答") continue;
    activeCandidates.push(q);
    if (rm) {
      if (pending) {
        const prev = pendingRoundByQ.get(q);
        if (!prev || Number(rm[2]) > prev.n) {
          pendingRoundByQ.set(q, { n: Number(rm[2]), ...progress(doc), answered: plan(doc).answered, path });
        }
      } else {
        gradingQs.add(q);
      }
    } else if (pending) {
      scalePendingByQ.set(q, { path, ...progress(doc) });
    } else {
      scaleAnsweredByQ.set(q, path);
    }
  }

  const curQ = quarterOf(today);
  const prevQ = prevQuarter(curQ);
  const inWindow = inQuarterCatchup(today);
  const quarter = activeCandidates.length
    ? [...new Set(activeCandidates)].sort().pop()!
    : inWindow
      ? (done.includes(curQ) ? curQ : prevQ)
      : curQ;

  const isDone = done.includes(quarter);
  const reportText = reportTextByQ.get(quarter) ?? null;
  const pendRound = isDone ? null : (pendingRoundByQ.get(quarter) ?? null);
  const round = pendRound ? { n: pendRound.n, done: pendRound.done, total: pendRound.total, path: pendRound.path } : null;
  const grading = !isDone && !round && gradingQs.has(quarter);
  const scalePending = !isDone && !round && !grading ? (scalePendingByQ.get(quarter) ?? null) : null;
  const scaleAnsweredPath = !isDone && !round && !grading && !scalePending ? (scaleAnsweredByQ.get(quarter) ?? null) : null;
  const draft = !isDone && !round && !grading && !scalePending && !scaleAnsweredPath
    && reportText !== null && unquote(parseFrontmatter(reportText).fm["状态"] ?? "") === "草稿" && quarterHasBody(reportText);

  let answered = !!(pendRound && pendRound.answered > 0) || grading;
  let scaleScored = quarterHasScale(reportText);
  let scaleDiscarded = false;
  if (!isDone) {
    const h = await readAskHistory(store);
    const recorded = h.quarterScales?.[quarter];
    if (recorded === "scored") scaleScored = true;
    else if (recorded === "discarded" && !scaleScored) scaleDiscarded = true;
    if (h.rounds?.[`${REVIEW_ASK_DIR}::${quarter} 季度回顾`]) answered = true;
    // 已有 state.json 记录时不再扫归档目录（决定 1）；旧库未补录时只读扫一次兼容
    if (!recorded && !h.quarterScalesBackfilled) {
      for (const rawName of await store.list(`${REVIEW_ASK_DIR}/归档`)) {
        const name = unmaskIcloud(rawName);
        const path = `${REVIEW_ASK_DIR}/归档/${rawName}`;
        const rm = QUARTER_ASK_FILE.exec(name);
        if (rm && rm[1] === quarter) {
          const text = await store.read(path);
          if (text !== null && startedRound(text)) answered = true;
          continue;
        }
        const sm = QUARTER_SCALE_FILE.exec(name);
        if (sm && isDate(sm[1]) && quarterOf(sm[1]) === quarter) {
          const text = await store.read(path);
          if (text !== null) {
            const doc = parseAsk(text);
            if (doc.status === "已答") scaleScored = true;
            else if (!scaleScored) scaleDiscarded = true;
          }
        }
      }
    }
  }

  const due = !isDone && inWindow && quarter === prevQ;
  const nextTrigger = nextQuarterStart(curQ);
  const pendingPath = round?.path ?? scalePending?.path ?? null;

  let status: string;
  let button: QuarterState["button"];
  if (isDone) {
    status = `${short(quarter)} 已完成`;
    button = null;
  } else if (scalePending) {
    status = `量表 ${scalePending.done}/${scalePending.total}`;
    button = "继续";
  } else if (round) {
    status = `${round.n > 1 ? `第 ${round.n} 轮 ` : ""}已答 ${round.done}/${round.total}`;
    button = "继续";
  } else if (grading) {
    status = "处理中…";
    button = null;
  } else if (scaleAnsweredPath) {
    status = "量表 8/8";
    button = "继续";
  } else if (draft) {
    status = "草稿待确认";
    button = "继续";
  } else {
    status = `${cnDate(nextTrigger)}出题`;
    button = answered ? "继续" : "开始";
  }

  return {
    quarter, done: isDone, due, nextTrigger, draft,
    scalePending, scaleAnsweredPath, scaleScored, scaleDiscarded,
    round, grading, pendingPath, status, button,
  };
}
