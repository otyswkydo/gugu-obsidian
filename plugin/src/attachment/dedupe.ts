// 现有重复附件一次性清理（决定 2）：只查 我的/附件/；
//   先按文件大小分组，再按内容 SHA-256 分组（复用 import/dedupe 的 streamSha256）；
//   跳过 iCloud 未下载文件和空文件；预览确认后先把引用改到保留的那份，核对副本引用为 0，再连同同名 .txt 移进废纸篓。
import { parseMdLinkTarget, renderMdLinkTarget } from "../files";
import { P, under } from "../paths";
import { ocrPath, wantsText } from "./naming";

export interface AttachmentEntry {
  path: string;
  size: number;
  mtime: number;
}

interface DuplicateItem {
  path: string;
  pairedTxt: string | null;
  refNotes: string[];
}

export interface DuplicateGroup {
  hash: string;
  size: number;
  keep: string;
  duplicates: DuplicateItem[];
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

const WIKI_LINK = /(!?\[\[)([^\n\]|#]+)((?:#[^\n\]|]*)?(?:\|[^\n\]]*)?\]\])/gu;
const MD_LINK = /(!?\[[^\]\n]*\]\([ \t]*)(<[^>\n]+>|(?:\\[()]|[^)\n])+?)((?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?[ \t]*\))/gu;

function matchesPath(target: string, fullPath: string, name: string): "full" | "short" | null {
  const clean = target.replace(/^\/+/u, "").trim();
  if (!clean) return null;
  if (clean === fullPath) return "full";
  if (clean === name) return "short";
  if (clean.includes("/") && fullPath.endsWith(`/${clean}`)) return "full";
  return null;
}

/** 把笔记里指向 fromPath 的双链与 Markdown 链接改写到 toPath，保留嵌入符号、锚点和别名 */
export function rewriteAttachmentRefs(
  text: string,
  fromPath: string,
  toPath: string,
): { text: string; count: number } {
  const fromName = baseName(fromPath);
  const toName = baseName(toPath);
  let count = 0;

  const afterWiki = text.replace(WIKI_LINK, (match, prefix: string, rawTarget: string, tail: string) => {
    const kind = matchesPath(rawTarget, fromPath, fromName);
    if (!kind) return match;
    count++;
    const next = kind === "full" ? (rawTarget.startsWith("/") ? `/${toPath}` : toPath) : toName;
    return `${prefix}${next}${tail}`;
  });

  const afterMd = afterWiki.replace(MD_LINK, (match, prefix: string, raw: string, suffix: string) => {
    const parts = parseMdLinkTarget(raw);
    if (!parts) return match;
    const kind = matchesPath(parts.decoded, fromPath, fromName);
    if (!kind) return match;
    count++;
    const nextPath = kind === "full" ? (parts.decoded.startsWith("/") ? `/${toPath}` : toPath) : toName;
    return `${prefix}${renderMdLinkTarget(nextPath, parts)}${suffix}`;
  });

  return { text: afterMd, count };
}

/** 文本里是否还有指向 attachPath 的引用 */
export function hasAttachmentRef(text: string, attachPath: string): boolean {
  return rewriteAttachmentRefs(text, attachPath, "__probe__").count > 0;
}

/** 原件对应的同名识别文字（一对一绑定才跟随删除） */
function pairedTxtMap(allPaths: readonly string[]): { txtToOwner: Map<string, string>; ownerToTxt: Map<string, string> } {
  const owners = new Map<string, string[]>();
  for (const p of allPaths) {
    if (!wantsText(p)) continue;
    const txt = ocrPath(p);
    owners.set(txt, [...(owners.get(txt) ?? []), p]);
  }
  const have = new Set(allPaths);
  const txtToOwner = new Map<string, string>();
  const ownerToTxt = new Map<string, string>();
  for (const [txt, list] of owners) {
    if (list.length === 1 && have.has(txt)) {
      txtToOwner.set(txt, list[0]);
      ownerToTxt.set(list[0], txt);
    }
  }
  return { txtToOwner, ownerToTxt };
}

/** 在 我的/附件/ 中按文件大小 + SHA-256 找出重复附件组 */
export async function findDuplicateAttachments(opts: {
  attachments: readonly AttachmentEntry[];
  allAttachmentPaths: readonly string[];
  notes: readonly { path: string; text: string }[];
  sha256: (path: string) => Promise<string>;
}): Promise<DuplicateGroup[]> {
  const { txtToOwner, ownerToTxt } = pairedTxtMap(opts.allAttachmentPaths);
  const bySize = new Map<number, AttachmentEntry[]>();
  for (const item of opts.attachments) {
    if (!under(item.path, P.attachments)) continue;
    const name = baseName(item.path);
    if (name === "索引.md" || name.startsWith(".") || txtToOwner.has(item.path) || item.size <= 0) continue;
    const list = bySize.get(item.size) ?? [];
    list.push(item);
    bySize.set(item.size, list);
  }

  const groups: DuplicateGroup[] = [];
  for (const [size, sameSize] of bySize) {
    if (sameSize.length < 2) continue;
    const byHash = new Map<string, AttachmentEntry[]>();
    for (const item of sameSize) {
      let hash: string;
      try {
        hash = await opts.sha256(item.path);
      } catch {
        continue; // iCloud 未下载或不可读时跳过
      }
      const list = byHash.get(hash) ?? [];
      list.push(item);
      byHash.set(hash, list);
    }
    for (const [hash, sameHash] of byHash) {
      if (sameHash.length < 2) continue;
      const withRefs = sameHash.map((item) => ({
        item,
        refNotes: opts.notes.filter((n) => hasAttachmentRef(n.text, item.path)).map((n) => n.path).sort(),
      }));
      // 保留引用最多、其次最早创建/修改、再按路径名排最前的那份
      withRefs.sort((a, b) =>
        b.refNotes.length - a.refNotes.length
        || a.item.mtime - b.item.mtime
        || a.item.path.localeCompare(b.item.path),
      );
      const [keepEntry, ...dupEntries] = withRefs;
      groups.push({
        hash,
        size,
        keep: keepEntry.item.path,
        duplicates: dupEntries.map((d) => ({
          path: d.item.path,
          pairedTxt: ownerToTxt.get(d.item.path) ?? null,
          refNotes: d.refNotes,
        })),
      });
    }
  }
  return groups.sort((a, b) => b.size * b.duplicates.length - a.size * a.duplicates.length || a.keep.localeCompare(b.keep));
}

export interface CleanDuplicatesIO {
  allNotePaths: () => string[];
  readNote: (path: string) => Promise<string | null>;
  writeNote: (path: string, text: string) => Promise<void>;
  trash: (path: string) => Promise<void>;
}

export interface CleanDuplicatesResult {
  trashed: number;
  trashedTxt: number;
  rewrittenNotes: number;
  skipped: string[];
}

/** 按预览好的重复组执行清理：先改引用、再核对副本 0 引用，确认无引用后才把副本和同名 .txt 移进废纸篓 */
export async function cleanDuplicateAttachments(
  groups: readonly DuplicateGroup[],
  io: CleanDuplicatesIO,
): Promise<CleanDuplicatesResult> {
  let trashed = 0;
  let trashedTxt = 0;
  const rewritten = new Set<string>();
  const skipped: string[] = [];

  for (const group of groups) {
    for (const dup of group.duplicates) {
      const notePaths = io.allNotePaths();
      const touched: string[] = [];
      let rewriteFailed = false;

      for (const notePath of notePaths) {
        const text = await io.readNote(notePath);
        if (text === null || !hasAttachmentRef(text, dup.path)) continue;
        const { text: next, count } = rewriteAttachmentRefs(text, dup.path, group.keep);
        if (!count) continue;
        try {
          await io.writeNote(notePath, next);
          touched.push(notePath);
          rewritten.add(notePath);
        } catch {
          rewriteFailed = true;
          break;
        }
      }

      if (rewriteFailed) {
        skipped.push(dup.path);
        continue;
      }

      // 核对副本引用为 0 才移进废纸篓
      let stillReferenced = false;
      for (const notePath of new Set([...dup.refNotes, ...touched])) {
        const current = await io.readNote(notePath);
        if (current !== null && hasAttachmentRef(current, dup.path)) {
          stillReferenced = true;
          break;
        }
      }
      if (stillReferenced) {
        skipped.push(dup.path);
        continue;
      }

      try {
        await io.trash(dup.path);
        trashed++;
      } catch {
        skipped.push(dup.path);
        continue;
      }
      if (dup.pairedTxt) {
        try {
          await io.trash(dup.pairedTxt);
          trashedTxt++;
        } catch {
          // 同名 .txt 移出失败不影响主副本结果
        }
      }
    }
  }

  return { trashed, trashedTxt, rewrittenNotes: rewritten.size, skipped };
}
