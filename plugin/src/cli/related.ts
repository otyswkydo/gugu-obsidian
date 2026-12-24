import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { P } from "../paths";
import { tokens } from "../related";
import { codePointOrder, fileStat, readSkillText, relPath, trimSpace, walkFiles } from "./skillFiles";
import { intOption, commandArgs } from "./io";
import { insideVault } from "./skillMoves";

const skipFor = (dir: string, includeArchive = false) => (name: string) =>
  name.startsWith(".") || name === "待 AI" || (!includeArchive && name === "归档") || (dir === P.cards && name === "主题");

function note(path: string, text = readSkillText(path), title = basename(path, ".md")) {
  const front = /^---\n(.*?)\n---\n?/s.exec(text);
  const summary = trimSpace(/^摘要:[ \t]*([^\n]*)/m.exec(front?.[1] ?? "")?.[1] ?? "").replace(/^"+|"+$/g, "");
  return { summary, words: tokens(`${title}\n${text.slice(front?.[0].length ?? 0)}`) };
}

export function runRelated(args: string[]): string {
  const { vault, positionals: [input], values } = commandArgs(args, 1, {
    top: { type: "string", default: "10" },
  }, "related <笔记> [--top N] [--vault <库>]");
  const top = intOption(values.top!, "--top");
  const target = resolve(vault, input);
  if (!fileStat(target)?.isFile()) throw new Error(`找不到笔记：${input}`);
  const docs = new Map<string, ReturnType<typeof note>>();
  for (const dir of [P.ideas, P.notes, P.cards]) {
    for (const path of walkFiles(join(vault, dir), skipFor(dir))) {
      if (path.endsWith(".md") && basename(path) !== "索引.md") docs.set(path, note(path));
    }
  }
  if (!docs.has(target)) docs.set(target, note(target));
  const frequency = new Map<string, number>();
  for (const { words } of docs.values()) {
    for (const w of words) frequency.set(w, (frequency.get(w) ?? 0) + 1);
  }
  const mine = docs.get(target)!.words;
  const rows = [];
  for (const [path, { summary, words }] of docs) {
    if (path === target) continue;
    const shared = [...words].filter((word) => mine.has(word)).sort((a, b) => frequency.get(a)! - frequency.get(b)! || codePointOrder(a, b));
    const score = shared.reduce((sum, word) => {
      const count = frequency.get(word)!;
      return count < docs.size ? sum + Math.log(1 + docs.size / count) : sum;
    }, 0);
    if (score > 0) rows.push({ score, path: relPath(vault, path), summary, shared });
  }
  return rows.sort((a, b) => b.score - a.score || codePointOrder(a.path, b.path)).slice(0, top)
    .map(({ score, path, summary, shared }) => `${score.toFixed(1)}\t${path}\t${summary}\t${shared.slice(0, 5).join("、")}`).join("\n");
}

/** search 默认搜的目录：知识、经历、想法卡、想法、笔记 */
const SEARCH_DIRS = [P.knowledge, P.experience, P.cards, P.ideas, P.notes];

/** 按关键词搜库里的笔记（给 AI 用，代替整张索引）：关键词用空格隔开，整词命中按稀有程度加分，命中摘要算两倍、标题算三倍；
 *  整词没命中的再按两字片段算一点分，换个说法也能排上来。输出「分数 \t 路径 \t 摘要 \t 命中词」，最多 top 行 */
export function runSearch(args: string[]): string {
  const { vault: given, positionals: [query], values } = commandArgs(args, 1, {
    top: { type: "string", default: "10" },
    dir: { type: "string" },
    archived: { type: "boolean", default: false },
  }, "search \"<关键词 …>\" [--dir <库内目录>] [--archived] [--top N] [--vault <库>]");
  // 库路径先取真实路径，库内链接是否指到库外才比得准（macOS 的 /tmp 本身就是链接）
  const vault = realpathSync(given);
  const top = intOption(values.top!, "--top");
  if (top < 1) throw new Error("--top 必须是正整数");
  if (values.dir && !(insideVault(vault, resolve(vault, values.dir)) && fileStat(resolve(vault, values.dir))?.isDirectory())) throw new Error(`找不到目录（须在库内）：${values.dir}`);
  const keywords = [...new Set(query.toLowerCase().split(/[\p{White_Space},，、]+/u).filter(Boolean))];
  if (!keywords.length) throw new Error("请给出关键词");
  const docs: { path: string; title: string; head: string; body: string; summary: string; words: Set<string> }[] = [];
  const addDoc = (path: string, titleName = basename(path, ".md")) => {
    if (!path.endsWith(".md") || basename(path) === "索引.md" || !insideVault(vault, path)) return;
    let text: string;
    try { text = readSkillText(path); } catch { return; }
    const { summary, words } = note(path, text, titleName);
    docs.push({ path, summary, words, title: titleName.toLowerCase(), head: `${titleName}\n${summary}`.toLowerCase(), body: text.toLowerCase() });
  };
  for (const dir of values.dir ? [values.dir] : SEARCH_DIRS) {
    for (const path of walkFiles(join(vault, dir), skipFor(dir, Boolean(values.dir && values.archived)))) {
      // 链到库外的文件不读；读不出来的（编码坏了、同步中被移走）跳过这一篇，不中断整次搜索
      addDoc(path);
    }
  }
  if (!values.dir && values.archived) {
    const archiveDir = join(vault, P.projects, "归档");
    for (const path of walkFiles(archiveDir, (name) => name.startsWith(".") || name === "待 AI")) {
      if (basename(path) === "日志.md") addDoc(path, basename(dirname(path)));
    }
  }
  const idf = (count: number) => Math.log(1 + docs.length / Math.max(1, count));
  const phraseIdf = new Map(keywords.map((k) => [k, idf(docs.filter((d) => d.body.includes(k) || d.head.includes(k)).length)]));
  // 两字片段去掉带虚字的（「的词」这类片段到处都有，只会带来噪音）
  const pieces = new Set([...tokens(keywords.join(" "))].filter((w) => !/[的了是在和与也都]/u.test(w)));
  const pieceIdf = new Map([...pieces].map((w) => [w, idf(docs.filter((d) => d.words.has(w)).length)]));
  const rows = [];
  for (const d of docs) {
    const hits = keywords.filter((k) => d.head.includes(k) || d.body.includes(k));
    let score = hits.reduce((sum, k) => sum + phraseIdf.get(k)! * (d.title.includes(k) ? 3 : d.head.includes(k) ? 2 : 1), 0);
    const partial = [...pieces].filter((w) => d.words.has(w) && !hits.some((k) => k.includes(w)));
    score += partial.reduce((sum, w) => sum + pieceIdf.get(w)! * 0.3, 0);
    if (score > 0) rows.push({ score, path: relPath(vault, d.path), summary: d.summary, hits: [...hits, ...partial] });
  }
  return rows.sort((a, b) => b.score - a.score || codePointOrder(a.path, b.path)).slice(0, top)
    .map(({ score, path, summary, hits }) => `${score.toFixed(1)}\t${path}\t${summary}\t${hits.slice(0, 5).join("、")}`).join("\n");
}
