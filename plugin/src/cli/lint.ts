import * as fs from "node:fs";
import { readdirSync, statSync } from "node:fs";
import * as path from "node:path";
import { join } from "node:path";
import paths from "../paths.json";
import { loadSettings } from "../attachment/settings";
import { HABITS } from "../attachment/habits";
import { MINE, P, TIDY, F } from "../paths";
import { findStaleRequests } from "../ai/requests";
import { isBadRating } from "../modules/ideas/works";
import { cardIssues } from "../modules/ideas/ideafile";
import { parseQueue } from "../modules/projects/queuefile";
import { parseTable } from "../modules/routines/engine";
import { ATTACH_DEFAULTS, extOf, misnamed, ocrPath, pairIssues, unreferenced, wantsText, type AttachSettings } from "../attachment/naming";
import { parseFrontmatter, readFrontmatterList, unquote } from "../frontmatter";
import { isNumericConclusion, parsePortrait, unreviewedChanges } from "../modules/direction/portrait";
import { mentionsProject, projectTargets } from "../modules/projects/experienceFile";
import { ALWAYS_GLOBAL, VAULT_ONLY } from "../vault/linkSkills";
import { findWatchedConflictsSync } from "../vault/conflicts";
import { checkIndexesSync } from "../vault/indexBuilder";
import { codePointOrder } from "../vault/scan";
import { openChecks } from "../vault/knowledgeChecks";

export interface LintFile { path: string; text: string; mtime: number }

const sections = ["做法或经验太长", "完成了还挂着", "很久没更新的 AI 结论", "孤立页", "附件命名不符合规则", "没有笔记引用的附件", "落单的识别文字", "缺识别文字的图片和 PDF", "太长的知识页", "资料没放进用途文件夹", "还没整理进知识的笔记和资料", "知识页里还没定的待核实"];
const KNOWLEDGE_MAX_LINES = 60;
const PORTRAIT_SECTION_MAX = 8;
const VISION_MAX = 5;
const daysBetween = (today: string, date: string) => {
  const a = Date.parse(`${today}T00:00:00Z`), b = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.floor((a - b) / 86400000) : null;
};
/** ## <标题> 下面到下一个 ## 之前的行 */
const sectionLines = (text: string, title: string) => {
  const out: string[] = []; let inside = false;
  for (const line of text.split(/\r?\n/)) { if (/^##\s+/.test(line)) { if (inside) break; inside = line.trim() === `## ${title}`; continue; } if (inside) out.push(line); }
  return out;
};
const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");

const MATERIAL_TOPS = ["个人", "项目", "参考资料"], MATERIAL_SYSTEM = ["导入", "询问附件"];
/** 自检查「还没整理进知识」的范围：个人/ 是本人证明、导入/ 是原样备份，不查 */
const KNOWLEDGE_SCOPE = [P.notes, `${P.materials}/参考资料`, `${P.materials}/项目`];
/** 一批整理的体量（每批约 30 页或 3 万字，最多 8 份；和 note-organizer「超过 30 页先问整理哪几章」同一个数） */
const BATCH_PAGES = 30, BATCH_CHARS = 30000, BATCH_FILES = 8;
const PAGE_MARK = /^── 第 \d+ 页 ──$/gmu;
const stripKnownExt = (name: string) =>
  extOf(name) === "md" || extOf(name) === "txt" || wantsText(name)
    ? name.replace(/\.[^./]+$/u, "")
    : name;
const wan = (chars: number) => (chars >= 10000 ? `${(chars / 10000).toFixed(1)} 万字` : `${chars} 字`);

interface Material { path: string; name: string; pages: number; chars: number; noText: boolean }

/** 一份材料的体量：md 和独立 txt 按正文字数；原件按同名 .txt 的页标和字数（图片没有页标算 1 页）；没有 .txt 的原件不知道多大，单独成一批 */
function measure(path: string, text: string | null): Material {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (text === null) return { path, name, pages: 0, chars: 0, noText: true };
  const body = extOf(path) === "md" ? text.split(/\r?\n/).slice(parseFrontmatter(text).end).join("\n") : text;
  const chars = body.replace(PAGE_MARK, "").replace(/\s+/gu, "").length;
  const marks = body.match(PAGE_MARK)?.length ?? 0;
  const pages = extOf(path) === "md" || (extOf(path) === "txt" && !marks) ? 0 : Math.max(marks, 1);
  return { path, name, pages, chars, noText: false };
}

/** 按文件名顺序切批：页数、字数、份数都不超，每批至少一份；不知道多大的（没有识别文字）单独一批 */
function batches(list: Material[]): Material[][] {
  const out: Material[][] = [];
  let cur: Material[] = [], pages = 0, chars = 0;
  for (const m of list) {
    if (cur.length && (m.noText || cur[0].noText || cur.length >= BATCH_FILES || pages + m.pages > BATCH_PAGES || chars + m.chars > BATCH_CHARS)) { out.push(cur); cur = []; pages = 0; chars = 0; }
    cur.push(m); pages += m.pages; chars += m.chars;
  }
  if (cur.length) out.push(cur);
  return out;
}

const sizeText = (list: Material[]) => {
  const pages = list.reduce((n, m) => n + m.pages, 0), chars = list.reduce((n, m) => n + m.chars, 0);
  const unknown = list.filter((m) => m.noText).length;
  return [pages ? `约 ${pages} 页` : "", chars || (!pages && !unknown) ? wan(chars) : "", unknown ? `${unknown} 份没有识别文字、大小未知` : ""].filter(Boolean).join("、");
};

/** 还没整理进知识的笔记和资料，按直接父文件夹分组（文件夹按码位排，组内按文件名排） */
function unsortedKnowledge(files: LintFile[], allPaths: string[], ignored: string[], readText: (path: string) => string | null): { dir: string; list: Material[] }[] {
  const uniquePaths = [...new Set([...files.map((f) => f.path), ...allPaths])];
  const skip = ignored.map((d) => d.trim().replace(/\/+$/u, "")).filter(Boolean);
  const inScope = (p: string) => {
    if (!KNOWLEDGE_SCOPE.some((d) => p.startsWith(`${d}/`))) return false;
    const parts = p.split("/");
    if (parts.some((seg) => seg === "归档" || seg.startsWith("."))) return false;
    if (parts[parts.length - 1] === "索引.md") return false;
    if (skip.some((s) => p === s || p.startsWith(`${s}/`))) return false;
    return true;
  };
  const scoped = uniquePaths.filter(inScope);
  const pairedTxt = new Set(scoped.filter(wantsText).map(ocrPath));
  const byPath = new Map(files.map((f) => [f.path, f.text]));

  const linked = new Set<string>();
  for (const f of files) {
    if (f.path.split("/").includes("归档")) continue;
    if (!f.path.startsWith(`${P.knowledge}/`) || !f.path.endsWith(".md") || basename(f.path) === "索引") continue;
    for (const m of f.text.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/gu)) {
      const target = (m[1].split("/").pop() ?? "").trim();
      if (target) linked.add(stripKnownExt(target));
    }
  }

  const byDir = new Map<string, string[]>();
  for (const p of scoped) {
    const ext = extOf(p);
    const isMaterial = ext === "md" || wantsText(p) || (ext === "txt" && !pairedTxt.has(ocrPath(p)));
    if (!isMaterial) continue;
    const slash = p.lastIndexOf("/");
    const dir = p.slice(0, slash), name = p.slice(slash + 1);
    if (linked.has(stripKnownExt(name))) continue;
    const list = byDir.get(dir) ?? [];
    list.push(p);
    byDir.set(dir, list);
  }

  return [...byDir.entries()]
    .sort(([a], [b]) => codePointOrder(a, b))
    .map(([dir, paths]) => ({
      dir,
      list: paths.sort((a, b) => codePointOrder(a, b))
        .map((p) => measure(p, extOf(p) === "md" ? byPath.get(p) ?? readText(p) : readText(wantsText(p) ? ocrPath(p) : p))),
    }));
}

/** lint 的一节：每组一行，写出体量、这次先整理哪几份、还剩几批 */
function unsortedKnowledgeIssues(files: LintFile[], allPaths: string[], ignored: string[], readText: (path: string) => string | null): string[] {
  return unsortedKnowledge(files, allPaths, ignored, readText)
    .map(({ dir, list }) => {
      const all = batches(list), first = all[0];
      const long = first.length === 1 && first[0].pages > BATCH_PAGES ? "，超过 30 页，先问整理哪几章" : "";
      const rest = all.length > 1 ? `，共 ${all.length} 批` : "";
      return `- ${dir}：${list.length} 份没整理进知识（${sizeText(list)}）；这次先整理 ${first.length} 份：${first.map((m) => m.name).join("、")}（${sizeText(first)}${long}）${rest}`;
    });
}

/** 资料按用途放（ADR-0014）：根目录只放索引和用途、系统文件夹；用途文件夹里最多两层。按文件夹报，不逐个文件报 */
export function materialIssues(paths: string[]): string[] {
  const out = new Set<string>();
  for (const path of paths) {
    if (!path.startsWith(`${P.materials}/`)) continue;
    const parts = path.slice(P.materials.length + 1).split("/");
    if (MATERIAL_SYSTEM.includes(parts[0]) || (parts.length === 1 && parts[0] === "索引.md")) continue;
    if (parts.length === 1) out.add(`- ${path}：放在资料根目录，归位到 个人/、项目/ 或 参考资料/`);
    else if (!MATERIAL_TOPS.includes(parts[0])) out.add(`- ${P.materials}/${parts[0]}/：不是用途文件夹，归位到 个人/、项目/ 或 参考资料/`);
    else if (parts.length > 3) out.add(`- ${P.materials}/${parts.slice(0, 2).join("/")}/：超过两层，下面的子文件夹并上来`);
  }
  return [...out];
}

/** 去掉代码块和行内代码，避免把示例双链误判为断链 */
function stripCode(text: string): string {
  return text.replace(/^```[\s\S]*?^```[ \t]*$/gmu, "").replace(/`[^`\n]*`/gu, "");
}

/** 检查库内断链：已知目标包含活跃文件、附件、归档文件路径及项目/流程目录短名；我的/ 里只报告、不改 */
function brokenLinkIssues(files: LintFile[], attachments: string[], allFiles: string[], extraKnown: string[]): string[] {
  const knownPaths = [...new Set([...files.map((f) => f.path), ...attachments, ...allFiles, ...extraKnown])];
  const exact = new Set<string>();
  const short = new Set<string>();
  const projPrefix = `${P.projects}/`;
  const flowPrefix = `${P.flows}/`;
  for (const p of knownPaths) {
    exact.add(p);
    if (p.endsWith(".md")) exact.add(p.slice(0, -3));
    const fileName = p.slice(p.lastIndexOf("/") + 1);
    short.add(fileName);
    if (fileName.endsWith(".md")) short.add(fileName.slice(0, -3));
    if (p.startsWith(projPrefix) && p.endsWith("/项目.md")) {
      const rest = p.slice(projPrefix.length).split("/");
      const folder = rest[0] === "归档" ? rest[1] : rest[0];
      if (folder) short.add(folder);
    }
    if (p.startsWith(flowPrefix) && p.endsWith("/流程.md")) {
      const rest = p.slice(flowPrefix.length).split("/");
      const folder = rest[0] === "归档" ? rest[1] : rest[0];
      if (folder) short.add(folder);
    }
  }
  const exists = (target: string): boolean => {
    const clean = target.replace(/^\/+/u, "").trim();
    if (!clean) return true;
    const noMd = clean.endsWith(".md") ? clean.slice(0, -3) : clean;
    if (!clean.includes("/")) return short.has(clean) || short.has(noMd);
    if (exact.has(clean) || exact.has(noMd)) return true;
    return knownPaths.some((p) => p.endsWith(`/${clean}`) || p.endsWith(`/${noMd}.md`));
  };

  const out: string[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    const segs = f.path.split("/");
    if (segs.includes("归档") || segs.includes("询问") || basename(f.path) === "索引") continue;
    const body = stripCode(f.text);
    for (const m of body.matchAll(/!?\[\[([^\n\]|#]+)(?:#[^\n\]|]*)?(?:\|[^\n\]]*)?\]\]/gu)) {
      const target = m[1].trim();
      if (!target || /[<>]/u.test(target) || exists(target)) continue;
      const key = `${f.path}\0${target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const tail = f.path.startsWith(`${MINE}/`) ? "（我的/ 里只报告，不改）" : "";
      out.push(`- ${f.path} → ${target}${tail}`);
    }
  }
  return out.sort();
}

/** attachments：附件文件夹里所有文件的路径（只检查命名和引用，不改不删）；allFiles：库里所有文件的路径（检查附件和同名 .txt 是否成对）；autoText：截图识别是「本机」才会自动生成 .txt，否则不报缺 .txt；ignoreKnowledge：笔记习惯里「不整理知识」列出的文件夹和文件；readText：读材料正文（算这一组多大）；extraKnown：归档文件等额外合法链接目标 */
export function lint(files: LintFile[], today: string, attachments: string[] = [], allFiles: string[] = [], autoText = true, settings: AttachSettings = ATTACH_DEFAULTS, ignoreKnowledge: string[] = [], readText: (path: string) => string | null = () => null, extraKnown: string[] = []): string {
  const items: string[][] = sections.map(() => []);
  const byPath = new Map(files.map((f) => [f.path, f]));
  const queue = byPath.get(F.queue)?.text ?? "";
  const queued = new Set<string>();
  for (const line of queue.split(/\r?\n/)) {
    const entry = /^\s*(?:[-*]|\d+[.、])\s+(.+)$/.exec(line)?.[1];
    if (!entry) continue;
    const link = /^\[\[([^#|\]]+)/.exec(entry)?.[1];
    const name = link ? link.replace(/\.md$/, "").replace(/\/项目$/, "").split("/").pop() : entry.split(/[：:｜]/)[0];
    if (name) queued.add(name.trim());
  }
  const parsedQueue = queue ? parseQueue(queue) : { doing: [], queue: [] };
  const queueNames = new Set<string>([...queued, ...parsedQueue.doing.map((x) => x.name), ...parsedQueue.queue.map((x) => x.name)]);
  const missingQueueProjects: string[] = [];
  for (const name of [...queueNames].sort()) {
    if (!byPath.has(`${P.projects}/${name}/项目.md`)) {
      missingQueueProjects.push(`- ${F.queue}：项目「${name}」的文件已不存在`);
    }
  }
  const allProjectNames = new Set<string>();
  for (const p of [...files.map((f) => f.path), ...extraKnown]) {
    if (p.startsWith(`${P.projects}/`) && p.endsWith("/项目.md")) {
      const rest = p.slice(P.projects.length + 1).split("/");
      const folder = rest[0] === "归档" ? rest[1] : rest[0];
      if (folder) allProjectNames.add(folder);
    }
  }
  const missingRoutineProjects: string[] = [];
  const routineText = byPath.get(F.routineTable)?.text;
  if (routineText) {
    for (const r of parseTable(routineText).routines) {
      if (r.project && !allProjectNames.has(r.project)) {
        missingRoutineProjects.push(`- ${F.routineTable}：「${r.name}」挂着的项目「${r.project}」已不存在`);
      }
    }
  }
  const brokenLinks = brokenLinkIssues(files, attachments, allFiles, extraKnown);
  const staleRequests = findStaleRequests(files, today).map((r) => `- ${r.path}：滞留 ${r.ageDays} 天（${r.action}），可移进废纸篓`);
  const badRating: string[] = [], badCards: string[] = [], portraitOverLimit: string[] = [], portraitStaleUnreviewed: string[] = [], visionOverLimit: string[] = [];
  for (const f of files) {
    if (f.path.split("/").includes("归档")) continue;
    const name = basename(f.path), { fm } = parseFrontmatter(f.text);
    if (f.path.startsWith(`${P.flows}/`) && f.path.endsWith("/流程.md")) {
      // 流程台（有 ## 步骤）：数它技能的 ## 经验（#152）；普通流程：数 ## 做法
      if (sectionLines(f.text, "步骤").some((l) => /^\s*[-*]\s+\S/.test(l))) {
        const skill = unquote(fm["技能"] ?? ""), sp = skill ? `${P.skills}/${skill}/SKILL.md` : null;
        const tips = sp ? sectionLines(byPath.get(sp)?.text ?? "", "经验").filter((l) => /^\s*[-*]\s+\S/.test(l)).length : 0;
        if (tips > 20) items[0].push(`- ${sp}：经验一节有 ${tips} 条，超过 20 条：合并同类`);
      } else {
        const count = sectionLines(f.text, "做法").filter((l) => l.trim()).length;
        if (count > 20) items[0].push(`- ${f.path}：做法一节有 ${count} 行，超过 20 行`);
      }
    }
    if (f.path.startsWith(`${P.projects}/`) && f.path.endsWith("/项目.md") && fm["状态"] === "完成" && queued.has(f.path.split("/").slice(-2)[0])) items[1].push(`- ${f.path}：状态已完成，仍在项目排队中`);
    const staleDir = [P.portrait, P.vision].some((d) => f.path.startsWith(`${d}/`));
    if (staleDir && f.path.endsWith(".md")) {
      const updated = fm["更新"];
      const age = updated ? daysBetween(today, updated) : Math.floor((Date.parse(`${today}T00:00:00Z`) - f.mtime) / 86400000);
      if (age !== null && age > 90) items[2].push(`- ${f.path}：${updated ? `更新于 ${updated}` : "文件超过 90 天未修改"}`);
    }
    // 知识页不查孤立：32 知识/索引.md 已列出每一页（#147）；想法卡只靠别的笔记链接找到
    if (f.path.startsWith(`${P.cards}/`) && !f.path.startsWith(`${P.topics}/`)) {
      if (f.path.endsWith(".md") && name !== "索引") {
        const linked = files.some((other) => other.path !== f.path && basename(other.path) !== "索引" && !other.path.startsWith(`${P.topics}/`) && [...other.text.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)].some((m) => (m[1].split("/").pop() ?? "").trim() === name));
        if (!linked) items[3].push(`- ${f.path}：没有其他笔记链接到此页`);
      }
    }
    if (f.path.startsWith(`${P.knowledge}/`) && f.path.endsWith(".md") && name !== "索引") {
      const body = f.text.split(/\r?\n/).slice(parseFrontmatter(f.text).end).filter((l) => l.trim()).length;
      if (body > KNOWLEDGE_MAX_LINES) items[8].push(`- ${f.path}：正文 ${body} 行，超过 ${KNOWLEDGE_MAX_LINES} 行`);
      const open = openChecks(f.text).length;
      if (open) items[11].push(`- ${f.path}：${open} 条`);
    }
    if (f.path.startsWith(`${P.cards}/`) && fm["类型"] === "想法卡") for (const m of cardIssues(f.text)) badCards.push(`- ${f.path}：${m}`);
    if (f.path.startsWith(`${P.works}/`) && isBadRating(fm["评分"])) badRating.push(`- ${f.path}：评分「${fm["评分"]}」不是 1–5 的整数，当作未评分`);
    // 愿景：每个领域最多 5 条结论（软上限，只提示）；询问/、归档/ 里的不算
    if (f.path.startsWith(`${P.vision}/`) && !f.path.slice(P.vision.length + 1).includes("/") && name !== "索引") {
      const count = f.text.split(/\r?\n/).slice(parseFrontmatter(f.text).end).filter((l) => /^- \S/.test(l)).length;
      if (count > VISION_MAX) visionOverLimit.push(`- ${f.path}：有 ${count} 条结论，超过 ${VISION_MAX} 条（请用户选合并或去掉哪条，去掉的挪进 ${P.vision}/归档/愿景旧结论.md）`);
    }
    if (f.path === F.portrait) {
      const p = parsePortrait(f.text);
      for (const sec of p?.sections ?? []) {
        const count = sec.items.filter((it) => !isNumericConclusion(it.text)).length;
        if (count > PORTRAIT_SECTION_MAX) {
          portraitOverLimit.push(`- ${f.path}（${sec.title}）：有 ${count} 条结论，超过 ${PORTRAIT_SECTION_MAX} 条（先合并同类，过时的挪进 ${P.portrait}/归档/画像旧结论.md）`);
        }
      }
      if (p) {
        for (const c of unreviewedChanges(p, today)) {
          const age = c.date ? daysBetween(today, c.date) : null;
          if (age !== null && age > 30) {
            portraitStaleUnreviewed.push(`- ${f.path}（${c.section}）：${c.text}（${c.date}，已 ${age} 天未核对）`);
          }
        }
      }
    }
  }
  for (const p of settings.attachManage ? misnamed(settings, attachments) : []) items[4].push(`- ${p}：文件名不符合命名规则`);
  for (const p of unreferenced(attachments, files.map((f) => f.text))) items[5].push(`- ${p}：没有笔记引用（只列出，不删）`);
  items[9].push(...materialIssues([...files.map((f) => f.path), ...allFiles]));
  items[10].push(...unsortedKnowledgeIssues(files, allFiles, ignoreKnowledge, readText));
  const pairs = pairIssues(allFiles, autoText);
  for (const p of pairs.orphans) items[6].push(`- ${p}：没有同名原件`);
  for (const p of pairs.missing) items[7].push(`- ${p}：没有同名 .txt`);
  const out = [`自检（${today}）`, ...sections.flatMap((title, i) => [`## ${title}`, ...(items[i].length ? items[i].sort() : ["无"])])];
  if (brokenLinks.length) out.push("## 断掉的链接", ...brokenLinks);
  if (missingQueueProjects.length) out.push("## 排队里不存在的项目", ...missingQueueProjects);
  if (missingRoutineProjects.length) out.push("## 例行挂着不存在的项目", ...missingRoutineProjects.sort());
  if (staleRequests.length) out.push("## 滞留的待 AI 请求", ...staleRequests);
  if (badRating.length) out.push("## 作品评分", ...badRating.sort());
  if (badCards.length) out.push("## 想法卡", ...badCards.sort());
  if (portraitOverLimit.length) out.push("## 画像节条数超过上限", ...portraitOverLimit.sort());
  if (portraitStaleUnreviewed.length) out.push("## 画像结论超过 30 天没核对", ...portraitStaleUnreviewed.sort());
  if (visionOverLimit.length) out.push("## 愿景条数超过上限", ...visionOverLimit.sort());
  if (
    items.every((x) => !x.length) && !badRating.length && !badCards.length && !portraitOverLimit.length && !portraitStaleUnreviewed.length && !visionOverLimit.length
    && !brokenLinks.length && !missingQueueProjects.length && !missingRoutineProjects.length && !staleRequests.length
  ) out.push("没发现问题");
  return out.join("\n");
}

const DONE_WINDOW = 180;
/** 闭环检查（#204）：攒下的东西有没有断在半路。每节空着就不出 */
export function loopIssues(files: LintFile[], done: { name: string; completed: string }[], skills: string[], agents: string, today: string): string[] {
  const live = files.filter((f) => !f.path.split("/").includes("归档") && basename(f.path) !== "索引");
  const experience = live.filter((f) => f.path.startsWith(`${P.experience}/`));
  // 完成半年以上的不再催
  const missing = done.filter(({ name, completed }) => {
    const age = daysBetween(today, completed);
    return age !== null && age <= DONE_WINDOW && !experience.some((f) => mentionsProject(f.path, f.text, projectTargets(name)));
  }).map(({ name, completed }) => `- ${name}：${completed} 做完，还没写经历`);
  const pending = experience.flatMap((f) => [...f.text.matchAll(/结果待补[：:]\s*(\d{4}-\d{2})\s*([^\n]*)/gu)]
    .filter((m) => m[1] < today.slice(0, 7)).map((m) => `- ${f.path}：${m[1]} ${m[2].trim()}`));
  const empty = live.filter((f) => f.path.startsWith(`${P.topics}/`) && !/\[\[/.test(f.text)).map((f) => `- ${f.path}：没有一条内容`);
  const registry = files.find((f) => f.path === F.personalSkills)?.text ?? "";
  const listed = new Set([...registry.matchAll(/^\s*[-*]\s+`([\w-]+)`/gmu)].map((m) => m[1]));
  const mine = skills.filter((s) => !VAULT_ONLY.has(s) && !ALWAYS_GLOBAL.includes(s));
  const skillRows = [
    ...mine.filter((s) => !listed.has(s) && !agents.includes(s)).map((s) => `- ${s}：有技能文件夹，没登记进 ${F.personalSkills}，AGENTS.md 里也没有`),
    ...[...listed].filter((s) => !skills.includes(s)).map((s) => `- ${s}：登记了，${P.skills}/ 下没有这个文件夹`),
  ];
  const out: string[] = [];
  for (const [title, rows] of [["做完还没写经历的项目", missing], ["过期的「结果待补」", pending], ["空的主题页", empty], ["个人技能登记对不上", skillRows]] as const)
    if (rows.length) out.push(`## ${title}`, ...[...rows].sort());
  return out;
}

/** 做完的项目（含归档里的）：名字和完成日期 */
function finishedProjects(root: string, read: (rel: string) => string | null): { name: string; completed: string }[] {
  return [P.projects, `${P.projects}/归档`].flatMap((dir) => {
    let entries; try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { return []; }
    return entries.filter((e) => e.isDirectory() && e.name !== "归档").flatMap((e) => {
      const text = read(`${dir}/${e.name}/项目.md`);
      if (text === null) return [];
      const { fm } = parseFrontmatter(text);
      return unquote(fm["状态"] ?? "") === "完成" && fm["完成"] ? [{ name: e.name, completed: unquote(fm["完成"]) }] : [];
    });
  });
}

/** 对传给 lint 的库根目录检查路径表（模板发布前用 --vault template）。 */
export function layoutIssues(root: string): string[] {
  const dirs = new Set(Object.values(paths).filter(path => !/\.(md|py)$/.test(path)));
  const issues: string[] = [];
  for (const path of dirs) {
    if (!statSync(join(root, path), { throwIfNoEntry: false })?.isDirectory()) issues.push(`缺少文件夹：${path}`);
  }
  for (const parent of [MINE, TIDY]) {
    if (!statSync(join(root, parent), { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      const path = parent + "/" + entry.name;
      if (entry.isDirectory() && !dirs.has(path)) issues.push(`路径表未登记：${path}`);
    }
  }
  return issues.sort();
}

/** 递归列 我的/、整理/ 下的文件：md 读出正文放 files，其余路径放 allFiles（跳过归档、废纸篓、.obsidian、隐藏文件和附件文件夹里的 md） */
function collect(root: string, read: (rel: string) => string | null): { files: LintFile[]; allFiles: string[] } {
  const walk = (dir: string, skip: (name: string, rel: string) => boolean, onFile: (rel: string, name: string) => void) => {
    let entries; try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = `${dir}/${entry.name}`;
      if (["归档", ".trash", ".obsidian"].includes(entry.name) || skip(entry.name, rel)) continue;
      if (entry.isDirectory()) walk(rel, skip, onFile);
      else if (entry.isFile()) onFile(rel, entry.name);
    }
  };
  const files: LintFile[] = [];
  for (const d of [MINE, TIDY]) walk(d, (_, rel) => rel === P.attachments || rel.startsWith(`${P.attachments}/`), (rel, name) => {
    if (!name.endsWith(".md")) return;
    const text = read(rel); if (text !== null) { let mtime = 0; try { mtime = statSync(join(root, rel)).mtimeMs; } catch {} files.push({ path: rel, text, mtime }); }
  });
  const allFiles: string[] = [];
  for (const d of [MINE, TIDY]) walk(d, (name) => name.startsWith("."), (rel, name) => void (!name.endsWith(".md") && allFiles.push(rel)));
  return { files, allFiles };
}

/** knowledge-batch：自检里同意整理的一组，插件一批起一次 AI，AI 先跑它拿这一批的文件。
 *  每次都取这组「还没整理」的第一批，前一批失败或重跑都不会漏；超过 30 页的单份不进批，留给自检问整理哪几章。 */
export function knowledgeBatchOutput(root: string, read: (rel: string) => string | null, folder: string): string {
  const dir = folder.trim().replace(/\/+$/u, "");
  if (!dir) return "用法：knowledge-batch --folder <文件夹>";
  const { files, allFiles } = collect(root, read);
  const habits = read(HABITS);
  const ignored = habits ? readFrontmatterList(habits, "不整理知识") : [];
  const list = unsortedKnowledge(files, allFiles, ignored, read).find((g) => g.dir === dir)?.list ?? [];
  const long = list.filter((m) => m.pages > BATCH_PAGES);
  const all = batches(list.filter((m) => m.pages <= BATCH_PAGES));
  const tail = long.length ? [`超过 30 页、留给自检问整理哪几章（这次不整理）：${long.map((m) => m.name).join("、")}`] : [];
  if (!all.length) return [`${dir}：没有要整理的了`, ...tail].join("\n");
  const first = all[0];
  return [
    `这一批 ${first.length} 份（${sizeText(first)}）：`,
    ...first.map((m) => m.path),
    all.length > 1 ? `这组还剩 ${all.length - 1} 批` : "这是这组最后一批",
    ...tail,
  ].join("\n");
}

/** 收集归档里的文件路径（只列路径不读正文），用于断链与例行挂项目校验 */
function collectArchivedPaths(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, inArchive: boolean) => {
    let entries; try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel, inArchive || entry.name === "归档");
      else if (entry.isFile() && inArchive) out.push(rel);
    }
  };
  for (const d of [MINE, TIDY]) walk(d, false);
  return out;
}

export function lintOutput(root: string, read: (rel: string) => string | null, today: string): string {
  const { files, allFiles } = collect(root, read);
  const archivedPaths = collectArchivedPaths(root);
  // 流程台写了 技能: 的，读它的 SKILL.md（自检数 ## 经验）
  for (const f of [...files]) {
    if (!f.path.startsWith(`${P.flows}/`) || !f.path.endsWith("/流程.md")) continue;
    const skill = unquote(parseFrontmatter(f.text).fm["技能"] ?? "");
    const rel = skill ? `${P.skills}/${skill}/SKILL.md` : null;
    const text = rel && !files.some((x) => x.path === rel) ? read(rel) : null;
    if (rel && text !== null) files.push({ path: rel, text, mtime: 0 });
  }
  let attachments: string[] = [];
  try { attachments = readdirSync(join(root, P.attachments), { withFileTypes: true }).filter((e) => e.isFile() && e.name !== "索引.md" && !e.name.startsWith(".")).map((e) => `${P.attachments}/${e.name}`); } catch {}
  // 只有「本机」识别会生成同名 .txt；关或 AI 时不要求图片和 PDF 有 .txt
  const habits = read(HABITS);
  const ignoreKnowledge = habits ? readFrontmatterList(habits, "不整理知识") : [];
  let report = lint(files, today, attachments, allFiles, (habits === null ? "本机" : parseFrontmatter(habits).fm["截图识别"] ?? "本机") === "本机", loadSettings(root), ignoreKnowledge, read, archivedPaths);

  let skillDirs: string[] = [];
  try { skillDirs = readdirSync(join(root, P.skills), { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name); } catch {}
  const extra: string[] = loopIssues(files, finishedProjects(root, read), skillDirs, read("AGENTS.md") ?? "", today);
  const staleIdx = checkIndexesSync({ base: root, fs, path });
  if (staleIdx.length) extra.push("## 过期的索引", ...staleIdx.map((rel) => `- ${rel}：索引已过期（可运行 index 刷新）`));
  const conflicts = findWatchedConflictsSync((dir) => readdirSync(join(root, dir), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name));
  if (conflicts.length) extra.push("## iCloud 冲突副本", ...conflicts.map((c) => `- ${c.copyPath}：与 ${c.basePath} 冲突，请打开对比后处理`));
  const issues = layoutIssues(root);
  if (issues.length) extra.push("## 目录树与路径表", ...issues.map((issue) => "- " + issue));
  if (!extra.length) return report;
  report = report.replace(/\n没发现问题$/, "");
  return [report, ...extra].join("\n");
}
