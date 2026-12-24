import type { App } from "obsidian";
import { createVaultFileCache } from "../../files";
import { answerQuestion, readAnswers } from "../../qa";
// 开放问题（整理/13 开放问题/，一题一文件）：挂上、优先级、三种结局、归档、重新挂上。纯逻辑 + Store，不碰界面。
// 结局：落地（去向）· 解开（原因二选一）· 放下（原因五选一）。结束后文件移进 归档/，只移动、不改名。软上限 12 条，重新挂上也算。
import { P } from "../../paths";
import { archiveFile } from "../../vault/archive";
import { isIndex } from "../../files";
import { parseFrontmatter, setFrontmatter, unquote } from "../../frontmatter";
import { ensureLocal, type Store } from "../../store";
import { diffDays, addDays, isDate } from "../../day";

export const OQ_DIR = P.openq;
export const OQ_ARCHIVE = `${OQ_DIR}/归档`;
export const OQ_LIMIT = 12;
const OQ_TOP = 3;
export type OqState = "开放" | "落地" | "解开" | "放下";
const STATES: OqState[] = ["开放", "落地", "解开", "放下"];
export type OqPriority = "高" | "中" | "低";
const PRIORITIES: OqPriority[] = ["高", "中", "低"];
export const SOLVED_REASONS = ["需要已经被满足了", "疑问已经有答案了"] as const;
export const DROP_REASONS = ["场景变了，已经不适用了", "这不再是我想要的", "做不到，或代价不值得", "要优先顾别的事", "其他／说不清为什么"] as const;
const endReasons = (state: OqState | undefined): readonly string[] | null =>
  state === "解开" ? SOLVED_REASONS : state === "放下" ? DROP_REASONS : null;
/** 落地的三个去向（开放问题.md「提议结束」）；AI 按频率把「例行」定成习惯或提醒 */
export const DESTINATIONS = ["项目", "流程", "例行"] as const;
/** 旧版写下的提议：这个去向已经去掉，不算写错，也不再当提议显示 */
const OLD_PROPOSAL = /^落地\s*·\s*想法页$/;
type Proposal =
  | { state: "落地"; dest: typeof DESTINATIONS[number]; reason?: never }
  | { state: "解开" | "放下"; reason: string };

export interface OpenQ {
  path: string;
  /** 文件名（不含 .md） */
  name: string;
  state: OqState;
  priority: OqPriority;
  since: string;
  ended: string;
  to: string;
  reason: string;
  /** 原话（引用块里的字） */
  quote: string;
  /** 线索条数：旧格式「- YYYY-MM-DD …」和新格式「**[[出处]]** MM-DD」都算 */
  clues: number;
  /** 最近一条线索的日期（YYYY-MM-DD），没有则为空 */
  lastClue: string;
  /** 属性 重新挂上：最近一次从归档移回来的日期，没有则为空 */
  rehung: string;
  /** 属性 看法更新：AI 最近一次重写「AI 的看法」的日期 */
  viewUpdated: string;
  /** 看法里「卡在哪」那一行冒号后面的字 */
  stuck: string;
  /** 看法里「下一步」那一行冒号后面的字 */
  next: string;
  /** 「继续思考」里还没答的问题 */
  pending: string[];
  /** AI 提议的结局（属性 提议结束: 放下 · 原因），没有则为 null */
  proposal: Proposal | null;
}

const fmOf = (text: string): Record<string, string> =>
  Object.fromEntries(Object.entries(parseFrontmatter(text).fm).map(([k, v]) => [k, unquote(v)]));

// 留住属性区占的换行，正文诊断就能指到原文件的行号。
const bodyOf = (text: string) => text.replace(/\r/g, "").replace(/^---\n[\s\S]*?\n---/, (head) => head.replace(/[^\n]/g, ""));
const sectionMatch = (body: string, name: string) => new RegExp(`^##[ \\t]+${name}[ \\t]*$(?:\\n((?:(?!^##[ \\t])[\\s\\S])*))?`, "m").exec(body);
const section = (body: string, name: string) => sectionMatch(body, name)?.[1] ?? "";
function sectionLines(body: string, name: string) {
  const match = sectionMatch(body, name);
  const start = match ? body.slice(0, match.index).split("\n").length + 1 : 1;
  return (match?.[1] ?? "").split("\n").map((text, i) => ({ text: text.trim(), line: start + i }));
}
const badLine = (line: number, text: string, fix: string) =>
  `第 ${line} 行「${[...text].slice(0, 20).join("")}」：${fix}`;

const OLD_CLUE = /^\s*[-*]\s*(\d{4}-\d{2}-\d{2})\s*(.*)$/;
const NEW_CLUE = /^\s*(?:[-*]\s*)?\*\*\[\[([^\]|]+)(?:\|[^\]]*)?\]\]\*\*\s*(\d{2}-\d{2})\s*$/;

/** 「## 线索」里每条的日期和一行文字（新格式取下一行引的原话）。新格式只写 MM-DD：链接里带日期就用它的年份；
 *  否则取离上一条（第一条就是挂上那天）最近的那一年：12-28 之后的 01-05 是第二年，11-12 之后补记的 10-05 还是同一年 */
function clueList(body: string, since: string, issues?: string[]): { date: string; text: string }[] {
  const lines = sectionLines(body, "线索");
  const out: { date: string; text: string }[] = [];
  let prev = /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : "";
  for (let i = 0; i < lines.length; i++) {
    const { text, line } = lines[i];
    if (!text) continue;
    const old = OLD_CLUE.exec(text);
    if (old) {
      if (!isDate(old[1])) { issues?.push(badLine(line, text, "请修正线索日期")); continue; }
      out.push({ date: old[1], text: old[2].trim() });
      prev = old[1];
      continue;
    }
    const m = NEW_CLUE.exec(text);
    if (!m) { issues?.push(badLine(line, text, "线索请写「**[[出处]]** MM-DD」，下一行用「>」引原话")); continue; }
    const linkYear = /^(\d{4})-\d{2}-\d{2}/.exec(m[1]) ?? /#\^q(\d{4})\d{4}-\d+$/.exec(m[1]);
    const date = linkYear ? `${linkYear[1]}-${m[2]}` : nearestYear(m[2], prev);
    const quote = lines[i + 1];
    const said = /^>\s*(\S.*)$/.exec(quote?.text ?? "")?.[1] ?? "";
    if (quote?.text.startsWith(">")) i++;
    if (!said) issues?.push(badLine(line, text, "请在下一行用「>」引原话"));
    else if ([...said].length > 80) issues?.push(badLine(quote.line, quote.text, "线索引文请只摘录 80 字以内的原话"));
    if (!isDate(date)) { issues?.push(badLine(line, text, "请修正线索日期")); continue; }
    prev = date;
    out.push({ date, text: `[[${m[1]}]]${said ? `：${said}` : ""}` });
  }
  return out;
}

/** MM-DD 配上离 near（YYYY-MM-DD）最近的年份；没有参照就是空串 */
function nearestYear(md: string, near: string): string {
  if (!near) return "";
  const y = Number(near.slice(0, 4));
  const dates = [y - 1, y, y + 1].map((n) => `${n}-${md}`).filter(isDate);
  return dates.sort((a, b) => Math.abs(diffDays(a, near)) - Math.abs(diffDays(b, near)))[0] ?? "";
}

function parseProposal(text: string): Proposal | null {
  const m = /^(落地|解开|放下)\s*·\s*(.+)$/.exec(text);
  if (!m) return null;
  const [, state, value] = m;
  if (state === "落地") {
    const dest = DESTINATIONS.find((x) => x === value);
    return dest ? { state, dest } : null;
  }
  if ((state === "解开" || state === "放下") && endReasons(state)?.includes(value)) return { state, reason: value };
  return null;
}

const VIEW_LABELS = ["已知", "你的说法", "重复出现", "卡在哪", "背后诉求", "什么会改变这个判断", "下一步"];
const NEXT_STEPS = ["问一个人", "查一件事", "试一次", "写一个放下的条件"];

function checkView(body: string, issues: string[]) {
  let last = -1;
  const rows = sectionLines(body, "AI 的看法").filter((row) => row.text);
  if (rows.length > VIEW_LABELS.length) issues.push("「AI 的看法」最多写 7 行");
  for (const { text, line } of rows) {
    const m = /^[-*]\s*(?:\*\*)?([^（(：:*]+?)(?:\*\*)?\s*(?:（([^）]*)）)?(?:\*\*)?\s*[：:]\s*(.+)$/.exec(text);
    const index = VIEW_LABELS.indexOf(m?.[1].trim() ?? "");
    const issue = (fix: string) => issues.push(badLine(line, text, fix));
    if (!m || index < 0) { issue(`看法请用固定名：${VIEW_LABELS.join("、")}`); continue; }
    if (index <= last) issue(`看法请按固定顺序填写，每个名字至多一行：${VIEW_LABELS.join("、")}`);
    last = Math.max(last, index);
    if ((index === 3 || index === 4) && !/^推测，依据 \d{2}-\d{2}(?:、\d{2}-\d{2})*$/.test(m[2] ?? "")) {
      issue(`请写「${VIEW_LABELS[index]}（推测，依据 MM-DD）」`);
    }
    if (index === 6 && !NEXT_STEPS.some((step) => m[3].startsWith(step))) {
      issue(`「下一步」请以${NEXT_STEPS.join("、")}之一开头`);
    }
  }
}

/** 看法里某一行（「- 卡在哪（推测…）：…」，标签可以加粗）冒号后面的字 */
const viewLine = (view: string, label: string) =>
  new RegExp(`^\\s*[-*]\\s*(?:\\*\\*)?${label}(?:\\*\\*)?\\s*(?:（[^）\\n]*）|\\([^)\\n]*\\))?(?:\\*\\*)?\\s*[：:]\\s*(.+)$`, "m").exec(view)?.[1].trim() ?? "";

const Q_MARK = /^\*\*Q[：:]\*\*\s?(.*)$/;
const A_MARK = /^\*\*A[：:]\*\*\s?(.*)$/;

/** 「继续思考」里的问答：每道 Q 和它下面的 A（A 写在 **A：** 同一行或下面几行都算） */
function thinkQs(body: string, issues?: string[]): { q: string; a: string }[] {
  const qs: { q: string; a: string }[] = [];
  let inA = false;
  for (const { text: l, line } of sectionLines(body, "继续思考")) {
    const q = Q_MARK.exec(l);
    const a = A_MARK.exec(l);
    if (q) {
      qs.push({ q: q[1].trim(), a: "" });
      inA = false;
    } else if (a && qs.length) {
      qs[qs.length - 1].a = a[1].trim();
      inA = true;
    } else if (inA && l) qs[qs.length - 1].a = `${qs[qs.length - 1].a} ${l}`.trim();
    else if (l) issues?.push(badLine(line, l, "请用「**Q：**」写问题、「**A：**」写回答"));
  }
  return qs;
}

export function parseOpenQ(path: string, text: string, issues?: string[]): OpenQ | null {
  const fm = fmOf(text);
  if (fm["类型"] !== "开放问题") { issues?.push("属性「类型」应填「开放问题」"); return null; }
  const state = STATES.find((x) => x === fm["状态"]);
  const priority = PRIORITIES.find((x) => x === fm["优先级"]);
  const body = bodyOf(text);
  const quote = section(body, "原话")
    .split("\n")
    .filter((l) => /^>/.test(l))
    .map((l) => l.replace(/^>\s?/, "").trim())
    .filter(Boolean)
    .join(" ");
  const since = fm["挂上"] ?? "";
  const dates = clueList(body, since, issues).map((c) => c.date).sort();
  const view = section(body, "AI 的看法");
  const proposal = parseProposal(fm["提议结束"] ?? "");
  const pending = thinkQs(body, issues).filter((x) => !x.a).map((x) => x.q);
  if (issues) {
    if (!state) issues.push(`属性「状态」应填：${STATES.join("、")}`);
    if (fm["优先级"] !== undefined && !priority) issues.push("属性「优先级」应填高、中或低");
    if (sectionMatch(body, "AI 的看法") && fm["看法更新"] === undefined) issues.push("有「## AI 的看法」时请补上「看法更新: YYYY-MM-DD」");
    const requiredDates = state && state !== "开放" ? ["挂上", "结束"] : ["挂上"];
    for (const key of ["挂上", "看法更新", "结束", "重新挂上"]) {
      if ((requiredDates.includes(key) || fm[key] !== undefined) && !isDate(fm[key] ?? "")) issues.push(`属性「${key}」请填有效的 YYYY-MM-DD 日期`);
    }
    const reasons = endReasons(state);
    if (reasons && !reasons.includes(fm["原因"])) issues.push(`属性「原因」请填${reasons.join("、")}之一`);
    if (state === "落地" && !fm["去向"]) issues.push("状态为「落地」时请补上「去向」");
    if (fm["提议结束"] !== undefined && !proposal && !OLD_PROPOSAL.test(fm["提议结束"])) {
      issues.push(`属性「提议结束」请写「落地 · ${DESTINATIONS.join("|")}」「解开 · ${SOLVED_REASONS.join("|")}」或「放下 · ${DROP_REASONS.join("|")}」`);
    }
    checkView(body, issues);
    if (pending.length > 1) issues.push("「继续思考」最多留 1 道没答的题");
  }
  return {
    path,
    name: path.split("/").pop()!.replace(/\.md$/, ""),
    state: state ?? "开放",
    priority: priority ?? "中",
    since,
    ended: fm["结束"] ?? "",
    to: fm["去向"] ?? "",
    reason: fm["原因"] ?? "",
    quote,
    clues: dates.length,
    lastClue: dates[dates.length - 1] ?? "",
    rehung: fm["重新挂上"] ?? "",
    viewUpdated: fm["看法更新"] ?? "",
    stuck: viewLine(view, "卡在哪"),
    next: viewLine(view, "下一步"),
    pending,
    proposal,
  };
}

export const oqTitle = (q: OpenQ) => q.name;

/** 看过的看法版本：文件名 → 看过时的 看法更新 日期（存在本机，不写文件） */
export type SeenViews = Record<string, string>;

/** 方向页的小点：看法更新了、用户还没展开看过这一版，或「继续思考」里有题没答 */
export const hasDot = (q: OpenQ, seen: SeenViews) => q.pending.length > 0 || (!!q.viewUpdated && seen[q.name] !== q.viewUpdated);

/** 带小点的排最前，再按优先级、挂上早晚。列表显示前 3 条带小点或高优先级的，其余折叠 */
export function splitVisible(open: OpenQ[], seen: SeenViews = {}): { top: OpenQ[]; rest: OpenQ[] } {
  const rank = (q: OpenQ) => (hasDot(q, seen) ? 0 : 1) * 10 + PRIORITIES.indexOf(q.priority);
  const sorted = [...open].sort((a, b) => rank(a) - rank(b) || a.since.localeCompare(b.since) || a.path.localeCompare(b.path));
  const top = sorted.filter((q) => hasDot(q, seen) || q.priority === "高").slice(0, OQ_TOP);
  return { top, rest: sorted.filter((q) => !top.includes(q)) };
}

/** 保存回答之后，展开下一条还有题没答的（从当前这条往后找，最后才轮到它自己） */
export function nextPending(open: OpenQ[], seen: SeenViews, after: string): string | null {
  const { top, rest } = splitVisible(open, seen);
  const order = [...top, ...rest];
  const i = order.findIndex((q) => q.path === after);
  const rotated = [...order.slice(i + 1), ...order.slice(0, i + 1)];
  return rotated.find((q) => q.pending.length)?.path ?? null;
}


async function read(store: Store, path: string): Promise<string | null> {
  if (!(await ensureLocal(store, path))) return null;
  return store.read(path);
}

async function listDir(store: Store, dir: string): Promise<OpenQ[]> {
  const out: OpenQ[] = [];
  for (const n of await store.list(dir)) {
    const path = `${dir}/${n}`;
    if (!n.endsWith(".md") || isIndex(path)) continue;
    const t = await read(store, path);
    const q = t === null ? null : parseOpenQ(path, t);
    if (q) out.push(q);
  }
  return out;
}

const loadParsedOpenQs = createVaultFileCache(parseOpenQ);

/** 方向页的开放问题卡：挂着的和已结束的一起读，按 (路径, mtime, size) 记住解析结果，没改的不再读盘。
 *  只看 Obsidian 索引里的文件（在索引里就在本机；iCloud 没下载的不是 .md，listDir 也跳过） */
export async function loadOpenQs(app: App): Promise<{ open: OpenQ[]; ended: OpenQ[] }> {
  const files = app.vault.getMarkdownFiles()
    .filter((f) => (f.parent?.path === OQ_DIR || f.parent?.path === OQ_ARCHIVE) && !isIndex(f.path))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const qs = await loadParsedOpenQs(app, files);
  const open: OpenQ[] = [], ended: OpenQ[] = [];
  qs.forEach((q, i) => {
    if (!q) return;
    if (files[i].parent?.path === OQ_ARCHIVE) ended.push(q);
    else if (q.state === "开放") open.push(q);
  });
  return { open, ended };
}

/** 挂着的（状态开放） */
export async function listOpen(store: Store): Promise<OpenQ[]> {
  return (await listDir(store, OQ_DIR)).filter((q) => q.state === "开放");
}
/** 已结束的（归档里） */
export const listEnded = (store: Store) => listDir(store, OQ_ARCHIVE);

export type HangResult = { ok: true; path: string } | { ok: false; full: true; open: OpenQ[] };

/** 优先级点一下换下一档：高 → 中 → 低 → 高 */
export const nextPriority = (p: OqPriority): OqPriority => PRIORITIES[(PRIORITIES.indexOf(p) + 1) % PRIORITIES.length];

export const answerOpenQ = (store: Store, path: string, question: string, answer: string, today: string) =>
  answerQuestion(store, "开放问题", path, question, answer, today);

export const answeredQs = (store: Store, name: string) => readAnswers(store, "开放问题", name);

export const setPriority = (store: Store, path: string, p: OqPriority) => store.update(path, (cur) => (cur === null ? null : setFrontmatter(cur, { 优先级: p })));

export interface EndOpts {
  today: string;
  /** 解开、放下的原因（必须是固定选项之一） */
  reason?: string;
  /** 补一句话，写进 ## 结局 */
  note?: string;
  /** 落地的去向，如 [[某个项目]] */
  to?: string;
}

/** 结束一个开放问题：写状态和结束日期（落地写去向，解开和放下写原因），然后移进 归档/（只移动，不改名）。返回新路径 */
export async function endOpenQ(store: Store, path: string, state: Exclude<OqState, "开放">, o: EndOpts): Promise<string> {
  const reasons = endReasons(state);
  if (reasons && !reasons.includes(o.reason ?? "")) throw new Error(`${state}要选一个原因：${reasons.join(" / ")}`);
  if (state === "落地" && !o.to?.trim()) throw new Error("落地要写去向");
  const note = (o.note ?? "").replace(/\s*\r?\n\s*/g, " ").trim();
  const changed = await store.update(path, (cur) => {
    if (cur === null) return null;
    const next = setFrontmatter(cur, { 状态: state, 结束: o.today, 去向: state === "落地" ? o.to!.trim() : null, 原因: reasons ? o.reason! : null, 提议结束: null });
    return note ? `${next.replace(/\s*$/, "")}\n\n## 结局\n${note}\n` : next;
  });
  if (!changed) throw new Error(`${path} 没有改动（不存在或已经是这个结局）`);
  return archiveFile(store, path);
}

/** 重新挂上：移回主文件夹，状态改回开放，追加 重新挂上 日期；也受 12 条上限约束 */
export async function rehangOpenQ(store: Store, path: string, today: string): Promise<HangResult> {
  const open = await listOpen(store);
  if (open.length >= OQ_LIMIT) return { ok: false, full: true, open };
  await store.update(path, (cur) => (cur === null ? null : setFrontmatter(cur, { 状态: "开放", 结束: null, 原因: null, 去向: null, 提议结束: null, 重新挂上: today })));
  return { ok: true, path: await store.move(path, `${OQ_DIR}/${path.split("/").pop()}`) };
}

/** 某个开放问题 `from`（含）之后的新线索：每条的日期和一行文字（出处加原话或理由） */
function newClues(text: string, from: string): { date: string; text: string }[] {
  return clueList(bodyOf(text), fmOf(text)["挂上"] ?? "").filter((c) => c.date >= from);
}

/** 连续这么多天没有新线索，问一次「还在困扰你吗」 */
const STALE_DAYS = 28;

/**
 * 每周回顾的开放问题题（这次回顾覆盖 from 到 today）。每个问题最多一题，只出确认题：
 * 本周有新线索或看法变了的，按 提议结束 > 看法对不对 > 下一步做了没有 选一种；
 * 都没有的不出题，只有最近一条线索（没有就按挂上）满 4 周正好落在这次回顾里时，问一次「还在困扰你吗」。
 * 「继续思考」里的题不重复问，只提一句还有一个问题没答。不设「先放着」，用面板的「跳过」。没有题返回空串。
 */
export async function clueQuestions(store: Store, from: string, today: string): Promise<string> {
  const blocks: string[] = [];
  for (const q of await listOpen(store)) {
    const clues = newClues((await read(store, q.path)) ?? "", from);
    const viewChanged = !!q.viewUpdated && q.viewUpdated >= from;
    const last = [q.lastClue, q.since, q.rehung].filter(isDate).sort().pop();
    const quiet = last ? addDays(last, STALE_DAYS) : "";
    let why: string, ask: string, options: string[];
    const said = clues.length ? `本周新线索：${clues.map((c) => `${c.date} ${c.text}`).join("；")}。` : "";
    if (!q.proposal && !clues.length && !viewChanged) {
      if (!q.since || quiet < from || quiet > today) continue;
      why = "这个开放问题连续 4 周没有新线索";
      ask = `开放问题「${oqTitle(q)}」4 周没有新线索了。还在困扰你吗？`;
      options = ["继续挂", "想放下", "暂缓"];
    } else if (q.proposal) {
      why = "AI 看了线索，提议结束这个问题";
      const r = q.proposal.state === "落地" ? `去向：${q.proposal.dest}` : `原因：${q.proposal.reason}`;
      const energy = q.proposal.state === "放下" ? "同意的话，省下来的精力想放到哪？（选填）写在下面。" : "";
      ask = `开放问题「${oqTitle(q)}」：${said}AI 提议「${q.proposal.state}」，${r}。同意吗？${energy}`;
      options = ["同意", "还不想结束", `${q.proposal.state === "落地" ? "去向" : "原因"}不对，写在下面`];
    } else if (viewChanged) {
      why = "这个开放问题的看法这周更新了";
      const view = [q.stuck && `卡在：${q.stuck}`, q.next && `下一步：${q.next}`].filter(Boolean).join("；");
      ask = `开放问题「${oqTitle(q)}」的看法更新了。${view ? `${view}。` : ""}对吗？`;
      options = ["对", "不对，写在下面", "部分对，写在下面"];
    } else {
      why = "这个开放问题本周有新线索";
      ask = `开放问题「${oqTitle(q)}」：${said}${q.next ? `看法里的下一步是「${q.next}」，做了吗？` : "有新想法吗？"}`;
      options = q.next ? ["做了，结果写在下面", "还没做", "不想做了，写在下面"] : ["有，写在下面", "还没有"];
    }
    if (q.pending.length) ask += `（「继续思考」里还有一个问题没答，在方向页回答。）`;
    blocks.push(
      [
        `## C${blocks.length + 1} · ${q.name.slice(0, 20)}`,
        "- 题型: 决定题",
        `- 为什么问: ${why}`,
        `- 题目: ${ask}`,
        `- 推荐: A（${why}）`,
        "- 选项:",
        ...options.map((o, i) => `  - ${"ABCD"[i]}: ${o}`),
        // 同意 AI 的提议结束：插件直接结束（落地按提议的去向起一次 AI），ADR-0010
        ...(q.proposal ? ["- 确认后:", `  - A: 开放问题 ${q.path} ${q.proposal.state}`] : []),
        "- 回答:",
      ].join("\n"),
    );
  }
  return blocks.join("\n\n");
}
