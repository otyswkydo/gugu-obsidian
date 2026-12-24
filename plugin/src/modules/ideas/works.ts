import { isIndex } from "../../files";
import { P } from "../../paths";
import { setFrontmatter } from "../../frontmatter";
/** 作品类型（插件设置里的列表）。「其他」固定在列表里，不能删、不能改名 */
export interface WorkType { name: string }
// 作品状态：想看 → 在看 → 看完。
export type WorkStatus = "想看" | "在看" | "看完";
export const WORK_STATES: WorkStatus[] = ["想看", "在看", "看完"];
export const NEXT: Record<WorkStatus, WorkStatus | null> = { 想看: "在看", 在看: "看完", 看完: null };
export const WORKS_DIR = P.works;
export const isWorkNote = (path: string) => path.startsWith(WORKS_DIR + "/") && path.endsWith(".md") && !isIndex(path);

/** 新建一部作品的文件内容 */
export function newWork(kind: string, today: string, status: WorkStatus = "想看"): string {
  return `---\n类型: ${JSON.stringify(kind)}\n状态: ${status}\n日期: ${today}\n---\n`;
}

/** 旧笔记没有状态时视为看完。 */
export function workStatus(status: unknown): WorkStatus {
  return (status == null || status === "" ? "看完" : String(status)) as WorkStatus;
}

/** 去掉旧笔记文件名里的日期前缀。 */
export function workTitle(filename: string): string {
  return filename.replace(/^\d{4}-\d{2}-\d{2} /, "");
}

/** 把观后感写进当天的 ## YYYY-MM-DD 一节末尾（没有这一节就在文件末尾补），和「写感想」同一个格式。
 *  可以多行（列表、引用）；行首是 Markdown 标题记号的加反斜杠，免得变成标题、把日期一节截断。 */
export function appendWorkThought(text: string, day: string, words: string): string {
  const one = words.trim().split(/\r?\n/).map((l) => (/^#{1,6}(\s|$)/.test(l) ? "\\" + l : l)).join("\n");
  if (!one) return text;
  const lines = addDayHeading(text, day).replace(/\s*$/, "").split("\n");
  const head = lines.findIndex((l) => new RegExp(`^#{1,6}\\s+${day}\\s*$`).test(l.replace(/\r$/, "")));
  let end = head + 1;
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++;
  let at = end;
  while (at > head + 1 && !lines[at - 1].trim()) at--;
  lines.splice(at, 0, ...(at > head + 1 ? ["", one] : [one]));
  return `${lines.join("\n")}\n`;
}

export const OTHER_TYPE = "其他";
export const DEFAULT_WORK_TYPES: WorkType[] = ["书", "电影", "剧", "游戏", OTHER_TYPE].map((name) => ({ name }));
/** 读设置里存的列表：去空、去重（旧设置里的颜色不再用，丢掉）；没有「其他」就补在最后；不是列表用默认 */
export function normalizeWorkTypes(v: unknown): WorkType[] {
  if (!Array.isArray(v)) return DEFAULT_WORK_TYPES.map((t) => ({ ...t }));
  const out: WorkType[] = [];
  for (const x of v) {
    const name = typeof x?.name === "string" ? x.name.trim() : "";
    if (!name || out.some((t) => t.name === name)) continue;
    out.push({ name });
  }
  if (!out.some((t) => t.name === OTHER_TYPE)) out.push({ name: OTHER_TYPE });
  return out;
}
/** 首次加载（设置里还没有 workTypes）：默认 5 类 + 库里作品已有的别的类型，插在「其他」前面。已有设置原样规范化 */
export function initialWorkTypes(saved: unknown, existingKinds: unknown[]): WorkType[] {
  if (Array.isArray(saved)) return normalizeWorkTypes(saved);
  const base = DEFAULT_WORK_TYPES.map((t) => ({ ...t }));
  const extra = [...new Set(existingKinds.filter((k): k is string => typeof k === "string").map((k) => k.trim()).filter(Boolean))].filter((k) => !base.some((t) => t.name === k));
  base.splice(base.length - 1, 0, ...extra.map((name) => ({ name })));
  return base;
}
/** 文件里的 类型: 换成列表里的名字；不在列表里（删掉了、没写）归到「其他」，文件不改 */
export const kindOf = (raw: unknown, types: WorkType[]): string => {
  const k = typeof raw === "string" ? raw.trim() : "";
  return types.some((t) => t.name === k) ? k : OTHER_TYPE;
};

/** 看完后点「不写」时，判断作品是不是空文件（会被删掉）：没评分，正文也只有自动标题或占位内容。 */
export function isEmptyWork(text: string, title?: string): boolean {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  if (parseRating(/^评分:\s*(.*)$/m.exec(fm)?.[1]) !== null) return false;
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, "");
  const content = body.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    if (title && trimmed === `# ${title}`) return false;
    if (/^##\s+\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false; // 「写感想」先补的日期标题，下面没写字不算感想
    return !/^#\s*(?:标题|作品名)?\s*$/.test(trimmed) && !/^(?:占位|占位文字|写点什么(?:吧|…|\.\.\.)?)$/.test(trimmed);
  });
  return content.length === 0;
}

const unsafeName = /[\\/:*?"<>|#^[\]\u0000-\u001f]/u;
const usableType = (name: string) => !!name && !unsafeName.test(name) && !/^\.|\.$/u.test(name) &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name);
const pathKey = (name: string) => name.normalize("NFC").toLowerCase();

/** 文件夹名跟随类型，文件名沿用作品标题。 */
export function workFolder(kind: string): string {
  if (!usableType(kind)) throw new Error("类型名不能用作文件夹名");
  return `${WORKS_DIR}/${kind}`;
}

export function workPath(name: string, kind: string): string {
  const filename = name.replace(new RegExp(unsafeName, "gu"), "-").trim() + ".md";
  const path = `${workFolder(kind)}/${filename}`;
  if (isIndex(path)) throw new Error("「索引」是保留名称");
  return path;
}

export function sameWorkTitle(a: string, b: string): boolean {
  return pathKey(workTitle(a)) === pathKey(workTitle(b));
}

/** 评分只认 1–5 的整数；别的（空、小数、越界、文字）都当作未评分。 */
export function parseRating(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(/^["'](.*)["']$/, "$1").trim() : "";
  return /^[1-5]$/.test(s) ? Number(s) : null;
}

/** 有填但不合规（lint 只提示用）。未填不算。 */
export const isBadRating = (v: unknown): boolean => v != null && String(v).trim() !== "" && parseRating(v) === null;

/** 改分或清空（null）：只动属性块里的评分一行。 */
export function setRating(text: string, n: number | null): string {
  if (n !== null && parseRating(n) === null) throw new Error("评分只能是 1–5");
  return setFrontmatter(text, { 评分: n === null ? null : String(n) });
}

export interface WorkRow { name: string; kind: string; rating: number | null; date: string }
export interface WorkQuery { search?: string; kind?: string; rating?: number | null; sort?: "date" | "rating"; desc?: boolean }

/** 看完窗口：搜索（名称）、类型、评星筛选；按日期或评分排序，未评分总在最后。 */
export function queryWorks(rows: WorkRow[], q: WorkQuery): WorkRow[] {
  const s = (q.search ?? "").trim().toLowerCase();
  const out = rows.filter((r) => (!s || r.name.toLowerCase().includes(s)) && (!q.kind || r.kind === q.kind) && (q.rating == null || r.rating === q.rating));
  const dir = q.desc === false ? 1 : -1;
  return out.sort((a, b) => {
    if (q.sort === "rating") {
      if (a.rating === null && b.rating !== null) return 1;
      if (b.rating === null && a.rating !== null) return -1;
      if (a.rating !== b.rating) return dir * ((a.rating ?? 0) - (b.rating ?? 0));
    }
    return dir * a.date.localeCompare(b.date) || a.name.localeCompare(b.name, "zh");
  });
}

/** 「写感想」：末尾补当天的日期标题，已有就不补。 */
export function addDayHeading(text: string, day: string): string {
  if (new RegExp(`^#{1,6}\\s+${day}\\s*$`, "m").test(text)) return text;
  return `${text.replace(/\s*$/, "")}\n\n## ${day}\n`;
}

// ---- 编辑作品类型（想法页作品卡弹窗，保存到 settings.workTypes）----
/** 加一个类型，插在固定的「其他」前面；名字空或已有返回 null */
export function addWorkType(types: WorkType[], name: string): WorkType[] | null {
  const n = name.trim();
  if (!usableType(n) || types.some((t) => pathKey(t.name) === pathKey(n))) return null;
  const out = types.map((t) => ({ ...t }));
  out.splice(Math.max(0, out.findIndex((t) => t.name === OTHER_TYPE)), 0, { name: n });
  return out;
}
/** 删一个类型（「其他」不能删）；它下面的作品读成「其他」，文件不改 */
export const removeWorkType = (types: WorkType[], name: string): WorkType[] =>
  name === OTHER_TYPE ? types : types.filter((t) => t.name !== name).map((t) => ({ ...t }));
/** 改名（「其他」不能改；新名空或已有返回 null）。调用方要把作品文件里的 类型: 一起改过去，否则它们会掉进「其他」 */
export function renameWorkType(types: WorkType[], from: string, to: string): WorkType[] | null {
  const n = to.trim();
  if (from === OTHER_TYPE || !usableType(n) || n === OTHER_TYPE ||
      (n !== from && types.some((t) => pathKey(t.name) === pathKey(n)))) return null;
  return types.map((t) => (t.name === from ? { ...t, name: n } : { ...t }));
}
/** 每个类型下有几部作品（删除确认时写「N 部作品会归到「其他」」） */
export const countByType = (kinds: string[], types: WorkType[]): Record<string, number> => {
  const out: Record<string, number> = Object.fromEntries(types.map((t) => [t.name, 0]));
  for (const k of kinds) out[kindOf(k, types)]++;
  return out;
};
