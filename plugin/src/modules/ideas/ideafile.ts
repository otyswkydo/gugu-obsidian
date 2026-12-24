import { diffDays } from "../../day";
import { isIndex } from "../../files";
import { P } from "../../paths";
import { readFrontmatter } from "../../frontmatter";
// 想法模块（我的/想法）的读写，格式见 系统/技能/note-organizer/references/formats.md。

export interface QA {
  q: string;
  a: string;
  /** 这道题加上的日期（Q 行末尾的 <!--加于 YYYY-MM-DD-->）；没写就是 null */
  since: string | null;
  /** Q 后面有没有 **A：** 行（格式检查用） */
  hasA: boolean;
}
/** 满 8 周没答，这张卡暂停自动加题 */
const PAUSE_DAYS = 56;
/** 每张卡最多 3 道未答题 */
const MAX_OPEN = 3;
const SINCE = /\s*<!--\s*加于\s*(\d{4}-\d{2}-\d{2})\s*-->\s*$/;
const parseQ = (rest: string) => {
  const m = SINCE.exec(rest);
  return { q: (m ? rest.slice(0, m.index) : rest).trim(), since: m ? m[1] : null };
};
export interface IdeaNote {
  kind: string | null;
  thought: string;
  quotes: { source: string; text: string }[];
  questions: QA[];
}

const Q_MARK = /^\*\*Q[：:]\*\*\s?(.*)$/;
const A_MARK = /^\*\*A[：:]\*\*\s?(.*)$/;

function split(text: string) {
  const lines = text.split(/\r?\n/);
  return { lines, ...readFrontmatter(lines) };
}

/** 各个 ## 小标题下面的行 */
function sections(lines: string[], from: number) {
  const out = new Map<string, string[]>();
  let cur = "";
  for (let i = from; i < lines.length; i++) {
    const h = /^##\s+(.+?)\s*$/.exec(lines[i]);
    if (h) {
      cur = h[1];
      out.set(cur, []);
    } else if (cur) out.get(cur)!.push(lines[i]);
  }
  return out;
}

function questions(lines: string[]): QA[] {
  const qs: QA[] = [];
  for (const l of lines) {
    const q = Q_MARK.exec(l.trim());
    if (q) qs.push({ ...parseQ(q[1]), a: "", hasA: false });
    const a = A_MARK.exec(l.trim());
    if (a && qs.length) {
      qs[qs.length - 1].a = a[1].trim();
      qs[qs.length - 1].hasA = true;
    }
  }
  return qs;
}

export function parseIdeaWithMeta(text: string): { note: IdeaNote; resumed: string } {
  const { lines, fm, body } = split(text);
  const secs = sections(lines, body);
  const quotes: { source: string; text: string }[] = [];
  const raw = secs.get("我的原话") ?? secs.get("相关原话") ?? [];
  for (let i = 0; i < raw.length; i++) {
    const s = /^\*\*\[\[([^\]|]+)(?:\|[^\]]*)?\]\]\*\*/.exec(raw[i].trim());
    const next = raw[i + 1]?.trim() ?? "";
    if (s && next.startsWith(">")) quotes.push({ source: s[1], text: next.replace(/^>\s?/, "") });
  }
  return {
    note: {
      kind: fm["类型"] ?? null,
      thought: (secs.get("我的想法") ?? []).map((l) => l.trim()).filter(Boolean).join("\n"),
      quotes,
      questions: questions(secs.get("继续思考") ?? []),
    },
    resumed: fm["继续于"] ?? "",
  };
}

export function parseIdeaNote(text: string): IdeaNote {
  return parseIdeaWithMeta(text).note;
}

/** 今天这张卡：同一天固定（日期做种子），shift 是「换一张」点了几次；优先挑还有没回答的问题的卡 */
/** 今天看哪张想法卡：有没答问题的卡按路径排成一圈（都答完了就全部卡），从按日期算的那张起，往后翻 shift 张（可以是负的，往回翻）。
 *  返回这张在圈里是第几张（从 0 数）和一圈几张 */
export function pickCard(cards: { path: string; open: number }[], day: string, shift: number): { path: string; i: number; n: number } | null {
  if (!cards.length) return null;
  const pool = cards.filter((c) => c.open > 0);
  const list = (pool.length ? pool : cards).map((c) => c.path).sort();
  let h = 0;
  for (const ch of day) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const n = list.length;
  const i = (((h + shift) % n) + n) % n;
  return { path: list[i], i, n };
}

/** 一句话摘要：跳过属性、标题、太短的行，去掉列表和引用符号，截到第一句（最多 38 个字） */
export function oneSentence(text: string): string {
  const { lines, body } = split(text);
  for (const raw of lines.slice(body)) {
    const l = raw.trim().replace(/^[-*>]\s*/, "").replace(/^\*\*\[\[.*?\]\]\*\*$/, "").trim();
    if (!l || l.startsWith("#") || l.startsWith("![[") || l.length < 8) continue;
    const end = /[。！？!?]/.exec(l);
    const s = end ? l.slice(0, end.index + 1) : l;
    return s.length > 38 ? s.slice(0, 38) + "…" : s;
  }
  return "";
}

/** 随机卡片的来源：我的/想法下所有 Markdown，排除卡片、问答和索引。 */
export function isRandomNote(path: string): boolean {
  return path.startsWith(`${P.ideas}/`) && path.endsWith(".md") && !isIndex(path);
}

/** 我的/想法下随机挑 n 篇，同一个 seed 结果固定。 */
export function pickNotes<T extends { path: string }>(files: T[], n: number, seed: string): T[] {
  const hash = (x: string) => {
    let h = 2166136261;
    for (let i = 0; i < x.length; i++) h = Math.imul(h ^ x.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  return files
    .filter((f) => isRandomNote(f.path))
    .map((f) => ({ f, k: hash(seed + "|" + f.path) }))
    .sort((a, b) => a.k - b.k)
    .slice(0, n)
    .map((x) => x.f);
}


/** 按已解析的想法卡与继续于日期计算未答题和暂停状态 */
export function cardStateOf(n: IdeaNote, resumed: string, today: string): { open: QA[]; paused: boolean } {
  const open = n.questions.filter((x) => !x.a);
  const paused = open.some((x) => {
    if (!x.since) return false;
    const base = resumed > x.since ? resumed : x.since;
    return diffDays(today, base) >= PAUSE_DAYS;
  });
  return { open, paused };
}

/** 这张卡有几道未答题、是不是暂停了自动加题（最老的未答题从「加于」或「继续于」里较晚的那天算起，满 8 周） */
export function cardState(text: string, today: string): { open: QA[]; paused: boolean } {
  const { note, resumed } = parseIdeaWithMeta(text);
  return cardStateOf(note, resumed, today);
}

/** 手动继续：属性里写 继续于: 今天，暂停重新从今天算 8 周 */
export function resumeCard(text: string, today: string): string {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return `---\n继续于: ${today}\n---\n${text}`;
  let end = 1;
  while (end < lines.length && lines[end].trim() !== "---") end++;
  const at = lines.findIndex((l, i) => i > 0 && i < end && /^继续于\s*[:：]/.test(l));
  if (at >= 0) lines[at] = `继续于: ${today}`;
  else lines.splice(end, 0, `继续于: ${today}`);
  return lines.join("\n");
}

/** 跳过并归档一道未答题：从「继续思考」里拿掉，记进末尾的「## 已跳过」 */
export function skipQuestion(text: string, q: string, today: string): string {
  const lines = text.split("\n");
  let cur = "";
  for (let i = 0; i < lines.length; i++) {
    const h = /^##\s+(.+?)\s*$/.exec(lines[i].replace(/\r$/, ""));
    if (h) cur = h[1];
    if (cur !== "继续思考") continue;
    const m = Q_MARK.exec(lines[i].replace(/\r$/, "").trim());
    if (!m || parseQ(m[1]).q !== q.trim()) continue;
    let end = i + 1;
    while (end < lines.length && !Q_MARK.test(lines[end].trim()) && !/^##\s/.test(lines[end])) end++;
    lines.splice(i, end - i);
    const out = lines.join("\n").replace(/\s+$/, "");
    const note = `- ${q.trim()}（跳过于 ${today}）`;
    return out.includes("\n## 已跳过") ? `${out}\n${note}\n` : `${out}\n\n## 已跳过\n\n${note}\n`;
  }
  throw new Error("文件里找不到这个问题（可能刚被 AI 整理过），刷新一下再试");
}

/** 想法卡的格式问题（lint 用）：标题、问答格式、未答题上限、出处链接 */
export function cardIssues(text: string): string[] {
  const out: string[] = [];
  const { lines, body } = split(text);
  const secs = sections(lines, body);
  if (!secs.has("我的想法")) out.push("缺「我的想法」标题");
  const n = parseIdeaNote(text);
  if (n.questions.some((x) => !x.hasA)) out.push("有问题缺 **A：** 行");
  const open = n.questions.filter((x) => !x.a).length;
  if (open > MAX_OPEN) out.push(`未答题 ${open} 道，超过 ${MAX_OPEN} 道`);
  const raw = secs.get("我的原话") ?? [];
  const quoted = raw.filter((l) => l.trim().startsWith(">")).length;
  if (!quoted) out.push("「我的原话」里没有引文");
  else if (n.quotes.length < quoted) out.push("有原话没有出处链接（加粗的 [[笔记名]] 要在引文上一行）");
  return out;
}
