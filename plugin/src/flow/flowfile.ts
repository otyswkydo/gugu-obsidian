// 流程台的文件格式（见 template/整理/25 流程/索引.md）。纯函数。
//   整理/25 流程/<名>/流程.md：属性 节拍（天）；## 步骤 每行「- 名 | 上限: n | 缓冲: n | 完成: …」；
//     ## 清单 下按 ### <步骤> 分节（#152：不再有 ## 做法、## 改进记录；旧文件里的改进记录照读不报错）
//   整理/25 流程/<名>/流转.md：只追加「- YYYY-MM-DD <卡片名>：<旧步骤> → <新步骤>」，只有电脑上的插件写；归档时记「<最后一步> → 归档」
//   卡片（#152）：整理/25 流程/<名>/<题目>/ 一个文件夹 + 同名导航页 <题目>.md（属性 步骤: <步骤名>；旧卡没有 步骤: 的算在第一列）。
//     不建步骤文件；导航页里 <!-- lifesystem:nav --> 到 <!-- /lifesystem:nav --> 之间由插件重写。做完整个文件夹移到 <名>/归档/。
//   池子：第一步带 缓冲: 的流程，第一列就是选题池（评估: 模糊 / 可做 / 搁置 只在池里显示；不进流转统计、不算卡住）。步骤名不写死。
//   属性 技能: <技能名>（流程.md）：这个流程用的技能，流程台上点开跳到 系统/技能/<名>/SKILL.md

import { linkTarget, setFrontmatter, parseFrontmatter, unquote } from "../frontmatter";
import { P, re } from "../paths";

export const FLOW_DIR = P.flows;
/** 一张卡第一次进流转记录时的「旧步骤」 */
export const START = "开始";
/** 归档时流转记的「新步骤」：一次产出（节拍按它算） */
export const ARCHIVED = "归档";

interface Step {
  name: string;
  cap: number | null;
  buffer: number | null;
  done: string | null;
}

export interface Flow {
  /** 文件夹名，也是卡片属性 流程: 的值 */
  name: string;
  path: string;
  title: string;
  beat: number | null;
  /** 这个流程用的技能名（属性 技能:）；没写 = null */
  skill: string | null;
  outDir: string | null;
  steps: Step[];
  checklists: Map<string, string[]>;
  improvements: string[];
}

export const flowPath = (name: string) => `${FLOW_DIR}/${name}/流程.md`;
export const transPath = (name: string) => `${FLOW_DIR}/${name}/流转.md`;
export const isFlowPath = (p: string) => new RegExp(`^${re(FLOW_DIR)}/[^/]+/流程\\.md$`).test(p);
export const flowNameOf = (p: string) => p.slice(FLOW_DIR.length + 1).split("/")[0];
/** 池子：第一步带 缓冲: 时就是它的名字，否则 null */
export const poolStep = (f: Flow) => (f.steps[0] && f.steps[0].buffer !== null ? f.steps[0].name : null);
export const lastStep = (f: Flow) => f.steps[f.steps.length - 1]?.name ?? null;

const num = (s: string | undefined) => {
  const n = s === undefined ? NaN : parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

function parseStep(line: string): Step | null {
  const m = /^\s*[-*]\s+(.+?)\s*$/.exec(line);
  if (!m) return null;
  const [head, ...opts] = m[1].split("|").map((s) => s.trim());
  if (!head) return null;
  const o: Record<string, string> = {};
  for (const x of opts) {
    const kv = /^([^:：]+)[:：]\s*(.*)$/.exec(x);
    if (kv) o[kv[1].trim()] = kv[2].trim();
  }
  return { name: head, cap: num(o["上限"]), buffer: num(o["缓冲"]), done: o["完成"] || null };
}

/** 读流程文件；没有 ## 步骤 或一步都没有 → null（只是清单，不是流程台）。
 *  issues 收集流程台清单里没放进「### 步骤名」分节、因此读不到的行（validate 用；普通流程的清单平铺，不报） */
export function parseFlow(text: string, name: string, issues?: string[]): Flow | null {
  const lines = text.split(/\r?\n/);
  const { fm, end } = parseFrontmatter(text);
  const f: Flow = { name, path: flowPath(name), title: "", beat: num(fm["节拍"]), skill: unquote(fm["技能"] ?? "").trim() || null, outDir: unquote(fm["产物目录"] ?? "").trim() || null, steps: [], checklists: new Map(), improvements: [] };
  let section = "";
  let sub = "";
  const loose: number[] = [];
  const heads: [string, number][] = [];
  for (let i = end; i < lines.length; i++) {
    const l = lines[i];
    if (!f.title && /^#\s+/.test(l)) {
      f.title = l.replace(/^#\s+/, "").trim();
      continue;
    }
    if (/^##\s+/.test(l)) {
      section = l.replace(/^##\s+/, "").trim();
      sub = "";
      continue;
    }
    if (section === "清单" && /^###\s+/.test(l)) {
      sub = l.replace(/^###\s+/, "").trim();
      if (sub) heads.push([sub, i + 1]);
      continue;
    }
    if (section === "步骤") {
      const s = parseStep(l);
      if (s) f.steps.push(s);
    } else if (section === "清单" && !sub && /^\s*[-*]\s+\S/.test(l)) {
      loose.push(i + 1);
    } else if (section === "清单" && sub) {
      const c = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/.exec(l);
      if (c && c[1] !== "……") {
        if (!f.checklists.has(sub)) f.checklists.set(sub, []);
        f.checklists.get(sub)!.push(c[1]);
      }
    } else if (section === "改进记录") {
      const c = /^\s*[-*]\s+(.+?)\s*$/.exec(l);
      if (c) f.improvements.push(c[1]);
    }
  }
  if (!f.steps.length) return null;
  for (const n of loose) issues?.push(`第 ${n} 行：「清单」下请先写「### 步骤名」再列条目`);
  for (const [head, n] of heads) {
    if (!f.steps.some((step) => step.name === head)) issues?.push(`第 ${n} 行：清单分节「${head}」要和「步骤」里的步骤名一致`);
  }
  if (!f.title) f.title = name;
  return f;
}

/** 节拍写回 流程.md：只改属性里 节拍: 这一行；null（不固定）= 删掉这一行。天数必须是 1–60 的整数 */
export function withBeat(text: string, beat: number | null): string {
  if (beat !== null && !(Number.isInteger(beat) && beat >= 1 && beat <= 60)) throw new Error("节拍要填 1–60 的整数天数");
  return setFrontmatter(text, { 节拍: beat === null ? null : String(beat) });
}

export const skillPath = (f: Flow) => (f.skill ? `${P.skills}/${f.skill}/SKILL.md` : null);

// ---- 卡片 ----

export interface CardInfo {
  /** 导航页路径 */
  path: string;
  /** 卡片名：文件夹名（= 导航页文件名） */
  name: string;
  /** 属性 步骤:；旧卡没写 = null（算在第一列） */
  step: string | null;
  /** 评估: 模糊 / 可做 / 搁置 */
  assess: string | null;
  /** 旧卡残留的 状态:（只认 搁置） */
  status: string | null;
  /** 属性 项目:（大事关联的项目名）；没写 = null */
  project: string | null;
}

export type Fm = Record<string, unknown> | undefined | null;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : null);
/** 「[[菜谱到视频]]」「菜谱到视频」「[[路径/<名>/项目|别名]]」都认；CLI 读原文时带的引号也去掉 */
export const linkName = (v: unknown) => {
  const parts = linkTarget(str(v) ?? "").split("/").map((x) => x.trim());
  let name = parts.pop() ?? "";
  if (name === "项目" && parts.length) name = parts.pop()!; // [[整理/23 项目/<名>/项目]] → <名>
  return name || null;
};

export const cardName = (path: string) => path.replace(/\.md$/, "").split("/").pop() ?? path;
/** 文件名清洗：去掉 \ / : * ? " < > | # ^ [ ]，合并空白，去掉首尾的点和空格；可能得到空串 */
export const cleanName = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "");
export const folderOf = (p: string) => p.slice(0, p.lastIndexOf("/"));

export const isCardFolder = (name: string) => name !== "归档" && name !== "参考";

/** 属于这个流程的导航页：<流程>/<题目>/<题目>.md（归档里的不算）；属性 流程: 写了别的流程的不算 */
export function flowCards(flow: Flow, files: { path: string; fm: Fm }[]): CardInfo[] {
  const dir = `${FLOW_DIR}/${flow.name}/`;
  const isNav = (p: string) => {
    if (!p.startsWith(dir)) return false;
    const parts = p.slice(dir.length).split("/");
    return parts.length === 2 && isCardFolder(parts[0]) && parts[1] === `${parts[0]}.md`;
  };
  const cards: CardInfo[] = [];
  for (const { path, fm } of files) {
    if (!fm || !isNav(path)) continue;
    const own = linkName(fm["流程"]);
    if (own !== null && own !== flow.name) continue;
    cards.push({ path, name: cardName(path), step: str(fm["步骤"]), assess: str(fm["评估"]), status: str(fm["状态"]), project: linkName(fm["项目"]) });
  }
  return cards.sort((a, b) => a.name.localeCompare(b.name, "zh"));
}

// ---- 流转记录 ----

export interface Transition {
  date: string;
  card: string;
  from: string;
  to: string;
}

const TRANS = /^\s*-\s+(\d{4}-\d{2}-\d{2})\s+(.+?)[：:]\s*(.+?)\s*(?:→|->)\s*(.+?)\s*$/;

export function parseTransitions(text: string | null): Transition[] {
  const out: Transition[] = [];
  for (const l of (text ?? "").split(/\r?\n/)) {
    const m = TRANS.exec(l);
    if (m) out.push({ date: m[1], card: m[2].trim(), from: m[3].trim(), to: m[4].trim() });
  }
  return out;
}

/** 只改流转行里的卡片名，保留其余内容和原换行。 */
export function renameInTransitions(text: string | null, from: string, to: string): string | null {
  if (text === null) return null;
  let changed = false;
  const out = text.split(/(\r\n|\n|\r)/).map((part, i) => {
    if (i % 2) return part;
    const m = TRANS.exec(part);
    if (!m || m[2].trim() !== from) return part;
    const dateEnd = part.indexOf(m[1]) + m[1].length;
    const start = part.indexOf(m[2], dateEnd);
    const leading = m[2].match(/^\s*/)?.[0] ?? "";
    const trailing = m[2].match(/\s*$/)?.[0] ?? "";
    changed = true;
    return part.slice(0, start) + leading + to + trailing + part.slice(start + m[2].length);
  }).join("");
  return changed ? out : null;
}

export function lastSteps(trans: Transition[]): Map<string, Transition> {
  const last = new Map<string, Transition>();
  for (const t of trans) last.set(t.card, t); // 只追加，后写的在后面
  return last;
}

/** 哪些卡的 步骤 和流转记录里它最后一步不一样：要补记的行。第一次出现的卡记「开始 → 它的步骤」；
 *  池子里还没进过流转的卡不记（拖回池子的照记，好关掉上一步的停留） */
export function pendingTransitions(flow: Flow, cards: CardInfo[], trans: Transition[], today: string): Transition[] {
  const last = lastSteps(trans);
  const pool = poolStep(flow);
  const out: Transition[] = [];
  for (const c of cards) {
    if (!c.step) continue;
    const prev = last.get(c.name);
    if (prev?.to === c.step) continue;
    if (!prev && c.step === pool) continue;
    const from = prev ? prev.to : START;
    out.push({ date: today, card: c.name, from, to: c.step });
  }
  return out;
}

const HEADER = (name: string) => `---\n类型: 流转\n摘要: ${name} 的卡片每走一步记一行（插件写，只追加）\n---\n\n`;

/** 往流转记录末尾追加几行（没有文件就带上头部新建） */
export function appendLines(cur: string | null, flowName: string, add: Transition[]): string {
  const lines = add.map((t) => `- ${t.date} ${t.card}：${t.from} → ${t.to}`).join("\n") + "\n";
  if (cur === null || !cur.trim()) return HEADER(flowName) + lines;
  return cur.replace(/\s+$/, "") + "\n" + lines;
}
