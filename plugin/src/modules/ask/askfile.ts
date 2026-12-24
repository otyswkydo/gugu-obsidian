import { checkName, isIcon, parseCadence, parseRoutineTime, timeCol, type Cadence } from "../routines/engine";
import { P, TIDY, re } from "../../paths";
import { conflictCopyBase } from "../../vault/conflicts";
import { parseFrontmatter, unquote } from "../../frontmatter";
// 询问文件的解析和写回。格式见 系统/技能/ask/SKILL.md「文件格式」。
// 写回只改 回答 / 想法 两行和 状态 的值，其他字节（包括换行符、注释）原样保留。

type QType = "决定题" | "事实题" | "想象题" | "追问题" | "提议题" | "量表题" | string;
export const SCALE = "量表题";

/** 属性里的量表：["非常不符合", …] 或 非常不符合, 比较不符合, … */
export function parseScale(v: string): string[] | null {
  const t = v.trim();
  let items: string[] = [];
  if (t.startsWith("[")) {
    try {
      const a = JSON.parse(t);
      if (Array.isArray(a)) items = a.map((x) => String(x).trim());
    } catch {
      items = t.replace(/^\[|\]$/g, "").split(/[,，]/).map((x) => x.trim().replace(/^["'“”]|["'“”]$/g, ""));
    }
  } else items = t.split(/[,，、]/).map((x) => x.trim());
  items = items.filter(Boolean);
  return items.length >= 2 ? items : null;
}

export interface Option {
  key: string;
  label: string;
}

export interface Question {
  id: string;
  name: string;
  type: QType;
  after?: string;
  why: string | null;
  prompt: string | null;
  recommend: string | null;
  material: string[];
  /** AI 写的提示（- 提示: …）：「其他」输入框或回答框的占位文字 */
  hint: string | null;
  options: Option[];
  /** 确认题（- 确认后:）：选项字母 → 插件直接执行的改动；没有这个字段是 null（ADR-0010） */
  confirm: Map<string, ConfirmOp[]> | null;
  /** 「确认后:」下面读不懂的行（validate 报出） */
  badConfirm: string[];
  /** 交上来的附件（文件名）；这题没有 - 附件: 字段时是 null */
  files: string[] | null;
  answer: string;
  thought: string;
  /** 行号（从 0 开始）；没有这一行为 -1 */
  at: { answer: number; thought: number; end: number; files: number; fileLines: number[] };
}

/** 确认题答完后由插件执行的状态改动 */
interface StatusOp {
  kind: "项目" | "愿景" | "周报" | "开放问题" | "季报";
  path: string;
  status: string;
}
/** 自检里同意整理的一组（我的/笔记/ 或 我的/资料/ 下的文件夹）：插件一批起一次 AI，共 batches 批；不整理知识 = 记进笔记习惯不再问 */
type KnowledgeOp = { kind: "整理知识"; folder: string; batches: number } | { kind: "不整理知识"; folder: string };
export type ConfirmOp = StatusOp | KnowledgeOp | ({ kind: "例行"; name: string; time?: string; icon?: string } & Cadence);
/** 一次最多排几批 */
const MAX_KNOWLEDGE_BATCHES = 20;
const knowledgeFolder = (f: string) => (f === P.notes || f === P.materials || f.startsWith(`${P.notes}/`) || f.startsWith(`${P.materials}/`)) && !f.endsWith("/") && !f.split("/").includes("..");
const CONFIRM_STATES: Record<StatusOp["kind"], string[]> = { 项目: ["在做", "排队"], 愿景: ["已确认"], 周报: ["已确认"], 开放问题: ["落地", "解开", "放下"], 季报: ["已确认"] };

/** 「项目 整理/23 项目/书架整理/项目.md 在做；项目 整理/23 项目/旧项目/项目.md 排队」→ 改动；「不改」→ 空改动（选了也不叫 AI）；有一步读不懂返回 null */
function parseConfirmOps(v: string): ConfirmOp[] | null {
  if (v.trim() === "不改") return [];
  const ops: ConfirmOp[] = [];
  // 只在分号后面紧跟下一种改动时才分开，文件名里的分号（如「工作；休息.md」）不拆
  for (const part of v.split(/[；;]\s*(?=(?:项目|愿景|周报|开放问题|季报|例行|整理知识|不整理知识)\s)/).map((x) => x.trim().replace(/[；;]$/, "")).filter(Boolean)) {
    if (/^例行\s/u.test(part)) {
      const cols = part.replace(/^例行\s+/u, "").split(/[|｜]/u).map(s => s.trim());
      const [name, frequency, ...tail] = cols;
      const cadence = parseCadence(frequency ?? "");
      if (checkName(name) || !cadence) return null;
      const icon = tail.length && isIcon(tail[tail.length - 1]) ? tail.pop() : undefined;
      const time = tail.length ? parseRoutineTime(tail[0]) : null;
      if (tail.length && (tail.length !== 1 || !time?.end)) return null;
      ops.push({ kind: "例行", name, ...cadence, ...(time ? { time: timeCol(time) } : {}), ...(icon ? { icon } : {}) });
      continue;
    }
    const k = /^整理知识\s+(\S.*?)\s+(\d+)\s*批$/u.exec(part);
    if (k) {
      const batches = Number(k[2]);
      if (!knowledgeFolder(k[1]) || batches < 1 || batches > MAX_KNOWLEDGE_BATCHES) return null;
      ops.push({ kind: "整理知识", folder: k[1], batches });
      continue;
    }
    const n = /^不整理知识\s+(\S.*)$/u.exec(part);
    if (n) {
      if (!knowledgeFolder(n[1].trim())) return null;
      ops.push({ kind: "不整理知识", folder: n[1].trim() });
      continue;
    }
    const m = /^(项目|愿景|周报|开放问题|季报)\s+(\S.*\.md)\s+(\S+)$/.exec(part);
    const kind = m?.[1] as StatusOp["kind"];
    if (!m || !CONFIRM_STATES[kind].includes(m[3]) || !m[2].startsWith(`${TIDY}/`) || m[2].split("/").includes("..")) return null;
    ops.push({ kind, path: m[2], status: m[3] });
  }
  return ops.length ? ops : null;
}

/** validate 和插件执行前都核对目标文件的类型 */
export function confirmTypeOk(op: StatusOp, text: string): boolean {
  const { fm } = parseFrontmatter(text);
  return unquote(fm["类型"] ?? "") === op.kind;
}

export interface AskDoc {
  lines: { body: string; eol: string }[];
  kind: string | null;
  status: string | null;
  statusLine: number;
  title: string;
  questions: Question[];
  /** 标准问卷（问卷: 名字）；量表题的选项（量表: [...]，回答写 1 开始的序号） */
  request?: string;
  survey: string | null;
  scale: string[] | null;
  /** 属性「关于」：这一轮针对的文件或文件夹（导入轮是这一批材料的文件夹），去掉 [[ ]] */
  about?: string;
}

export interface Answer {
  answer: string;
  thought?: string;
}

export const SKIPPED = "跳过";
export const OTHER = "其他";
/** 询问面板的标题：只写「每周回顾」，不带「· 第 N 轮」 */
export const askTitle = (title: string) => (title || "询问").replace(/\s*[·・]\s*第\s*\d+\s*轮.*$/, "");

/** 导入题里不导入的两个去处：跳过留原件，删除把原件移进废纸篓 */
export const DELETE = "删除";
const DELETE_WORDS = /^(?:(?:这|那)(?:份|张|个)?)?(?:都|直接)?删(?:除|掉|了)?(?:吧|了)?[。.！!]?$/u;
/** 在「其他」里手写「删掉」的，这题有「删除」选项就记成选了它 */
export function asDelete(q: Pick<Question, "options">, a: Answer): Answer {
  const text = a.answer.startsWith(`${OTHER}：`) ? a.answer.slice(OTHER.length + 1).trim() : "";
  const option = DELETE_WORDS.test(text) ? q.options.find((o) => o.label === DELETE) : undefined;
  return option ? { ...a, answer: option.key } : a;
}

/** 选项概括不了的时候，自己写：写成「其他：原话」 */
export const otherAnswer = (text: string) => `${OTHER}：${text.replace(/\s*\r?\n\s*/g, " ").trim()}`;


const stripComment = (v: string) => v.replace(/\s+#(\s.*)?$/, "").trim();
const FIELD = /^-\s*([^:：\s]+)\s*[:：]\s?(.*)$/;
const OPTION = /^\s+-\s*([^:：]+?)\s*[:：]\s*(.*)$/;
const ATTACH = /^\s+-\s*\[\[(.+?)\]\]\s*$/;
const HEAD = /^##\s+(\S+?)(?:\s*[·・]\s*(.*))?\s*$/;

export function parseAsk(text: string): AskDoc {
  const chunks = text.split(/(?<=\n)/);
  const lines = chunks.filter((c) => c !== "").map((c) => {
    const m = /\r?\n$/.exec(c);
    return m ? { body: c.slice(0, m.index), eol: m[0] } : { body: c, eol: "" };
  });
  const doc: AskDoc = { lines, kind: null, status: null, statusLine: -1, title: "", questions: [], survey: null, scale: null };
  let i = 0;
  if (lines[0]?.body.trim() === "---") {
    for (i = 1; i < lines.length && lines[i].body.trim() !== "---"; i++) {
      const m = /^([^:：\s]+)\s*[:：]\s*(.*)$/.exec(lines[i].body);
      if (!m) continue;
      const unquotePair = (v: string) => stripComment(v).replace(/^(["'])(.*)\1$/, "$2");
      if (m[1] === "类型") doc.kind = unquotePair(m[2]);
      if (m[1] === "原请求") doc.request = unquotePair(m[2]);
      if (m[1] === "关于") doc.about = unquotePair(m[2]).replace(/^\[\[(.*?)(?:\|.*)?\]\]$/, "$1") || undefined;
      if (m[1] === "问卷") doc.survey = unquote(stripComment(m[2])) || null;
      if (m[1] === "量表") doc.scale = parseScale(m[2]);
      if (m[1] === "状态") {
        doc.status = unquotePair(m[2]);
        doc.statusLine = i;
      }
    }
    i++;
  }
  let cur: Question | null = null;
  let inOptions = false;
  let inFiles = false;
  let inMaterial = false;
  let inConfirm = false;
  const close = (end: number) => {
    if (cur && (cur.type || cur.at.answer >= 0)) {
      cur.at.end = end;
      doc.questions.push(cur);
    }
    cur = null;
  };
  for (; i < lines.length; i++) {
    const body = lines[i].body;
    if (!doc.title && /^#\s+/.test(body)) {
      doc.title = body.replace(/^#\s+/, "").trim();
      continue;
    }
    if (/^#{1,2}\s/.test(body)) {
      close(i);
      const h = HEAD.exec(body);
      if (h && body.startsWith("## ")) {
        cur = {
          id: h[1], name: (h[2] ?? "").trim(), type: "", why: null, prompt: null, recommend: null, material: [], hint: null,
          options: [], confirm: null, badConfirm: [], files: null, answer: "", thought: "",
          at: { answer: -1, thought: -1, end: -1, files: -1, fileLines: [] },
        };
      }
      inOptions = false;
      inFiles = false;
      inMaterial = false;
      inConfirm = false;
      continue;
    }
    const q: Question | null = cur;
    if (!q) continue;
    const quote = /^\s+> ?(.*)$/.exec(body);
    if (inMaterial && quote) {
      q.material.push(quote[1]);
      continue;
    }
    const att = ATTACH.exec(body);
    if (inFiles && att) {
      q.files!.push(att[1].split("|")[0].trim());
      q.at.fileLines.push(i);
      continue;
    }
    const o = OPTION.exec(body);
    if (inConfirm && o) {
      const ops = parseConfirmOps(o[2]);
      const key = o[1].trim();
      // 同一个选项写了两行：哪一行都不执行（免得后一行悄悄盖掉前一行），交给 validate 报出
      if (ops && /^[A-Z]$/.test(key) && (q.confirm!.has(key) || q.badConfirm.some((b) => b.startsWith(`- ${key}:`) || b.startsWith(`- ${key}：`)))) {
        q.confirm!.delete(key);
        q.badConfirm.push(body.trim());
      } else if (ops && /^[A-Z]$/.test(key)) q.confirm!.set(key, ops);
      else q.badConfirm.push(body.trim());
      continue;
    }
    if (inOptions && o) {
      q.options.push({ key: o[1].trim(), label: o[2].trim() });
      continue;
    }
    const f = FIELD.exec(body);
    if (!f) continue;
    inOptions = false;
    inFiles = false;
    inMaterial = false;
    inConfirm = false;
    const v = f[2];
    switch (f[1]) {
      case "接着": q.after = v.trim(); break;
      case "题型": q.type = stripComment(v); break;
      case "为什么问": q.why = v.trim() || null; break;
      case "题目": q.prompt = v.trim() || null; break;
      case "推荐": q.recommend = v.trim() || null; break;
      case "提示": q.hint = v.trim() || null; break;
      case "材料": inMaterial = true; break;
      case "选项": inOptions = true; break;
      case "确认后":
        if (q.confirm) q.badConfirm.push("（这一题有两个「确认后:」）");
        q.confirm = new Map();
        inConfirm = true;
        break;
      case "附件": q.files = []; q.at.files = i; inFiles = true; break;
      case "回答": q.answer = v.trim(); q.at.answer = i; break;
      case "想法": q.thought = v.trim(); q.at.thought = i; break;
    }
  }
  close(lines.length);
  return doc;
}

/** 整轮都点了「跳过」，也没补一句、没交材料：不交给 AI。用户当场跳完就删掉这一轮，打开时才发现的（旧库、别的设备）让用户选重新答或删除 */
export function allSkipped(doc: AskDoc): boolean {
  return doc.questions.length > 0
    && doc.questions.every(q => q.answer === SKIPPED && !q.thought.trim() && !q.files?.length);
}

/** 「重新答」：每题的回答和想法都清空 */
export const clearAnswers = (text: string) =>
  parseAsk(text).questions.reduce((out, q) => setAnswer(out, q.id, { answer: "", thought: q.thought ? "" : undefined }), text);

export function serializeAsk(doc: AskDoc): string {
  return doc.lines.map((l) => l.body + l.eol).join("");
}

const oneLine = (s: string) => s.replace(/\s*\r?\n\s*/g, " ").trim();

function setField(doc: AskDoc, q: Question, field: "回答" | "想法", value: string) {
  const idx = field === "回答" ? q.at.answer : q.at.thought;
  if (idx >= 0) {
    const l = doc.lines[idx];
    const m = /^(\s*-\s*[^:：\s]+\s*[:：])/.exec(l.body)!;
    l.body = m[1] + (value ? " " + value : "");
    return;
  }
  if (!value) return;
  // 这一行不存在：插在这题最后一个作答行后面
  const after = Math.max(q.at.answer, q.at.thought);
  const pos = after >= 0 ? after + 1 : q.at.end;
  const eol = doc.lines[Math.max(0, pos - 1)]?.eol || "\n";
  doc.lines.splice(pos, 0, { body: `- ${field}: ${value}`, eol });
  if (pos > 0 && doc.lines[pos - 1].eol === "") doc.lines[pos - 1].eol = eol;
}

/** 写一道题的回答（以及想法），返回新的文件内容 */
export function setAnswer(text: string, id: string, a: Answer): string {
  const edits: ["回答" | "想法", string][] = [["回答", oneLine(a.answer)]];
  if (a.thought !== undefined) edits.push(["想法", oneLine(a.thought)]);
  let out = text;
  for (const [field, value] of edits) {
    // 每改一行都重新解析：插入新行后，后面的行号会变
    const doc = parseAsk(out);
    const q = doc.questions.find((x) => x.id === id);
    if (!q) throw new Error(`询问文件里没有题目 ${id}`);
    setField(doc, q, field, value);
    out = serializeAsk(doc);
  }
  return out;
}

/** 追加附件：写在「- 附件:」下面已有附件的后面，两个空格缩进；已经有的不重复 */
export function addAttachments(text: string, id: string, names: string[]): string {
  const doc = parseAsk(text);
  const q = doc.questions.find((x) => x.id === id);
  if (!q || q.files === null) throw new Error(`题目 ${id} 没有附件字段`);
  const fresh = names.filter((n, i) => !q.files!.includes(n) && names.indexOf(n) === i);
  if (!fresh.length) return text;
  const after = q.at.fileLines.length ? q.at.fileLines[q.at.fileLines.length - 1] : q.at.files;
  const eol = doc.lines[after].eol || "\n";
  if (!doc.lines[after].eol) doc.lines[after].eol = eol;
  doc.lines.splice(after + 1, 0, ...fresh.map((n) => ({ body: `  - [[${n}]]`, eol })));
  return serializeAsk(doc);
}

/** 去掉一个附件：只删那一行 */
export function removeAttachment(text: string, id: string, name: string): string {
  const doc = parseAsk(text);
  const q = doc.questions.find((x) => x.id === id);
  const k = q?.files?.indexOf(name) ?? -1;
  if (!q || k < 0) return text;
  doc.lines.splice(q.at.fileLines[k], 1);
  return serializeAsk(doc);
}

export interface Plan {
  /** 下一道要答的题；null = 这一轮答完了 */
  next: Question | null;
  /** 点了「跳过」的题 */
  skipped: string[];
  total: number;
  answered: number;
  remaining: number;
}

export function plan(doc: AskDoc): Plan {
  const p: Plan = { next: null, skipped: [], total: doc.questions.length, answered: 0, remaining: 0 };
  for (const q of doc.questions) {
    if (q.answer === SKIPPED) p.skipped.push(q.id);
    else if (q.answer || q.files?.length) p.answered++; // 交了材料就算答了
    else {
      p.remaining++;
      p.next ??= q;
    }
  }
  return p;
}

/** 「上一题」：current 前面（按文件顺序）最近的一道答过的题；current 为 null（这一轮答完了）时取最后一道答过的 */
export function previousAnswered(doc: AskDoc, current: string | null): Question | null {
  const qs = doc.questions;
  const end = current === null ? qs.length : qs.findIndex((q) => q.id === current);
  for (let i = end - 1; i >= 0; i--) if (qs[i].answer || qs[i].files?.length) return qs[i];
  return null;
}

/** 一轮答完时：状态改成已答。还没答完返回 null */
export function finishRound(text: string): string | null {
  const d = parseAsk(text);
  if (plan(d).next) return null;
  if (d.statusLine >= 0) {
    const l = d.lines[d.statusLine];
    l.body = l.body.replace(/^(状态\s*[:：]\s*)([^\s#]*)/, "$1已答");
  }
  return serializeAsk(d);
}

/** iCloud 冲突副本：副本里答过、正本里还空着的题并进正本 */
export function mergeAskCopy(main: string, copy: string): string {
  const c = parseAsk(copy);
  let out = main;
  for (const q of parseAsk(main).questions) {
    const cq = c.questions.find((x) => x.id === q.id);
    if (q.files && cq?.files?.length) out = addAttachments(out, q.id, cq.files);
    if (q.answer || !cq?.answer) continue;
    out = setAnswer(out, q.id, {
      answer: cq.answer,
      thought: cq.thought || undefined,
    });
  }
  return out;
}

/** 询问文件只放在 <模块>/询问/ 下面 */
/** 整理/<模块>/询问/*.md，或者再深一层（整理/23 项目/<名>/询问/*.md） */
export const isAskPath = (path: string) => !path.includes("/归档/") && new RegExp(`^${re(TIDY)}/[^/]+/(?:[^/]+/)?询问/[^/.][^/]*\\.md$`).test(path);

export function isPending(text: string) {
  const d = parseAsk(text);
  return d.kind === "询问" && d.status === "待答";
}

/** 「名字 2.md」「名字 (冲突).md」而且同一文件夹里有「名字.md」：是冲突副本，返回正本的文件名 */
export function conflictBase(name: string, names: string[]): string | null {
  if (!name.endsWith(".md")) return null;
  return conflictCopyBase(name, names);
}

/** 待答列表里的「已答 k/n」：答过（或交了材料）的题 / 总题数 */
export function progress(doc: AskDoc): { done: number; total: number } {
  return { done: doc.questions.filter((q) => q.answer || q.files?.length).length, total: doc.questions.length };
}

/** 待答列表第二行：只写进度，不带模块名（第一行是询问文件的标题） */
export const progressLine = (done: number, total: number) => `已答 ${done}/${total}`;

/** 待答列表的顺序：答了一部分的排最前，其余按路径 */
export function pendingOrder<T extends { path: string; done: number; total: number }>(items: T[]): T[] {
  const started = (i: T) => (i.done > 0 && i.done < i.total ? 0 : 1);
  return [...items].sort((a, b) => started(a) - started(b) || a.path.localeCompare(b.path));
}

/** 答完的一轮是否正有「批改并出下一轮」排着或在跑：面板据此显示「AI 在处理你的回答…」 */
export const thinkingNext = (jobs: { action: string; param: string; status: string }[], path: string) =>
  jobs.some((j) => j.action === "批改并出下一轮" && j.param === path && j.status !== "失败");

/** 一段文字里提到的识别文字（「63/IMG_1.txt 第 1 块」）：at 是整段原样（含后面的块号、行号），file 是 .txt 的路径 */
export function txtRefs(text: string): { at: string; file: string }[] {
  const out: { at: string; file: string }[] = [];
  for (const part of text.split(/[|·：:\n]|(?:^|\s)(?:和|、)\s*|、(?=\S*\/)/u)) {
    const m = /`?([^`]+?\.txt)`?(?:\s*第\s*\d[\d\s、,，–—~-]*[块行])*/u.exec(part.trim());
    if (m) out.push({ at: m[0], file: m[1].trim() });
  }
  return out;
}

/** 材料第一行写了出处「<文件> 第 a–b 行」（导入题的材料卡）：取出文件和行号 */
export function materialSource(material: string[]): { file: string; from: number; to: number } | null {
  const m = /(?:^|·\s*)([^·]+?\.\w+)\s*第\s*(\d+)\s*[–—~-]\s*(\d+)\s*行\s*$/u.exec(material[0] ?? "");
  if (!m || +m[2] > +m[3]) return null;
  return { file: m[1].trim().replace(/^`|`$/g, ""), from: +m[2], to: +m[3] };
}
