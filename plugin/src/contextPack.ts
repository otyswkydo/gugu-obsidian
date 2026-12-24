// 上下文包纯函数（#201 出口）：供 .lifesystem/cli.mjs context 用（插件里的「复制给 AI」只给指引，见 ai/handoff.ts）。
// 零 Node 依赖，手机端可用；只读，不写任何文件。
// 四种包：me（关于我）、topic（主题）、experience（经历）、project（项目）。
// 规则：日记和开放问题一律不进包（含别处引用到它们的那一句）；统一脱敏；超 12000 字从最旧截断并注明。
import { portraitOutput } from "./cli/portrait";
import { shownDomains } from "./domains";
import { isIndex } from "./files";
import { parseFrontmatter, unquote } from "./frontmatter";
import { oneSentence, parseIdeaNote } from "./modules/ideas/ideafile";
import { isExperiencePath, parseExperienceMeta } from "./modules/projects/experienceFile";
import { logPath } from "./modules/projects/logfile";
import { captureProjectName, currentStage, isArchivedProjectFile, isProjectFile, parseProject } from "./modules/projects/projfile";
import { F, P, re, under } from "./paths";
import { tokens } from "./related";
import { codePointOrder } from "./vault/scan";
import { noteTags } from "./vault/topicsBuilder";

export type ContextKind = "me" | "topic" | "experience" | "project";

export interface ContextSource {
  /** 库内所有 Markdown 相对路径（使用 `/` 分隔） */
  paths: readonly string[];
  /** 按库内相对路径读文件；不存在返回 null */
  read(rel: string): string | null;
}

export interface ContextOptions {
  today: string;
  /** 库根绝对路径（用于脱敏；可传多份例如符号链接解析前后的路径） */
  vaultRoot?: string | null;
  vaultRoots?: readonly string[];
  /** 最大字数（按码点），默认 12000 */
  maxLength?: number;
}

export type ContextResult =
  | { ok: true; text: string; truncated: number }
  | { ok: false; error: string; suggestions: string[] };

export interface RedactOptions {
  vaultRoot?: string | null;
  vaultRoots?: readonly string[];
  /** 库内日记、开放问题文件的路径和文件名（无扩展名），用来识别短双链引用 */
  privateRefs?: ReadonlySet<string>;
}

const MAX_LENGTH = 12000;
const MAX_TOPIC_PER_KIND = 8;
const MAX_EXPERIENCES = 10;
const MAX_LOG_LINES = 5;
const MAX_SUGGESTIONS = 5;
const GEN_MARK = "<!-- 以下由脚本生成，不要手改 -->";

const PRIVATE_DIRS = [P.diary, P.openq, P.qaOpenq] as const;
const PRIVATE_PATH_RE = new RegExp(`(?:${PRIVATE_DIRS.map(re).join("|")})(?:/|$|[\\]\\s|#>）)】"'，。；：])`, "u");
const DIARY_DATE_LINK = /^\d{4}-\d{2}-\d{2}$/;
const WIKILINK_RE = /!?\[\[([^\]]+)\]\]/g;

const cpLen = (s: string) => [...s].length;
const cpSlice = (s: string, n: number) => [...s].slice(0, n).join("");
const stemOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1).replace(/\.md$/u, "");
const isPrivatePath = (rel: string) => PRIVATE_DIRS.some((dir) => rel === dir || under(rel, dir));

/** 从库路径列表收集日记与开放问题的路径和标题，供脱敏删句用 */
function collectPrivateRefs(paths: readonly string[]): Set<string> {
  const refs = new Set<string>();
  for (const p of paths) {
    if (!p.endsWith(".md") || isIndex(p) || !isPrivatePath(p)) continue;
    const noExt = p.slice(0, -3);
    refs.add(noExt);
    const stem = stemOf(p);
    if (stem) refs.add(stem);
  }
  return refs;
}

function linkTargetsPrivate(rawLink: string, privateRefs?: ReadonlySet<string>): boolean {
  const target = rawLink.split("|")[0].split("#")[0].replace(/\.md$/u, "").trim();
  if (!target) return false;
  if (isPrivatePath(target)) return true;
  if (DIARY_DATE_LINK.test(target)) return true;
  if (privateRefs?.has(target)) return true;
  const base = target.slice(target.lastIndexOf("/") + 1);
  if (DIARY_DATE_LINK.test(base) || privateRefs?.has(base)) return true;
  return false;
}

function containsPrivateRef(segment: string, privateRefs?: ReadonlySet<string>): boolean {
  if (PRIVATE_PATH_RE.test(segment)) return true;
  for (const m of segment.matchAll(WIKILINK_RE)) {
    if (linkTargetsPrivate(m[1], privateRefs)) return true;
  }
  return false;
}

/** 画像结论链到日记、开放问题时：去掉链接和「依据：」（可能是原话），留下结论。结论是提炼出来的，整句删会把「关于我」删空 */
function dropPrivateEvidence(line: string, privateRefs?: ReadonlySet<string>): string {
  if (!containsPrivateRef(line, privateRefs)) return line;
  return line.replace(/｜依据[：:][^｜]*/gu, "").replace(WIKILINK_RE, (m, inner: string) => (linkTargetsPrivate(inner, privateRefs) ? "" : m));
}

/** 删掉引用到日记或开放问题的句子（整条列表项只有一句时整行删掉） */
function stripPrivateSentences(text: string, privateRefs?: ReadonlySet<string>): string {
  const out: string[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (!containsPrivateRef(line, privateRefs)) {
      out.push(line);
      continue;
    }
    const prefix = /^(\s*(?:[-*+]\s+(?:\[[ xX-]\]\s+)?|\d+[.)]\s+|>\s*))/.exec(line)?.[1] ?? "";
    const content = line.slice(prefix.length);
    const parts = content.match(/[^。！？!?；;]+[。！？!?；;]?/gu) ?? [content];
    const kept = parts.filter((seg) => !containsPrivateRef(seg, privateRefs)).join("").trim();
    if (kept) out.push(prefix + kept);
  }
  return out.join("\n");
}

function wikilinkDisplay(raw: string): string {
  const pipe = raw.indexOf("|");
  if (pipe >= 0) {
    const alias = raw.slice(pipe + 1).trim();
    if (alias) return alias;
  }
  const target = raw.slice(0, pipe >= 0 ? pipe : raw.length).split("#")[0].replace(/\.md$/u, "").trim();
  if (!target) return "";
  const parts = target.split("/").filter(Boolean);
  const last = parts[parts.length - 1] ?? target;
  return last === "项目" && parts.length >= 2 ? parts[parts.length - 2] : last;
}

/** 统一脱敏函数（四种上下文包共用）：
 *  1. 删掉引用日记/开放问题的句子
 *  2. 去掉库绝对路径
 *  3. 去掉 #^ 块引用与行尾独立块 ID
 *  4. 双链 [[a|b]] 换成显示文字
 *  5. 去掉邮箱、身份证号、银行卡号（12–19 位数字）、手机号 */
export function redact(text: string, opts: RedactOptions = {}): string {
  let out = stripPrivateSentences(text, opts.privateRefs);

  const roots = [
    ...(opts.vaultRoot ? [opts.vaultRoot] : []),
    ...(opts.vaultRoots ?? []),
  ]
    .map((r) => r.trim().replace(/[\\/]+$/u, ""))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const root of new Set(roots)) {
    const slashRoot = root.replace(/\\/g, "/");
    for (const candidate of new Set([root, slashRoot])) {
      out = out.replace(new RegExp(`${re(candidate)}[\\\\/]?`, "g"), "");
    }
  }
  // 兜底：未传 vaultRoot 时也去掉指向库三大目录的本机绝对路径前缀
  out = out.replace(/(?:\/(?:Users|home)\/[^\s/]+|[A-Za-z]:\\Users\\[^\s\\]+)(?:[\\/][^\s\\/]+)*[\\/](?=(?:我的|整理|系统)[\\/])/gu, "");

  // 块引用（#^id）与行尾块定义（ ^id）
  out = out.replace(/#\^[A-Za-z0-9_-]+/g, "");
  out = out.replace(/[ \t]+\^[A-Za-z0-9_-]+(?=[ \t]*$)/gm, "");

  // 双链 [[a|b]] → 显示文字
  out = out.replace(WIKILINK_RE, (_m, inner: string) => wikilinkDisplay(inner));

  // 邮箱
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "");
  // 身份证号（18 位，末位可为 X/x）
  out = out.replace(/(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])/gu, "");
  // 银行卡号（12–19 位纯数字，或 4 位分组的空格/短横线形式，避免误伤 YYYY-MM-DD 日期）
  out = out.replace(/(?<!\d)\d{12,19}(?!\d)/g, "");
  out = out.replace(/(?<!\d)\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,4})?(?!\d)/g, (match) => {
    const digits = match.replace(/\D/g, "").length;
    return digits >= 12 && digits <= 19 ? "" : match;
  });
  // 手机号（中国大陆 11 位，含可选 +86/86 与空格/短横线）
  out = out.replace(/(?<!\d)(?:\+?86[ -]?)?1[3-9]\d(?:[ -]?\d{4}){2}(?!\d)/g, "");

  // 清理多余空格与连续空行，保留行首缩进和 Markdown 结构
  out = out
    .split("\n")
    .map((line) => {
      const lead = /^[ \t]*/.exec(line)?.[0] ?? "";
      return (lead + line.slice(lead.length).replace(/[ \t]{2,}/g, " ")).replace(/[ \t]+$/u, "");
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return out;
}

/** 找最接近的 N 个名字（子串命中优先，其次字符/分词重合，按码点稳定排序） */
function closestNames(query: string, candidates: readonly string[], limit = MAX_SUGGESTIONS): string[] {
  const unique = [...new Set(candidates.filter(Boolean))];
  if (!unique.length) return [];
  const q = query.trim().toLowerCase();
  if (!q) return unique.sort(codePointOrder).slice(0, limit);
  const qChars = new Set([...q]);
  const qTokens = tokens(q);
  const score = (name: string) => {
    const low = name.toLowerCase();
    let s = 0;
    if (low === q) s += 1000;
    else if (low.startsWith(q) || q.startsWith(low)) s += 100;
    else if (low.includes(q) || q.includes(low)) s += 50;
    for (const t of tokens(low)) if (qTokens.has(t)) s += 10;
    let shared = 0;
    for (const ch of new Set([...low])) if (qChars.has(ch)) shared++;
    s += (shared * 5) / Math.max(1, qChars.size + new Set([...low]).size - shared);
    return s;
  };
  return unique
    .map((name) => ({ name, s: score(name) }))
    .sort((a, b) => b.s - a.s || codePointOrder(a.name, b.name))
    .slice(0, limit)
    .map((x) => x.name);
}

interface PackItem {
  text: string;
  /** 越小越旧，超长时优先裁掉；不可裁的设为 Infinity */
  age: number;
}

interface PackSection {
  heading?: string;
  items: PackItem[];
  joiner?: string;
}

function renderPack(header: string, sections: readonly PackSection[], footer = ""): string {
  const blocks: string[] = [header];
  for (const sec of sections) {
    if (!sec.items.length) continue;
    const body = sec.items.map((x) => x.text).join(sec.joiner ?? "\n");
    blocks.push(sec.heading ? `${sec.heading}\n${body}` : body);
  }
  if (footer) blocks.push(footer);
  return blocks.join("\n\n");
}

/** 超出 maxLength 字时按 age 从最旧的条目开始裁，末尾写明省略了几条 */
function fitBudget(header: string, sections: PackSection[], maxLength: number): { text: string; truncated: number } {
  let text = renderPack(header, sections);
  if (cpLen(text) <= maxLength) return { text, truncated: 0 };

  let dropped = 0;
  const note = (n: number) => `（已从最旧起省略 ${n} 条）`;

  while (cpLen(renderPack(header, sections, dropped ? note(dropped) : "")) > maxLength) {
    let oldestSec = -1;
    let oldestIdx = -1;
    let minAge = Infinity;
    for (let s = 0; s < sections.length; s++) {
      for (let i = 0; i < sections[s].items.length; i++) {
        const age = sections[s].items[i].age;
        if (age < minAge) {
          minAge = age;
          oldestSec = s;
          oldestIdx = i;
        }
      }
    }
    if (oldestSec < 0) break;
    sections[oldestSec].items.splice(oldestIdx, 1);
    dropped++;
  }

  let out = renderPack(header, sections, dropped ? note(dropped) : "");
  if (cpLen(out) > maxLength) {
    const tail = `\n\n${note(Math.max(1, dropped))}`;
    const keep = Math.max(0, maxLength - cpLen(tail) - 1);
    out = cpSlice(out, keep).trimEnd() + "…" + tail;
    if (!dropped) dropped = 1;
  }
  return { text: out, truncated: dropped };
}

function bodyWithoutFrontmatter(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const { end } = parseFrontmatter(text);
  return lines.slice(end).join("\n").trim();
}

function extractSection(text: string, title: string): string {
  const m = new RegExp(`^##[ \\t]+${re(title)}[ \\t]*\\r?\\n([\\s\\S]*?)(?=^##[ \\t]|(?![\\s\\S]))`, "m").exec(text);
  return m?.[1]?.trim() ?? "";
}

function noteSummary(rel: string, text: string): string {
  const { fm } = parseFrontmatter(text);
  const fmSum = unquote(fm["摘要"] ?? "").trim();
  if (fmSum) return fmSum;
  if (under(rel, P.cards)) {
    const idea = parseIdeaNote(text);
    if (idea.thought) {
      const first = idea.thought.split("\n").find((l) => l.trim())?.trim() ?? "";
      const m = /[。！？!?]/.exec(first);
      const s = m ? first.slice(0, m.index + 1) : first;
      if (s) return cpLen(s) > 60 ? cpSlice(s, 60) + "…" : s;
    }
  }
  const sent = oneSentence(text);
  if (sent) return sent;
  return "";
}

function buildMe(source: ContextSource, opts: ContextOptions, redactOpts: RedactOptions): ContextResult {
  const header = `# 上下文包 · 关于我（导出于 ${opts.today}）`;
  const sections: PackSection[] = [];
  const prefText = source.read(F.preferences);

  // 偏好.md：领域 + 投入
  const domains = shownDomains(prefText);
  if (domains.length) {
    sections.push({ heading: "## 领域", items: [{ text: domains.join("、"), age: Infinity }] });
  }
  const investRaw = extractSection(prefText ?? "", "投入");
  if (investRaw) {
    const lines = investRaw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/[：:]\s*[（(]\s*还没问/.test(l))
      .map((l) => redact(l, redactOpts))
      .filter(Boolean);
    if (lines.length) {
      sections.push({ heading: "## 投入", items: lines.map((text) => ({ text, age: Infinity })) });
    }
  }

  // 画像：直接复用 portraitOutput（只含高、中把握结论和用户点过「对」的打交道方式）
  const portraitRaw = portraitOutput((rel) => (isPrivatePath(rel) ? null : source.read(rel)));
  if (portraitRaw && portraitRaw !== "无") {
    const aiSec = extractSection(portraitRaw, "AI 怎么跟我打交道");
    const relSec = extractSection(portraitRaw, "相关结论");
    const clean = (l: string) => redact(dropPrivateEvidence(l, redactOpts.privateRefs), redactOpts);
    const aiLines = aiSec
      .split(/\r?\n/)
      .map(clean)
      .filter((l) => l && l !== "无");
    if (aiLines.length) {
      sections.push({
        heading: "## AI 怎么跟我打交道",
        items: aiLines.map((text, i) => ({ text, age: 1000 - i })),
      });
    }
    const relLines = relSec
      .split(/\r?\n/)
      .map(clean)
      .filter((l) => l && l !== "无");
    if (relLines.length) {
      // portraitOutput 已按把握高→中、日期新→旧排好，越靠后越旧
      sections.push({
        heading: "## 相关结论",
        items: relLines.map((text, i) => ({ text, age: relLines.length - i })),
      });
    }
  }

  if (!sections.length) {
    sections.push({ items: [{ text: "（还没有画像或偏好记录）", age: Infinity }] });
  }
  const { text, truncated } = fitBudget(header, sections, opts.maxLength ?? MAX_LENGTH);
  return { ok: true, text, truncated };
}

function notFound(kindLabel: string, query: string, candidates: readonly string[]): ContextResult {
  const suggestions = closestNames(query, candidates);
  const hint = suggestions.length ? `最接近的：${suggestions.join("、")}` : `库里还没有${kindLabel}`;
  const error = query ? `找不到${kindLabel}「${query}」。${hint}` : `请指定${kindLabel}名。${hint}`;
  return { ok: false, error, suggestions };
}

function buildTopic(source: ContextSource, name: string | undefined, opts: ContextOptions, redactOpts: RedactOptions): ContextResult {
  const topicFiles = source.paths
    .filter((p) => under(p, P.topics) && !p.slice(P.topics.length + 1).includes("/") && p.endsWith(".md") && !isIndex(p))
    .sort(codePointOrder);
  const byName = new Map(topicFiles.map((p) => [stemOf(p), p]));
  const names = [...byName.keys()];
  const q = (name ?? "").trim();
  const matchedName = q
    ? (byName.has(q) ? q : names.find((n) => n.toLowerCase() === q.toLowerCase()))
    : undefined;
  if (!matchedName) return notFound("主题", q, names);

  const topicPath = byName.get(matchedName)!;
  const topicText = source.read(topicPath) ?? "";
  const { fm } = parseFrontmatter(topicText);
  const fmSummary = redact(unquote(fm["摘要"] ?? ""), redactOpts);

  // 主题页生成标记上方的手写摘要（跳过标题与旧空占位）
  const markAt = topicText.indexOf(GEN_MARK);
  const above = (markAt >= 0 ? topicText.slice(0, markAt) : topicText);
  const handBody = bodyWithoutFrontmatter(above)
    .split(/\r?\n/)
    .filter((l) => {
      const t = l.trim();
      return t && !t.startsWith("# ") && t !== "## 一句话" && t !== "## 还没想完的" && t !== "（AI 整理笔记时写）";
    })
    .map((l) => redact(l, redactOpts))
    .filter(Boolean)
    .join("\n");

  // 从主题页中提取直接链接的相对路径
  const linkedPaths = new Set<string>();
  for (const m of topicText.matchAll(WIKILINK_RE)) {
    const target = m[1].split("|")[0].split("#")[0].replace(/\.md$/u, "").trim();
    if (target) linkedPaths.add(`${target}.md`);
  }

  const queryTokens = tokens(`${matchedName}\n${fmSummary}\n${handBody}`);

  const pickRelated = (dir: string, skipSubdir?: string) => {
    const candidates = source.paths
      .filter((p) => {
        if (!under(p, dir) || !p.endsWith(".md") || isIndex(p) || isPrivatePath(p)) return false;
        if (p.includes("/归档/")) return false;
        if (skipSubdir && under(p, skipSubdir)) return false;
        return true;
      })
      .sort(codePointOrder);

    const hits: { path: string; title: string; summary: string; score: number; date: string }[] = [];
    for (const p of candidates) {
      const raw = source.read(p);
      if (!raw) continue;
      const tags = noteTags(raw);
      const direct = linkedPaths.has(p) || tags.some((t) => t === matchedName || t.toLowerCase() === matchedName.toLowerCase());
      let score = direct ? 100 : 0;
      if (!direct && queryTokens.size) {
        const title = stemOf(p);
        const docTokens = tokens(`${title}\n${raw}`);
        for (const w of queryTokens) if (docTokens.has(w)) score += 1;
      }
      if (score <= 0) continue;
      const { fm: nfm } = parseFrontmatter(raw);
      const date = unquote(nfm["更新"] ?? nfm["日期"] ?? "");
      const sum = redact(noteSummary(p, raw), redactOpts);
      const title = redact(stemOf(p), redactOpts);
      if (!title) continue;
      hits.push({ path: p, title, summary: sum, score, date });
    }
    return hits
      .sort((a, b) => b.score - a.score || (b.date > a.date ? 1 : b.date < a.date ? -1 : 0) || codePointOrder(a.path, b.path))
      .slice(0, MAX_TOPIC_PER_KIND);
  };

  const knowledge = pickRelated(P.knowledge);
  const cards = pickRelated(P.cards, P.topics);

  const header = `# 上下文包 · 主题：${redact(matchedName, redactOpts)}（导出于 ${opts.today}）`;
  const sections: PackSection[] = [];
  const summaryLines = [fmSummary, handBody].filter(Boolean);
  if (summaryLines.length) {
    sections.push({ heading: "## 摘要", items: summaryLines.map((text) => ({ text, age: Infinity })) });
  }
  if (knowledge.length) {
    sections.push({
      heading: "## 相关知识",
      items: knowledge.map((k, i) => ({
        text: `- ${k.title}${k.summary ? `：${k.summary}` : ""}`,
        age: (knowledge.length - i) * 2,
      })),
    });
  }
  if (cards.length) {
    sections.push({
      heading: "## 相关想法卡",
      items: cards.map((c, i) => ({
        text: `- ${c.title}${c.summary ? `：${c.summary}` : ""}`,
        age: (cards.length - i) * 2 - 1,
      })),
    });
  }
  if (!sections.length) {
    sections.push({ items: [{ text: "（该主题下暂无相关知识或想法卡）", age: Infinity }] });
  }

  const { text, truncated } = fitBudget(header, sections, opts.maxLength ?? MAX_LENGTH);
  return { ok: true, text, truncated };
}

function buildExperience(source: ContextSource, filter: string | undefined, opts: ContextOptions, redactOpts: RedactOptions): ContextResult {
  const expPaths = source.paths.filter(isExperiencePath).sort(codePointOrder);
  const pages = expPaths
    .map((path) => ({ path, text: source.read(path) }))
    .filter((x): x is { path: string; text: string } => x.text !== null);
  const textByPath = new Map(pages.map((p) => [p.path, p.text]));
  const metas = pages
    .map(({ path, text }) => parseExperienceMeta(path, text))
    .sort((a, b) => b.file.localeCompare(a.file));

  const q = (filter ?? "").trim();
  const qLow = q.toLowerCase();
  let matched = metas;
  if (q) {
    const exact = metas.filter((m) =>
      m.domains.some((d) => d.toLowerCase() === qLow) || m.row.skills.some((s) => s.toLowerCase() === qLow),
    );
    matched = exact.length
      ? exact
      : metas.filter((m) =>
          [...m.domains, ...m.row.skills, m.org, m.row.role, m.row.title].some((v) => v.toLowerCase().includes(qLow)),
        );
    if (!matched.length) {
      const candidates = metas.flatMap((m) => [...m.domains, ...m.row.skills]);
      return notFound("经历领域或技能", q, candidates);
    }
  }

  const picked = matched.slice(0, MAX_EXPERIENCES);
  const header = `# 上下文包 · 经历${q ? `：${redact(q, redactOpts)}` : ""}（导出于 ${opts.today}）`;
  const sections: PackSection[] = [];

  if (!picked.length) {
    sections.push({ items: [{ text: "（还没有经历记录）", age: Infinity }] });
  } else {
    const items: PackItem[] = picked.map((m, i) => {
      const r = m.row;
      const meta = [
        r.when && `时间：${r.when}`,
        m.org && `组织：${m.org}`,
        r.role && `角色：${r.role}`,
        m.domains.length && `领域：${m.domains.join("、")}`,
        r.skills.length && `技能：${r.skills.join("、")}`,
      ].filter(Boolean).join("｜");
      const rawBody = bodyWithoutFrontmatter(textByPath.get(r.path) ?? "")
        .replace(/^#\s+[^\n]*\n*/u, "")
        .replace(/^(#{2,5})([ \t]+)/gm, "#$1$2")
        .trim();
      const block = redact([`## ${r.title}`, meta, rawBody].filter(Boolean).join("\n\n"), redactOpts);
      // metas 已按开始年月倒序，越靠后越旧
      return { text: block, age: picked.length - i };
    }).filter((x) => x.text);
    sections.push({ items, joiner: "\n\n---\n\n" });
  }

  const { text, truncated } = fitBudget(header, sections, opts.maxLength ?? MAX_LENGTH);
  return { ok: true, text, truncated };
}

/** 提取项目「相关」一节里的条目名和摘要（依次查看 项目.md 和该项目 询问/ 下的规划询问） */
function extractProjectRelated(
  source: ContextSource,
  projectPath: string,
  projectText: string,
  redactOpts: RedactOptions,
): string[] {
  const dir = projectPath.slice(0, projectPath.lastIndexOf("/"));
  const askDir = `${dir}/询问/`;
  const askFiles = source.paths
    .filter((p) => p.startsWith(askDir) && p.endsWith(".md") && !isIndex(p))
    .sort((a, b) => codePointOrder(b, a));
  const sources = [projectText, ...askFiles.map((p) => source.read(p) ?? "")];
  const seen = new Set<string>();
  const lines: string[] = [];

  for (const doc of sources) {
    const sec = extractSection(doc, "相关");
    if (!sec) continue;
    for (const rawLine of sec.split(/\r?\n/)) {
      const m = /^\s*[-*]\s+(.*)$/.exec(rawLine);
      if (!m) continue;
      const body = m[1].trim();
      if (!body || containsPrivateRef(body, redactOpts.privateRefs)) continue;
      const link = WIKILINK_RE.exec(body);
      WIKILINK_RE.lastIndex = 0;
      if (link) {
        const targetNoExt = link[1].split("|")[0].split("#")[0].replace(/\.md$/u, "").trim();
        if (isPrivatePath(targetNoExt)) continue;
        const name = redact(wikilinkDisplay(link[1]), redactOpts);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const linkedText = source.read(`${targetNoExt}.md`);
        const fileSummary = linkedText ? redact(noteSummary(`${targetNoExt}.md`, linkedText), redactOpts) : "";
        const rest = redact(body.slice(link.index + link[0].length).replace(/^\s*(?:[—–:：·|-]+\s*)?/, ""), redactOpts);
        const desc = fileSummary || rest;
        lines.push(`- ${name}${desc ? `：${desc}` : ""}`);
      } else {
        const clean = redact(body, redactOpts);
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          lines.push(`- ${clean}`);
        }
      }
    }
  }
  return lines;
}

function buildProject(source: ContextSource, name: string | undefined, opts: ContextOptions, redactOpts: RedactOptions): ContextResult {
  const active = source.paths.filter(isProjectFile).sort(codePointOrder);
  const archived = source.paths.filter(isArchivedProjectFile).sort(codePointOrder);
  const entries = [...active, ...archived].map((path) => {
    const raw = source.read(path) ?? "";
    const project = parseProject(raw);
    const folder = captureProjectName(path);
    return { path, raw, project, folder, title: project.title || folder };
  });

  const q = (name ?? "").trim();
  const qLow = q.toLowerCase();
  const matched = q
    ? entries.find((e) => e.folder === q || e.title === q || e.path === q)
      ?? entries.find((e) => e.folder.toLowerCase() === qLow || e.title.toLowerCase() === qLow)
    : undefined;
  if (!matched) {
    return notFound("项目", q, entries.map((e) => e.title));
  }

  const { path, raw, project } = matched;
  const header = `# 上下文包 · 项目：${redact(matched.title, redactOpts)}（导出于 ${opts.today}）`;
  const sections: PackSection[] = [];

  const meta = [
    project.status && `状态：${project.status}`,
    project.domains.length && `领域：${project.domains.join("、")}`,
    project.due && `截止：${project.due}`,
    project.budget && `投入：${project.budget}`,
  ].filter(Boolean).join("｜");
  if (meta) sections.push({ items: [{ text: redact(meta, redactOpts), age: Infinity }] });

  const why = redact(project.why, redactOpts);
  if (why) sections.push({ heading: "## 为什么", items: [{ text: why, age: Infinity }] });

  const criteria = project.criteria.map((c) => redact(c, redactOpts)).filter(Boolean);
  if (criteria.length) {
    sections.push({
      heading: "## 做完的样子",
      items: criteria.map((c) => ({ text: `- ${c}`, age: Infinity })),
    });
  }

  const cur = currentStage(project);
  if (cur) {
    const stageHead = redact(`### ${cur.n} · ${cur.name}（${cur.from} ～ ${cur.to}）`, redactOpts);
    const undone = cur.actions
      .filter((a) => !a.done)
      .map((a) => redact(a.raw, redactOpts))
      .filter(Boolean);
    sections.push({
      heading: "## 当前阶段与未完成行动",
      items: [
        { text: stageHead, age: Infinity },
        ...(undone.length
          ? undone.map((a, i) => ({ text: `- [ ] ${a}`, age: 500 + (undone.length - i) }))
          : [{ text: "（当前阶段已无未完成行动）", age: Infinity }]),
      ],
    });
  } else if (project.stages.length) {
    sections.push({
      heading: "## 阶段",
      items: project.stages.map((s) => ({
        text: redact(`- ${s.n} · ${s.name}（${s.from} ～ ${s.to}）${s.done ? " ✓" : ""}`, redactOpts),
        age: Infinity,
      })),
    });
  }

  // 日志最后 5 行（最旧的在前，超长时先裁旧日志）
  const logRaw = source.read(logPath(path));
  if (logRaw) {
    const logLines = bodyWithoutFrontmatter(logRaw)
      .split(/\r?\n/)
      .filter((l) => /^\s*[-*]\s+\S/.test(l))
      .map((l) => redact(l, redactOpts))
      .filter(Boolean)
      .slice(-MAX_LOG_LINES);
    if (logLines.length) {
      sections.push({
        heading: "## 最近日志",
        items: logLines.map((text, i) => ({ text, age: i + 1 })),
      });
    }
  }

  // 「相关」一节里的条目名和摘要
  const related = extractProjectRelated(source, path, raw, redactOpts);
  if (related.length) {
    sections.push({
      heading: "## 相关",
      items: related.map((text, i) => ({ text, age: 100 + (related.length - i) })),
    });
  }

  const { text, truncated } = fitBudget(header, sections, opts.maxLength ?? MAX_LENGTH);
  return { ok: true, text, truncated };
}

/** 纯函数：构建脱敏后的上下文包（插件与 CLI 共用） */
export function buildContextPack(
  source: ContextSource,
  kind: ContextKind,
  name: string | undefined,
  opts: ContextOptions,
): ContextResult {
  const redactOpts: RedactOptions = {
    vaultRoot: opts.vaultRoot,
    vaultRoots: opts.vaultRoots,
    privateRefs: collectPrivateRefs(source.paths),
  };
  switch (kind) {
    case "me": return buildMe(source, opts, redactOpts);
    case "topic": return buildTopic(source, name, opts, redactOpts);
    case "experience": return buildExperience(source, name, opts, redactOpts);
    case "project": return buildProject(source, name, opts, redactOpts);
  }
}
