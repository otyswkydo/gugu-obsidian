// 确认题答完由插件直接执行（2b Q18，ADR-0010）：AI 出确认题时在题里写「- 确认后:」，
// 每个能直接执行的选项一行改动；用户选了这样的选项，插件改状态、同步 排队.md，不叫 AI。
// 选「改成……」「其他」、补了一句话，或改动执行失败（比如在做名额满了），仍交给 AI 批改。
import { NotReadyError, perStore, requireFile, type Store } from "../../store";
import { addFrontmatterListItem, parseFrontmatter, setFrontmatter, unquote } from "../../frontmatter";
import { HABITS } from "../../attachment/habits";
import { F, re } from "../../paths";
import { ProjectService, QueueFullError } from "../projects/service";
import { endOpenQ, parseOpenQ } from "../direction/openq";
import { REVIEW_ASK_DIR, confirmedReportWeek, reviewCycleFor, reviewParamWithClues, weeklyState } from "../week/cycle";
import { REPORT_DIR } from "../week/report";
import { confirmQuarterReport, quarterParam } from "../week/quarter";
import { parseAsk, confirmTypeOk, type AskDoc, type Question } from "./askfile";
import { routineService } from "../routines/service";
import { upsertReminder } from "../routines/table";
import { archiveAsk } from "./rounds";
import { confirmWeeklyReport } from "../todo/archive";

type Op = NonNullable<Question["confirm"]> extends Map<string, (infer T)[]> ? T : never;

/** 这一题选中的选项要执行的改动；不是确认题、选了其他、补了一句话都返回 null */
export function chosenOps(q: Question): Op[] | null {
  if (!q.confirm || q.thought.trim()) return null;
  return q.confirm.get(q.answer.trim()) ?? null;
}

/** 整轮都是选了可执行选项的确认题：插件做完就结束，不用叫 AI */
export const confirmOnly = (doc: AskDoc) => doc.questions.length > 0 && doc.questions.every((q) => chosenOps(q) !== null);

async function apply(store: Store, op: Op, today: string, request: (action: string, param: string) => unknown) {
  if (op.kind === "例行") return routineService(store).applyEdits([{ ...op, kind: "reminder" }], today);
  // 自检同意整理的一组：一批起一次 AI（每次由 knowledge-batch 取这组还没整理的第一批），一次跑不超时
  if (op.kind === "整理知识") {
    for (let k = 1; k <= op.batches; k++) await request("整理知识", `${op.folder}｜第 ${k}/${op.batches} 批`);
    return;
  }
  if (op.kind === "不整理知识") {
    await store.update(HABITS, (cur) => addFrontmatterListItem(cur ?? "---\n类型: 笔记习惯\n---\n", "不整理知识", op.folder));
    return;
  }
  if (op.kind === "开放问题") {
    // 同意 AI 的提议：解开、放下按提议的原因直接结束；落地按提议的去向起一次 AI 办理
    const q = parseOpenQ(op.path, await requireFile(store, op.path));
    if (!q?.proposal || q.proposal.state !== op.status) throw new Error(`「${op.path.split("/").pop()}」没有这条提议`);
    if (q.proposal.state === "落地") await request("落地开放问题", `${op.path}｜去向：${q.proposal.dest}`);
    else await endOpenQ(store, op.path, q.proposal.state, { today, reason: q.proposal.reason });
    return;
  }
  if (op.kind === "周报") return confirmWeeklyReport(store, op.path);
  if (op.kind === "季报") return confirmQuarterReport(store, op.path);
  await store.update(op.path, (cur) => (cur === null ? null : setFrontmatter(cur, { 状态: op.status })));
}

const recommendKey = (q: Question) => /^[A-Z](?=$|[\s（(：:])/.exec((q.recommend ?? "").trim())?.[0] ?? null;

/** 同一轮里有未决（未答、跳过、补了一句或选了非推荐项）的「终点」决定题时，不执行同轮项目移动，整轮交给 AI。
 *  单题合并形式（按 X 终点开工／排队）选了带确认后的选项时 chosenOps 非空，不拦。 */
function hasUnresolvedEndpoint(doc: AskDoc): boolean {
  return doc.questions.some((q) => {
    if (q.type !== "决定题" || !q.name.includes("终点")) return false;
    if (chosenOps(q) !== null) return false;
    const ans = q.answer.trim();
    const rec = recommendKey(q);
    return !ans || Boolean(q.thought.trim()) || !rec || ans !== rec;
  });
}

/** 按答案执行这一轮的确认题。项目的在做 / 排队交给 ProjectService.move（先查再写，换下一个再开工）；
 *  在做名额满了一个文件都不改、返回 false 交给 AI 问换下哪个；文件没下载或不存在抛 NotReadyError，整轮不动。
 *  返回 true = 整轮都由插件做完了，询问已改 已结论 并移进 归档/ */
export async function runConfirmations(store: Store, path: string, doc: AskDoc, today: string, ai: (action: string, param: string) => unknown): Promise<boolean> {
  // 「不改」是空改动：选了它的题也算插件办完，全选先不改的一轮直接归档
  if (!doc.questions.some((q) => chosenOps(q) !== null)) return false;
  const ops = doc.questions.flatMap((q) => chosenOps(q) ?? []);
  if (ops.some((op) => op.kind === "项目") && hasUnresolvedEndpoint(doc)) return false;
  // 先查全部目标的类型对得上，一个不对就一个都不改，交给 AI 批改
  let table: string | undefined;
  for (const op of ops) {
    if (op.kind === "整理知识" || op.kind === "不整理知识") {
      if (!(await store.list(op.folder)).length) return false; // 文件夹没了：交给 AI 看
      continue;
    }
    if (op.kind !== "例行") {
      if (!confirmTypeOk(op, await requireFile(store, op.path))) return false;
      continue;
    }
    if (table === undefined) {
      const state = await routineService(store).load(today, "read");
      if (state.error) throw new NotReadyError(state.error);
      table = await store.read(F.routineTable) ?? "";
    }
    try { table = upsertReminder(table, op, routineService(store).projectNames()); }
    catch { return false; }
  }
  const others = ops.filter((op) => op.kind !== "项目");
  const moves = ops.flatMap((op) => (op.kind === "项目" ? [{ path: op.path, to: op.status as "在做" | "排队" }] : []));
  if (moves.length) {
    try {
      await new ProjectService(store).move(moves);
    } catch (e) {
      if (e instanceof QueueFullError) return false; // 名额不够：让 AI 问换下哪个
      throw e;
    }
  }
  for (const op of others) await apply(store, op, today, ai);
  if (!confirmOnly(doc)) return false;
  await store.update(path, (cur) => (cur === null ? null : setFrontmatter(cur, { 状态: "已结论" })));
  await archiveAsk(store, path);
  return true;
}

export type Settlement = "改好了" | "交给 AI" | "未同步";
const settling = perStore(() => new Map<string, Promise<Settlement>>());

// 旧库遗留兼容（ADR-0015、ADR-0018 边界）：不再自动生成周日/季末提醒，但保留已有提醒的结算。
// 退役条件：下个库结构大版本升级（ADR-0006，CURRENT_SCHEMA > 1）或确认存量库 整理/41 复盘/询问/ 中已无带「提醒:」属性的遗留询问后删除。
const WEEKLY_REMINDER = new RegExp(`^${re(REVIEW_ASK_DIR)}/(\\d{4}-W\\d{2}) 每周回顾 提醒\\.md$`);
const QUARTER_REMINDER = new RegExp(`^${re(REVIEW_ASK_DIR)}/(\\d{4}-Q[1-4]) 季度回顾 第1轮\\.md$`);

type ReviewReminder = { kind: "weekly"; week?: string } | { kind: "quarter"; quarter: string };

function detectReviewReminder(path: string, raw: string, doc: AskDoc): ReviewReminder | null {
  if (doc.questions.length !== 1) return null;
  const mark = unquote(parseFrontmatter(raw).fm["提醒"] ?? "");
  const wm = WEEKLY_REMINDER.exec(path);
  if (wm || mark === "每周回顾") return { kind: "weekly", week: wm?.[1] };
  const qm = QUARTER_REMINDER.exec(path);
  if (qm && mark === "季度回顾") return { kind: "quarter", quarter: qm[1] };
  return null;
}

/** 周日提醒 / 季末提醒：选 B 直接改已答并归档（不叫 AI）；选 A 归档并直接起复盘页同款动作；选其他或补了话仍交给 AI。 */
async function runReviewReminder(
  store: Store,
  path: string,
  raw: string,
  doc: AskDoc,
  today: string,
  request: (action: string, param: string) => unknown,
): Promise<Settlement | null> {
  const reminder = detectReviewReminder(path, raw, doc);
  if (!reminder) return null;
  const q = doc.questions[0];
  if (q.thought.trim()) return null;
  const ans = q.answer.trim();
  if (ans !== "A" && ans !== "B") return null;

  await store.update(path, (cur) => (cur === null ? null : setFrontmatter(cur, { 状态: "已答" })));
  await archiveAsk(store, path);
  if (ans === "B") return "改好了";

  if (reminder.kind === "weekly") {
    let w;
    if (reminder.week) {
      const done: string[] = [];
      for (const name of await store.list(REPORT_DIR)) {
        const confirmed = confirmedReportWeek(name, await store.read(`${REPORT_DIR}/${name}`));
        if (confirmed) done.push(confirmed);
      }
      w = reviewCycleFor(reminder.week, done);
    } else {
      w = await weeklyState(store, today);
    }
    await request("每周回顾", await reviewParamWithClues(store, w, today));
  } else {
    await request("季度回顾", quarterParam(reminder.quarter, today));
  }
  return "交给 AI";
}

/** 两个入口同时提交同一轮时，共用正在执行的结算。 */
export function settleRound(store: Store, path: string, today: string, request: (action: string, param: string) => unknown): Promise<Settlement> {
  const active = settling(store);
  const running = active.get(path);
  if (running) return running;
  // 整理知识一批一次、可能要跑很久：排在这一轮的批改后面，不让批改等它们
  const later: [string, string][] = [];
  const queue = (action: string, param: string) => (action === "整理知识" ? void later.push([action, param]) : request(action, param));
  const flush = async () => { for (const [a, p] of later) await request(a, p); };
  const settle = async (): Promise<Settlement> => {
    try {
      const raw = await requireFile(store, path);
      const doc = parseAsk(raw);
      const reminder = await runReviewReminder(store, path, raw, doc, today, request);
      if (reminder) return reminder;
      if (await runConfirmations(store, path, doc, today, queue)) { await flush(); return "改好了"; }
    } catch (e) {
      if (e instanceof NotReadyError) return "未同步";
      throw e;
    }
    await request("批改并出下一轮", path);
    await flush();
    return "交给 AI";
  };
  const task = settle().finally(() => active.delete(path));
  active.set(path, task);
  return task;
}
