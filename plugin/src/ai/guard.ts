import { MINE, P, TRASH, under } from "../paths";
import { extOf, ocrPath, wantsText } from "../attachment/naming";
import { opcodes } from "../guard/diff";
import { entries, statEntry, type ScanIO } from "../vault/scan";

export interface Flagged { path: string; reason: string }
export interface GuardResult {
  flagged: Flagged[];
  added: ({ path: string; kind: "new" } | { path: string; kind: "appended"; chars: number })[];
  /** 收件箱里移进废纸篓的笔记，和它最后的全文；没有就没有这个键 */
  binned?: { path: string; text: string }[];
}

// 整理分享链接（note-organizer archive.md「分享链接」）不算改原话：比较前链接只留标题，去掉网址、平台附加的话和【】
const MD_LINK = /(?<!!)\[([^\]\n]*)\]\(<?https?:\/\/[^)\s]*>?\)/g;
const BARE_URL = /https?:\/\/[^\s<>()\[\]【】]+/g;
export const SHARE_NOISE = /来【小红书】发现这篇笔记的精彩[~～]?|复制后打开【小红书】查看笔记[！!]?|[-_]哔哩哔哩(?:_bilibili)?|[【】]/g;

export const withoutProps = (text: string) => text.replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n)?/, "");
/** 属性以外什么都没写。不能用 bodyOf 判断：它去掉了网址，只贴一条链接的笔记也会成空的 */
export const isBlank = (text: string) => !/[^\p{White_Space}\u001c-\u001f]/u.test(withoutProps(text));

export function bodyOf(text: string): string {
  return withoutProps(text)
    .replace(MD_LINK, "$1").replace(BARE_URL, "").replace(SHARE_NOISE, "")
    .replace(/[\p{White_Space}\u001c-\u001f]+/gu, "");
}

/** 链接去掉分享参数再比 */
export const urlKey = (u: string) => u.replace(/[?#].*$/, "").replace(/[/.。，,]+$/, "").replace(/^https?:\/\/(?:www\.)?/, "").toLowerCase();
/** 会去掉追踪参数的网站（archive.md「分享链接」）；别的网站 ? 后面可能就是内容，要一字不差 */
const TRACKED = /^(?:[\w-]+\.)*(?:x\.com|twitter\.com|instagram\.com|douban\.com)\//;
const sameUrl = (a: string, b: string) => a === b || (urlKey(a) === urlKey(b) && TRACKED.test(urlKey(a)));
// 网址里可能有一层括号；和上面比原话用的分开，免得改了那边的口径
const LINK = /(?<!!)\[([^\]\n]*)\]\(<?(https?:\/\/(?:\([^()\s]*\)|[^()\s>])+)>?\)|<?(https?:\/\/(?:\([^()\s]*\)|[^\s<>()[\]【】])+)>?/g;

/** note 里光秃秃的链接在 moved 里补上了标题，别的一字没动、链接一条没少 */
function onlyTitled(note: string, moved: string): boolean {
  const bare = [...withoutProps(note).matchAll(LINK)].flatMap((m) => m[3] ?? []);
  if (!bare.length) return false;
  const left = [...bare];
  const rest = (text: string) => bodyOf(withoutProps(text)
    .replace(LINK, (whole, _title, linked, plain) => {
      const at = left.findIndex((u) => sameUrl(u, linked ?? plain));
      return at < 0 ? whole : (left.splice(at, 1), "");
    })
    .replace(/^[ \t]*(?:[-*+]|\d+[.、)])(?=\s|$)/gm, ""));
  const old = rest(note);
  left.push(...bare);
  return rest(moved) === old && !left.length;
}

/** text 只记收件箱里的笔记（移走后查每句搬到了哪） */
type Snapshot = Map<string, { body: string; hash: string; text?: string }>;
const isInboxNote = (path: string) => under(path, P.inbox) && !under(path, P.importDir) && path.endsWith(".md") && !path.endsWith("/索引.md");

async function digest(body: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return String.fromCharCode(...new Uint8Array(hash));
}

/** 和 Python 的 errors="ignore" 一样跳过坏字节，保留原文真的写下的 �。 */
function decodeNote(bytes: Buffer): string {
  const text = bytes.toString("utf8");
  if (!text.includes("�")) return text;
  const parts: string[] = [];
  let start = 0;
  for (let end = bytes.indexOf("�"); end !== -1; end = bytes.indexOf("�", start)) {
    parts.push(bytes.toString("utf8", start, end).replace(/�/g, ""));
    start = end + 3;
  }
  parts.push(bytes.toString("utf8", start).replace(/�/g, ""));
  return parts.join("�");
}

export async function snapshot(io: ScanIO): Promise<Snapshot> {
  const result: Snapshot = new Map();
  async function walk(dir: string) {
    const items = (await entries(io, dir)).filter(item => !item.name.startsWith("."));
    const pairedTxt = new Set(
      items.filter(item => item.isFile() && wantsText(item.name)).map(item => ocrPath(item.name)),
    );
    for (const item of items) {
      const rel = dir + "/" + item.name;
      if (item.isDirectory()) await walk(rel);
      if (item.isFile() && (item.name.endsWith(".md") || (extOf(item.name) === "txt" && !pairedTxt.has(ocrPath(item.name))))) {
        const text = decodeNote(await io.fs.promises.readFile(io.path.join(io.base, rel)));
        const body = bodyOf(text);
        result.set(rel, { body, hash: await digest(body), ...(isInboxNote(rel) && { text }) });
      }
    }
  }
  if ((await statEntry(io, MINE))?.isDirectory()) await walk(MINE);
  return result;
}

/** 废纸篓里有什么：每份笔记的文件名和正文，和正文的指纹（移走时名字被改过的靠它认，如去掉了 #） */
async function trashed(io: ScanIO) {
  const notes = new Map<string, { body: string; text: string }[]>(), hashes = new Set<string>();
  async function walk(dir: string) {
    for (const item of await entries(io, dir)) {
      if (item.isDirectory()) await walk(dir + "/" + item.name);
      else if (/\.(?:md|txt)$/.test(item.name)) {
        const text = decodeNote(await io.fs.promises.readFile(io.path.join(io.base, dir, item.name)));
        const body = bodyOf(text);
        hashes.add(await digest(body));
        const name = item.name.replace(/-\d+(?=\.\w+$)/, ""); // 重名时加的 -2、-3
        for (const key of new Set([item.name, name])) notes.set(key, [...(notes.get(key) ?? []), { body, text }]);
      }
    }
  }
  if ((await statEntry(io, TRASH))?.isDirectory()) await walk(TRASH);
  return { notes, hashes };
}

function changedChars(old: string, cur: string): number {
  let changed = 0;
  for (const [tag, i, endI, j, endJ] of opcodes(old, cur)) {
    if (tag !== "equal") changed += Math.max(endI - i, endJ - j);
  }
  return changed;
}
/** 超过 5 个字、也超过 5% 才算改了原话 */
const tooMuch = (old: string, changed: number) => changed > Math.max(5, [...old].length * 0.05);

export async function compareMine(io: ScanIO, before: Snapshot): Promise<GuardResult> {
  const after = await snapshot(io);
  const bodies = new Set(Array.from(after.values(), note => note.hash));
  const result: GuardResult = { flagged: [], added: [] };
  let trash: Awaited<ReturnType<typeof trashed>> | undefined;
  // 这次新写或改过的笔记，要用到才读
  let written: Promise<string[]> | undefined;
  const readWritten = () => written ??= Promise.all([...after].filter(([p, n]) => before.get(p)?.hash !== n.hash)
    .map(async ([p]) => decodeNote(await io.fs.promises.readFile(io.path.join(io.base, p)))));
  for (const path of after.keys()) if (!before.has(path)) result.added.push({ path, kind: "new" });
  for (const [path, { body: old, hash, text }] of before) {
    const note = after.get(path);
    if (!note && text?.trim()) {
      trash ??= await trashed(io);
      // 同名的可能是以前的另一份：全文一样，或在原来的后面又补了字的才是它
      const bin = trash.notes.get(io.path.basename(path))?.find((n) => n.text === text || (old && n.body.startsWith(old)) || onlyTitled(text, n.text));
      if (bin) (result.binned ??= []).push({ path, text: bin.text });
    }
    if (note?.hash === hash) continue;
    const cur = note?.body;
    if (cur === undefined) {
      if (!old || bodies.has(hash)) continue;
      trash ??= await trashed(io);
      if (trash.hashes.has(hash)) continue;
      if (text && [...await readWritten(), ...[...trash.notes.values()].flat().map((n) => n.text)].some((t) => onlyTitled(text, t))) continue;
      // 同名不等于同一份（「未命名」「2026-12-23」很容易重名）：内容也要对得上，整理过几个字的照旧算
      const same = trash.notes.get(io.path.basename(path));
      if (!same) result.flagged.push({ path, reason: "文件不见了，也没在废纸篓" });
      else if (!same.some(({ body }) => body.startsWith(old) || !tooMuch(old, changedChars(old, body)))) result.flagged.push({ path, reason: "文件不见了，废纸篓里同名的是另一份" });
    } else if (cur.startsWith(old)) {
      result.added.push({ path, kind: "appended", chars: [...cur.slice(old.length)].length });
    } else {
      const length = [...old].length;
      const changed = changedChars(old, cur);
      if (tooMuch(old, changed)) {
        const percent = 100 * changed / Math.max(1, length);
        // Python 的 round 在正好半整数时取偶数。
        const rounded = percent % 2 === 0.5 ? Math.floor(percent) : Math.round(percent);
        result.flagged.push({ path, reason: `正文改了约 ${changed} 个字（${rounded}%）` });
      }
    }
  }
  return result;
}
