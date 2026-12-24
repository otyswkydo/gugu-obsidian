// 想法页「知识」卡（ADR-0007：有知识页才出现）：整理/32 知识/ 的概念页画成一张小星图（ui/starmap.ts），
//   一页一颗星，页里双链到别的知识页就连一条线，同一个 tag（和主题页认的一样，见 noteTags）的聚成一团；点星打开那一页，点空白处到 Obsidian 的关系图谱里看。
//   大知识点页：要点或相关里链到 3 页以上别的知识页；`## 待核实` 里还有没定的条目（不算「已改：」记录）的星标成提醒色。
import type { App } from "obsidian";
import { parseFrontmatter } from "../../frontmatter";
import { createVaultFileCache, isIndex } from "../../files";
import { noteTags } from "../../vault/topicsBuilder";
import { openChecks } from "../../vault/knowledgeChecks";
import { P } from "../../paths";
import { openGraph, openPath } from "../../ui/open";
import { mountStarMap, type Star } from "../../ui/starmap";
import type { CardContext } from "../../cards";

export interface KnowledgeRow { path: string; name: string; summary: string; updated: string; hub: boolean; unverified: boolean; tag: string; links: string[] }

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/u, "");
/** 双链目标：只写名字的按名字认；带文件夹的（[[我的/笔记/代数]]）要正好是这个知识页才算，不是同名的外部资料 */
const linkTargets = (md: string) => [...md.matchAll(/\[\[([^\]|#]+)/gu)].map((m) => m[1].trim().replace(/\.md$/u, ""));

/** 一节正文（到下一个二级标题为止）；没有这一节返回空串 */
function section(text: string, title: string): string {
  const m = new RegExp(`^## ${title}[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "mu").exec(text);
  return m?.[1].trim() ?? "";
}

interface ParsedKnowledgePage {
  path: string;
  name: string;
  summary: string;
  updated: string;
  unverified: boolean;
  tag: string;
  bodyTargets: string[];
  allTargets: string[];
}

function parseKnowledgePage(path: string, text: string): ParsedKnowledgePage {
  const { fm } = parseFrontmatter(text);
  const name = nameOf(path);
  return {
    path,
    name,
    summary: fm["摘要"] ?? "",
    updated: fm["更新"] ?? "",
    unverified: openChecks(text).length > 0,
    tag: noteTags(text)[0] ?? "",
    bodyTargets: linkTargets(section(text, "要点") + "\n" + section(text, "相关")),
    allTargets: linkTargets(text),
  };
}

function resolveKnowledgeRows(parsed: ParsedKnowledgePage[]): KnowledgeRow[] {
  const byTarget = new Map(parsed.flatMap((p) => [[p.name, p.name], [p.path.replace(/\.md$/u, ""), p.name]] as [string, string][]));
  const known = (targets: string[], self: string) => new Set(targets.map((t) => byTarget.get(t)).filter((n): n is string => !!n && n !== self));
  const rows = parsed.map((p) => ({
    path: p.path,
    name: p.name,
    summary: p.summary,
    updated: p.updated,
    hub: known(p.bodyTargets, p.name).size >= 3,
    unverified: p.unverified,
    tag: p.tag,
    links: [...known(p.allTargets, p.name)],
  }));
  return rows.sort((a, b) => Number(b.hub) - Number(a.hub) || b.updated.localeCompare(a.updated) || a.name.localeCompare(b.name, "zh"));
}

/** 纯函数：知识页 → 卡片的行。大知识点页在前，其余按 更新 新的在前，同一天按名字 */
export function knowledgeRows(pages: { path: string; text: string }[]): KnowledgeRow[] {
  return resolveKnowledgeRows(pages.map(({ path, text }) => parseKnowledgePage(path, text)));
}

const loadParsedKnowledge = createVaultFileCache(parseKnowledgePage);

/** 按 (路径, mtime) 缓存知识页单页解析结果，增删文件时只重算页间链接 */
export async function loadKnowledgeRows(app: App): Promise<KnowledgeRow[]> {
  const files = app.vault.getMarkdownFiles().filter((f) => f.parent?.path === P.knowledge && !isIndex(f.path));
  return files.length ? resolveKnowledgeRows(await loadParsedKnowledge(app, files)) : [];
}

export async function knowledge(el: HTMLElement, ctx: CardContext) {
  const rows = await loadKnowledgeRows(ctx.app);
  if (!rows.length) return; // 有知识页才出现（ADR-0007）
  const byName = new Map(rows.map((r) => [r.name, r]));
  const stars: Star[] = rows.map((r) => ({
    id: r.path, label: r.name, group: r.tag, mark: r.unverified,
    detail: [r.name, r.hub && "大知识点", r.unverified && "待核实", r.summary].filter(Boolean).join("\n"),
  }));
  // 互相链的两页只连一条线
  const pairs = new Map<string, [string, string]>();
  for (const r of rows) for (const n of r.links) {
    const pair = [r.path, byName.get(n)!.path].sort() as [string, string];
    pairs.set(pair.join("\n"), pair);
  }
  const edges = [...pairs.values()];
  mountStarMap(el.createDiv(), stars, edges, { name: "知识星图", onOpen: (path) => openPath(ctx.app, path), onGraph: () => openGraph(ctx.app, P.knowledge) });
}
