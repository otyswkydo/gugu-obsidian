// 相关度分词与预计算相关资产（决定 10）：供 cli related/search、规划询问、新建流程卡共用。
// 纯 TS、不引 Node 模块，手机端可用。
import { isIndex } from "./files";
import { P, re, under } from "./paths";
import { isArchivedProjectFile } from "./modules/projects/projfile";
import type { Store } from "./store";
import { codePointOrder } from "./vault/scan";

const STOP_CHARS = new Set("我们你们他们这个那个一个一种什么怎么可以因为所以但是如果还是已经没有不是就是自己觉得时候东西事情");
const SKIP_DIRS = new Set(["待 AI", "归档"]);
const NAV_BLOCK = /<!-- lifesystem:nav -->[\s\S]*?<!-- \/lifesystem:nav -->/g;
const RELATED_SECTION = /^##[ \t]+相关[ \t]*$(?:\n(?:(?!^##[ \t])[\s\S])*)?/gm;

/** 从正文提取两字中文片段和 3 字符以上英文词（跳过双链和全虚字对）。 */
export function tokens(source: string): Set<string> {
  const text = source.replace(/!?\[\[[^\]]*\]\]/g, " ");
  const words = new Set<string>();
  for (const segment of text.match(/[一-鿿]+/g) ?? []) {
    for (let i = 0; i + 1 < segment.length; i++) {
      if (!(STOP_CHARS.has(segment[i]) && STOP_CHARS.has(segment[i + 1]))) words.add(segment.slice(i, i + 2));
    }
  }
  for (const word of text.match(/[A-Za-z][A-Za-z0-9]{2,}/g) ?? []) words.add(word.toLowerCase());
  return words;
}

type RelatedSource = "知识" | "经历" | "想法卡" | "想法" | "做过的项目" | "流程参考" | "以前的卡";

export interface RelatedAsset {
  path: string;
  source: RelatedSource;
  reason: string;
  score: number;
}

interface FindRelatedOptions {
  /** 新建流程台卡片时传入当前流程名，同时检索同一流程台以前做过的相似卡 */
  flowName?: string;
  /** 排除的文件路径（例如刚新建的卡片自身） */
  excludePath?: string;
  /** 每种来源最多取几条（默认 3） */
  perSource?: number;
  /** 总共最多取几条（默认 10） */
  maxTotal?: number;
}

interface Candidate {
  path: string;
  source: RelatedSource;
  /** 附加词（流程参考带上所属流程名，方便按流程主题命中） */
  extra?: string;
}

const hasHidden = (parts: string[]) => parts.some((p) => p.startsWith("."));
const hasSkippedDir = (parts: string[], skipArchive = true) =>
  parts.slice(0, -1).some((dir) => (skipArchive ? SKIP_DIRS.has(dir) : dir === "待 AI"));

function classifyAsset(path: string, flowName?: string): Candidate | null {
  if (!path.endsWith(".md") || isIndex(path)) return null;
  const parts = path.split("/");
  if (hasHidden(parts)) return null;
  if (under(path, P.knowledge)) return hasSkippedDir(parts) ? null : { path, source: "知识" };
  if (under(path, P.experience)) return hasSkippedDir(parts) ? null : { path, source: "经历" };
  if (under(path, P.cards) && !under(path, P.topics)) return hasSkippedDir(parts) ? null : { path, source: "想法卡" };
  // 用户自己的想法原文（摘抄/ 是别人的话，不算）；做完归档的项目
  if (under(path, P.ideas)) return path.slice(P.ideas.length + 1).includes("/") ? null : { path, source: "想法" };
  if (isArchivedProjectFile(path)) return { path, source: "做过的项目", extra: parts[parts.length - 2] };
  if (!under(path, P.flows)) return null;
  const rel = path.slice(P.flows.length + 1).split("/");
  if (rel.length >= 3 && rel[1] === "参考") {
    return hasSkippedDir(parts) ? null : { path, source: "流程参考", extra: rel[0] };
  }
  if (!flowName || rel[0] !== flowName || hasSkippedDir(parts, false)) return null;
  // 同一流程台进行中的卡：<流程>/<题目>/<题目>.md
  if (rel.length === 3 && rel[1] !== "归档" && rel[1] !== "参考" && rel[2] === `${rel[1]}.md`) {
    return { path, source: "以前的卡" };
  }
  // 同一流程台已归档的卡：<流程>/归档/<题目[ N]>/<题目>.md
  if (rel.length === 4 && rel[1] === "归档") {
    const title = rel[3].slice(0, -3);
    if (rel[2] === title || new RegExp(`^${re(title)} \\d+$`).test(rel[2])) return { path, source: "以前的卡" };
  }
  return null;
}

function parseMeta(text: string): { summary: string; tags: string; body: string } {
  const norm = text.replace(/\r\n?/g, "\n");
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(norm);
  const fm = front?.[1] ?? "";
  const summary = (/^摘要:[ \t]*([^\n]*)/m.exec(fm)?.[1] ?? "").trim().replace(/^"+|"+$/g, "");
  const tags = (/^tags:[ \t]*([^\n]*)/m.exec(fm)?.[1] ?? "").trim();
  return { summary, tags, body: norm.slice(front?.[0].length ?? 0) };
}

function buildReason(summary: string, shared: string[]): string {
  const terms = shared.slice(0, 3).join("、");
  const clean = summary.replace(/\s+/g, " ").trim().replace(/[。；;]+$/u, "");
  if (!clean) return `都提到：${terms}`;
  const chars = [...clean];
  const clipped = chars.length > 48 ? chars.slice(0, 48).join("") + "…" : clean;
  return `${clipped}（提到：${terms}）`;
}

/** 按相关度算法（IDF 加权词重叠，标题词双倍权重）从库里挑出相关资产。 */
export async function findRelatedAssets(store: Store, query: string, opts: FindRelatedOptions = {}): Promise<RelatedAsset[]> {
  const mine = tokens(query);
  if (!mine.size) return [];
  const candidates: Candidate[] = [];
  for (const path of store.allPaths()) {
    if (path === opts.excludePath) continue;
    const c = classifyAsset(path, opts.flowName);
    if (c) candidates.push(c);
  }
  if (!candidates.length) return [];

  const texts = await Promise.all(candidates.map((c) => store.readCached(c.path).catch(() => null)));
  const docs: { path: string; source: RelatedSource; summary: string; titleWords: Set<string>; words: Set<string> }[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const raw = texts[i];
    if (raw === null) continue;
    const c = candidates[i];
    const { summary, tags, body } = parseMeta(raw);
    const cleanedBody = c.source === "以前的卡" ? body.replace(NAV_BLOCK, " ").replace(RELATED_SECTION, " ") : body;
    const name = c.path.slice(c.path.lastIndexOf("/") + 1, -3);
    const titleWords = tokens([name, c.extra ?? ""].join("\n"));
    const words = tokens([name, c.extra ?? "", summary, tags, cleanedBody].join("\n"));
    if (words.size) docs.push({ path: c.path, source: c.source, summary, titleWords, words });
  }
  if (!docs.length) return [];

  const frequency = new Map<string, number>();
  for (const { words } of docs) {
    for (const w of words) frequency.set(w, (frequency.get(w) ?? 0) + 1);
  }
  const ranked: RelatedAsset[] = [];
  for (const d of docs) {
    const shared = [...d.words]
      .filter((w) => mine.has(w))
      .sort((a, b) => frequency.get(a)! - frequency.get(b)! || codePointOrder(a, b));
    if (!shared.length) continue;
    const score = shared.reduce(
      (sum, w) => sum + Math.log(1 + docs.length / frequency.get(w)!) * (d.titleWords.has(w) ? 2 : 1),
      0,
    );
    if (score > 0) ranked.push({ path: d.path, source: d.source, reason: buildReason(d.summary, shared), score });
  }
  ranked.sort((a, b) => b.score - a.score || codePointOrder(a.path, b.path));

  const perSource = opts.perSource ?? 3;
  const maxTotal = opts.maxTotal ?? 10;
  const picked: RelatedAsset[] = [];
  const counts = new Map<RelatedSource, number>();
  for (const item of ranked) {
    if (picked.length >= maxTotal) break;
    const n = counts.get(item.source) ?? 0;
    if (n >= perSource) continue;
    counts.set(item.source, n + 1);
    picked.push(item);
  }
  return picked;
}

/** 格式化为询问或流程卡里的「## 相关」一节；空列表返回空串。 */
export function formatRelatedSection(items: readonly RelatedAsset[]): string {
  if (!items.length) return "";
  return "## 相关\n" + items
    .map((item) => `- [[${item.path.replace(/\.md$/u, "")}]] 来源：${item.source} · ${item.reason}`)
    .join("\n");
}
