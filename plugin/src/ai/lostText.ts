// AI 把收件箱笔记移进废纸篓以后，看看每句原话搬到了哪：这次写过的文件里都找不到的列出来，只提示，不拦。
//   按句比，不看意思：我的/ 里只许改错字，按连续三个字的重合算；整理/ 里（待办、项目、知识）允许改写成短句，另看短句的字是不是大多出自这一句。
//   阈值用虚构案例和三轮真 AI 整理定的（test/ai/lost-text.test.ts）。改写得完全换了字的会误报，一句里只丢了半句的抓不到。
import { MINE } from "../paths";
import { bodyOf, SHARE_NOISE, urlKey, withoutProps } from "./guard";

/** 一句里有这么多字能在写过的文件里连着找到，就算搬走了 */
const FOUND = 0.35;
/** 改写成的短句里，这么多字出自原句才算同一件事 */
const REWRITTEN = 0.7;
/** 去掉日期后不到 5 个字的（「好困」「## 12月3日」）不查 */
const MIN_CHARS = 5;

const MD_LINK = /(?<!!)\[([^\]\n]*)\]\(<?https?:\/\/[^)\s>]*>?\)/g;
const URL = /https?:\/\/[^\s<>()[\]【】]+/g;
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const grams = (s: string, n: number) => { const c = [...s]; return c.slice(n - 1).map((_, i) => c.slice(i, i + n).join("")); };

/** 要查的原话：一句一条（列表、引用符号去掉），链接另列。不查：属性、收工包（AI 写的）、嵌入的图、开头的标题（常被换成文件名）、「来源：」行（挪进属性） */
function pieces(raw: string): { texts: string[]; urls: string[] } {
  const text = withoutProps(raw)
    .replace(/^# 收工包[\s\S]*?(?=^# (?!收工包)|^---\s*$|(?![\s\S]))/gm, "")
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)|<!--[\s\S]*?-->/g, "").replace(SHARE_NOISE, "")
    .replace(/^\s*#{1,6} .*(?:\n|$)/, "");
  const texts = text.replace(MD_LINK, "$1").replace(URL, "\n").split(/\r?\n|(?<=[。！？!?；;…])/u)
    .map((l) => l.replace(/^\s*(?:(?:[-*+>]|#+|\d+[.、)]|\[[ x]\])\s*)+/u, "").replace(/^来源[:：].*/, "").trim())
    .filter((s) => [...norm(s).replace(/\d+[年月日]?|周[一二三四五六日天]/gu, "")].length >= MIN_CHARS);
  return { texts, urls: [...new Set(text.match(URL) ?? [])] };
}

/** 一共几句 */
export const lostCount = (log: { lost?: { texts: string[] }[] }) => (log.lost ?? []).reduce((n, { texts }) => n + texts.length, 0);

/** 整理/ 里写过的一行行短句，去掉日期和「（AI）：」 */
const shortLines = (text: string) => withoutProps(text).split(/\r?\n|(?<=[。；;])/)
  .map((l) => norm(l.replace(/[📅⏳]\s*\d{4}-\d\d-\d\d/gu, "").replace(/^\s*-\s*\d{4}-\d\d-\d\d（AI）[：:]?/, "")))
  .filter((l) => [...l].length >= 3);

/** written：这次写过的文件（路径 → 全文）；rest：库里别的笔记，原样有这一句也算找到，要用到才读 */
export function lostText(note: string, written: Map<string, string>, rest: () => string[] = () => []): string[] {
  const { texts, urls } = pieces(note);
  if (!texts.length && !urls.length) return [];
  const names = [...written.keys()].map((p) => norm(p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/, "")));
  const bodies = [...written.values()].map((t) => norm(bodyOf(t)));
  const three = new Set(bodies.flatMap((b) => grams(b, 3)));
  const lines = [...written].filter(([p]) => !p.startsWith(MINE + "/")).flatMap(([, t]) => shortLines(t));
  const found = (s: string) => {
    const n = norm(s), chars = [...n];
    if ([...names, ...bodies].some((b) => b.includes(n))) return true;
    const hit = new Set<number>();
    grams(n, 3).forEach((g, i) => { if (three.has(g)) for (let j = i; j < i + 3; j++) hit.add(j); });
    if (hit.size / chars.length >= FOUND) return true;
    const own = new Set(chars), two = new Set(grams(n, 2));
    return lines.some((l) => [...l].filter((c) => own.has(c)).length / [...l].length >= REWRITTEN && grams(l, 2).filter((g) => two.has(g)).length >= 2);
  };
  const raw = [...written.values()].join("\n").toLowerCase();
  const missing = [...texts.filter((s) => !found(s)), ...urls.filter((u) => !raw.includes(urlKey(u)))];
  if (!missing.length) return [];
  const others = rest(), bodiesElsewhere = others.map((t) => norm(bodyOf(t))), rawElsewhere = others.join("\n").toLowerCase();
  return missing.filter((s) => /^https?:/.test(s) ? !rawElsewhere.includes(urlKey(s)) : !bodiesElsewhere.some((b) => b.includes(norm(s))));
}
