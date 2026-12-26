import { extOf, isDoc, isImage, isPdf, ocrPath, pairIssues } from "../attachment/naming";
import { isIndex } from "../files";
import { MINE, P, under } from "../paths";
import { codePointOrder } from "../vault/scan";

export type SearchKind = "image" | "pdf" | "doc" | "note" | "text";
/** open 是点开打开的文件，text 是供搜索的文字文件。 */
export interface SearchEntry { open: string; kind: SearchKind; text: string | null }
type Mark = [number, number];
/** marks 是 text 中的 UTF-16 下标区间 [起, 止)。 */
export interface Snippet { text: string; marks: Mark[] }
export interface SearchHit {
  open: string;
  kind: SearchKind;
  title: string;
  source: string;
  snippet: Snippet | null;
  titleMarks: Mark[];
  page: number | null;
  score: number;
  mtime: number;
}

const ASSET_DIRS = [P.knowledge, P.experience, P.cards] as const;

/** 是否属于整理下的知识、经历或想法卡（跳过自动生成的主题页） */
export function isAssetPath(path: string): boolean {
  return ASSET_DIRS.some(dir => under(path, dir)) && !under(path, P.topics);
}

export function inSearchScope(path: string): boolean {
  const inMine = under(path, MINE) && !under(path, `${P.materials}/导入`);
  if ((!inMine && !isAssetPath(path)) || isIndex(path)) return false;
  const parts = path.split("/");
  return !parts.some(part => part.startsWith("."))
    && !parts.slice(0, -1).some(dir => dir === "归档" || dir === "待 AI");
}

function kindOf(path: string): SearchKind | null {
  if (isImage(path)) return "image";
  if (isPdf(path)) return "pdf";
  if (isDoc(path)) return "doc";
  const ext = extOf(path);
  if (ext === "md") return "note";
  return ext === "txt" ? "text" : null;
}

export function searchEntries(paths: string[]): SearchEntry[] {
  const scoped = new Set(paths.filter(inSearchScope));
  const entries: Array<Pick<SearchEntry, "open" | "kind">> = [];
  const originals = new Map<string, number>();
  for (const open of scoped) {
    const kind = kindOf(open);
    if (!kind) continue;
    entries.push({ open, kind });
    if (kind === "note" || kind === "text") continue;
    const txt = ocrPath(open);
    originals.set(txt, (originals.get(txt) ?? 0) + 1);
  }

  // 搜索只把可识别的图片、PDF 和文档当成文字来源；落单判断沿用自检规则（视频、音频旁的同名 .txt 不算落单）。
  const orphans = new Set(pairIssues([...scoped], false).orphans);
  return entries.flatMap(({ open, kind }): SearchEntry[] => {
    if (kind === "note") return [{ open, kind, text: open }];
    const txt = ocrPath(open);
    const count = originals.get(txt);
    if (kind === "text") return count === 1 || orphans.has(open) ? [] : [{ open, kind, text: open }];
    return [{ open, kind, text: count === 1 && scoped.has(txt) ? txt : null }];
  }).sort((a, b) => codePointOrder(a.open, b.open));
}

export function searchableText(raw: string, kind: SearchKind): string {
  const text = raw.replace(/\r\n/gu, "\n");
  let start = 0;
  if (kind === "note" && text.startsWith("---\n")) {
    const delimiter = /\n---(?:\n|$)/gu;
    delimiter.lastIndex = 3;
    if (delimiter.test(text)) start = delimiter.lastIndex;
  }
  const end = start + 200000;
  const body = text.slice(start, (text.codePointAt(end - 1) ?? 0) > 0xffff ? end - 1 : end);
  // 笔记里的嵌入、链接、标题、加粗、删除线、行内代码的记号不是人写的字：片段里不露 ![[…]]、[[…|…]]、#、**、~~、` 这些
  return kind === "note" ? body.replace(/!\[\[[^\]\n]*\]\]/gu, "").replace(/\[\[([^\]|\n]*)\|([^\]\n]*)\]\]/gu, "$2").replace(/\[\[([^\]\n]*)\]\]/gu, "$1").replace(/^#{1,6}[ \t]+/gmu, "")
    .replace(/(?<!`)`([^`\n]+)`(?!`)/gu, "$1").replace(/(\*\*|~~)(?=\S)([^\n]*?\S)\1/gu, "$2") : body;
}

export function sourceLabel(path: string): string {
  if (under(path, P.knowledge)) return "知识";
  if (under(path, P.experience)) return "经历";
  if (under(path, P.cards)) return "想法卡";
  if (path.includes("/素材/")) return "素材";
  if (under(path, `${P.ideas}/摘抄`)) return "摘抄";
  return path.split("/")[1] ?? "";
}

export function parseQuery(q: string): string[] {
  return [...new Set(q.toLowerCase().split(/[\s\p{White_Space}]+/u).filter(Boolean))];
}

/** 小写转换偶尔会展开一个字符（如 İ），高亮和截片仍按原文下标。 */
function originalOffsets(text: string, lower: string): (at: number, end?: boolean) => number {
  if (text.length === lower.length) return at => at;
  const starts: number[] = [], ends: number[] = [];
  let offset = 0;
  for (const char of text) {
    for (let i = 0; i < char.toLowerCase().length; i++) {
      starts.push(offset);
      ends.push(offset + char.length);
    }
    offset += char.length;
  }
  return (at, end = false) => end ? ends[at - 1] : starts[at];
}

function marksIn(text: string, lower: string, terms: string[]): Mark[] {
  const offsets = originalOffsets(text, lower);
  const matches: Mark[] = [];
  for (const term of terms) {
    for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + 1)) {
      matches.push([offsets(at), offsets(at + term.length, true)]);
    }
  }
  matches.sort((a, b) => a[0] - b[0]);
  const marks: Mark[] = [];
  for (const match of matches) {
    const last = marks[marks.length - 1];
    if (last && match[0] < last[1]) last[1] = Math.max(last[1], match[1]);
    else marks.push(match);
  }
  return marks;
}

function snippetAround(text: string, first: number, end: number, terms: string[]): Snippet {
  let from = first, to = end;
  for (let n = 0; n < 40 && from > 0 && text[from - 1] !== "\n"; n++) {
    from -= (text.codePointAt(from - 2) ?? 0) > 0xffff ? 2 : 1;
  }
  for (let n = 0; n < 40 && to < text.length; n++) to += text.codePointAt(to)! > 0xffff ? 2 : 1;
  const snippet = (from > 0 ? "…" : "") + text.slice(from, to).replace(/[\s\p{White_Space}]+/gu, " ").trim() + (to < text.length ? "…" : "");
  return { text: snippet, marks: marksIn(snippet, snippet.toLowerCase(), terms) };
}

function pdfPage(text: string, first: number): number | null {
  let page = null;
  for (const marker of text.matchAll(/^── 第 (\d+) 页 ──$/gmu)) {
    if (marker.index > first) break;
    page = Number(marker[1]);
  }
  return page;
}

export function matchEntry(terms: string[], entry: SearchEntry, title: string, text: string, mtime: number): SearchHit | null {
  if (!terms.length) return null;
  const lowerTitle = title.toLowerCase(), lowerText = text.toLowerCase();
  let score = 0, first = Infinity, end = 0;
  for (const term of terms) {
    if (!term) return null;
    const inTitle = lowerTitle.includes(term), at = lowerText.indexOf(term);
    if (!inTitle && at < 0) return null;
    if (inTitle) score += 30;
    if (at < 0) continue;
    let count = 1;
    let next = at;
    while (count < 5 && (next = lowerText.indexOf(term, next + 1)) >= 0) count++;
    score += 10 + count;
    if (at < first) end = at + term.length;
    else if (at === first) end = Math.max(end, at + term.length);
    first = Math.min(first, at);
  }

  let snippet = null, page = null;
  if (first !== Infinity) {
    const offsets = originalOffsets(text, lowerText);
    const start = offsets(first);
    snippet = snippetAround(text, start, offsets(end, true), terms);
    if (entry.kind === "pdf") page = pdfPage(text, start);
  }
  return {
    open: entry.open, kind: entry.kind, title, source: sourceLabel(entry.open), snippet,
    titleMarks: marksIn(title, lowerTitle, terms), page, score: score / 10, mtime,
  };
}

export function rankHits(hits: SearchHit[]): SearchHit[] {
  return [...hits].sort((a, b) => b.score - a.score || b.mtime - a.mtime || codePointOrder(a.open, b.open));
}
