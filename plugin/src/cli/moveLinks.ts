import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { parseMdLinkTarget, renderMdLinkTarget } from "../files";
import { fileStat, relPath, walkFiles } from "./skillFiles";
import type { Edit, Move } from "./skillMoves";

const WIKI = /(!?\[\[)([^\n\]|#]+)(?=\]\]|\||#)/g;
const MARKDOWN = /(!?\[[^\]\n]*\]\([ \t]*)(<[^>\n]+>|(?:\\[()]|[^)\n])+?)(?=(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?[ \t]*\))/g;

function updateLinks(
  text: string, file: string, moves: Map<string, string>, short: Map<string, string>,
  byFileName: Map<string, string>, allFiles: Set<string>,
): [string, number] {
  // 被移动的笔记自己：指向没移动文件的相对链接按新位置重算
  const movedSelf = moves.has(file);
  const dir = posix.dirname(file), newDir = posix.dirname(moves.get(file) ?? file);
  let count = 0;
  const replaced = (from: string, to: string) => {
    if (to !== from) count++;
    return to;
  };
  const wiki = text.replace(WIKI, (match, prefix: string, target: string) => {
    const rooted = target.startsWith("/"), relative = /^\.{1,2}\//.test(target);
    const path = rooted ? target.slice(1) : relative ? posix.normalize(posix.join(dir, target)) : target;
    const to = moves.get(path) ?? moves.get(path + ".md");
    if (to && target.includes("/")) {
      const next = relative ? posix.relative(newDir, to) : (rooted ? "/" : "") + to;
      const qualified = target.startsWith("./") && !next.startsWith(".") ? "./" + next : next;
      const suffix = to.endsWith(".md") && !target.endsWith(".md") ? qualified.slice(0, -3) : qualified;
      return replaced(match, prefix + suffix);
    }
    if (relative) {
      if (!movedSelf || !(allFiles.has(path) || allFiles.has(path + ".md"))) return match;
      const next = posix.relative(newDir, path);
      return replaced(match, prefix + (next.startsWith(".") ? next : "./" + next));
    }
    // 部分路径（Obsidian 按完整路径的结尾找）：库里只有这一个文件对得上时才改。原地改名只换名字、写法里的路径留着；换了目录就写新的完整路径
    if (target.includes("/") && !rooted) {
      const ends = (p: string) => [target, target + ".md"].some((t) => p === t || p.endsWith("/" + t));
      const hits = [...allFiles].filter(ends);
      const from = hits.length === 1 ? hits[0] : undefined;
      const to = from === undefined ? undefined : moves.get(from);
      if (!from || !to) return match;
      const bare = (p: string) => to.endsWith(".md") && !target.endsWith(".md") ? p.slice(0, -3) : p;
      const sameDir = posix.dirname(from) === posix.dirname(to);
      return replaced(match, prefix + bare(sameDir ? posix.dirname(target) + "/" + posix.basename(to) : to));
    }
    const next = short.get(target);
    if (next === undefined) return match;
    return replaced(match, prefix + next);
  });
  const result = wiki.replace(MARKDOWN, (match, prefix: string, raw: string) => {
    const parts = parseMdLinkTarget(raw);
    if (!parts) return match;
    const path = parts.decoded;
    const rooted = path.startsWith("/"), explicit = /^\.{1,2}\//.test(path);
    const local = posix.normalize(posix.join(dir, path));
    const direct = moves.get(rooted ? path.slice(1) : local);
    const fallback = !rooted && !explicit && !allFiles.has(local)
      ? moves.get(path) ?? byFileName.get(path) : undefined;
    let dest = direct ?? fallback;
    if (!dest && !rooted && movedSelf && dir !== newDir && allFiles.has(local)) dest = local;
    if (!dest) return match;
    let next = rooted ? "/" + dest : posix.relative(newDir, dest);
    if (path.startsWith("./") && !next.startsWith(".")) next = "./" + next;
    if (next === path) return match;
    return replaced(match, prefix + renderMdLinkTarget(next, parts));
  });
  return [result, count];
}

export function planLinkEdits(
  vault: string, moves: Move[], notes: string[], short: Map<string, string> | "unique" = new Map(),
  isManifest: (path: string) => boolean = () => false,
) {
  const paths = new Map(moves.map(([src, dst]) => [relPath(vault, src), relPath(vault, dst)]));
  const allFiles = new Set([...walkFiles(vault)].map((path) => relPath(vault, path)));
  for (const path of paths.keys()) allFiles.add(path);
  const byFileName = new Map<string, string>();
  const seen = new Set<string>();
  for (const path of allFiles) {
    const name = posix.basename(path), to = paths.get(path);
    if (seen.has(name)) byFileName.delete(name);
    else if (to) byFileName.set(name, to);
    seen.add(name);
  }
  const shortNames = short === "unique" ? new Map<string, string>() : short;
  if (short === "unique") {
    for (const [name, dest] of byFileName) {
      const next = posix.basename(dest);
      if (name === next) continue;
      const target = seen.has(next) ? dest : next;
      shortNames.set(name, target);
      if (name.endsWith(".md") && !seen.has(name.slice(0, -3))) shortNames.set(name.slice(0, -3), target.slice(0, -3));
    }
  }
  const edits: (Edit & { count: number })[] = [];
  for (const path of notes) {
    if (!fileStat(path, false)?.isFile()) continue;
    const original = readFileSync(path);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(original);
    const rel = relPath(vault, path);
    let count = 0;
    const rewrite = (part: string) => {
      const [result, changes] = updateLinks(part, rel, paths, shortNames, byFileName, allFiles);
      count += changes;
      return result;
    };
    // 导入清单的表格保留原始出处和换行，其余行（包括以前的归位链接）正常更新。
    const next = isManifest(path)
      ? text.replace(/^[^\r\n]+/gmu, line => line.trimStart().startsWith("|") ? line : rewrite(line))
      : rewrite(text.replace(/\r\n?/g, "\n"));
    if (count) {
      edits.push({ path, original, text: next, count });
    }
  }
  return edits;
}
