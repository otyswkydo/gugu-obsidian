// 方向页：从 画像.md 读分节结论、量表和待追问。
export interface PortraitSection {
  title: string;
  /** 三级标题所属的二级标题名（用于识别「## AI 怎么跟我打交道」下的子节） */
  group?: string;
  items: { text: string; sure: string | null; date: string | null; reviewed: string | null; raw: string }[];
}
export interface Portrait {
  sections: PortraitSection[];
  /** `## 待追问` 下的条目：用户点了「不对」的，或以前留下的问题；每周回顾来问 */
  pending: string[];
}

const PENDING = "待追问";

const clean = (s: string) =>
  s
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, _a: string, b?: string) => (b ?? "").trim())
    .replace(/[（(]\s*[、，,\s]*[）)]/g, "")
    .replace(/\s*[、，,]\s*(?=[。；;，,]|$)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

export function parsePortrait(text: string | null): Portrait | null {
  if (text === null) return null;
  const lines = text.split(/\r?\n/);
  const out: Portrait = { sections: [], pending: [] };
  const frontmatterEnd = lines[0]?.trim() === "---" ? lines.findIndex((line, i) => i > 0 && line.trim() === "---") : -1;
  let cur: PortraitSection | null = null;
  let top = "";
  const cleanTitle = (s: string) => s.replace(/^第\s*\d+\s*层\s*[·・]\s*/, "").replace(/（.*?）$/, "").trim();
  for (let i = frontmatterEnd + 1; i < lines.length; i++) {
    const h = /^(#{2,3})\s+(.+?)\s*$/.exec(lines[i]);
    if (h) {
      const level = h[1].length;
      const rawTitle = h[2].trim();
      if (level === 2) top = rawTitle === PENDING ? PENDING : cleanTitle(rawTitle);
      if (rawTitle === PENDING || (level === 3 && top === PENDING)) { cur = { title: PENDING, items: [] }; continue; }
      // 旧画像中的霍兰德问卷只作为原文保留。
      if (/[（(]霍兰德(?:\s+[^）)]+)?[）)]$/u.test(h[2])) { cur = null; continue; }
      cur = { title: cleanTitle(rawTitle), ...(level === 3 && top ? { group: top } : {}), items: [] };
      out.sections.push(cur);
      continue;
    }
    const it = /^\s*-\s+(.*\S)\s*$/.exec(lines[i]);
    if (!it || !cur) continue;
    if (cur.title === PENDING) { if (!/^(无|暂无)。?$/.test(it[1])) out.pending.push(it[1]); continue; }
    const [main, ...rest] = it[1].split(/\s*｜\s*/);
    const sure = rest.map((x) => /^把握[:：]\s*(.+)$/.exec(x)?.[1] ?? null).find(Boolean) ?? null;
    // 证据（[[链接]]）之前的那句是结论
    const head = main.split(/\s*\[\[/)[0];
    const text = clean(head.length >= 4 ? head : main).replace(/[。；;，,、\s]+$/, "");
    const reviewed = rest.map((x) => /^已看过[:：]\s*(\d{4}-\d{2}-\d{2})$/.exec(x)?.[1] ?? null).find(Boolean) ?? null;
    if (text && !/^(待测|问卷结果待填)。?$/.test(text.replace(/^[^：:]+[：:]\s*/, ""))) cur.items.push({ text, sure: sure ? sure.replace(/[（(].*$/, "").trim() : null, date: rest.find((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)) ?? null, reviewed, raw: lines[i].replace(/\s+$/, "") });
  }
  out.sections = out.sections.filter((s) => s.items.length);
  return out;
}

const dayNum = (d: string) => Date.parse(d + "T00:00:00Z") / 864e5;

/** 近 days 天（含今天）有日期的结论，新的在前；没日期的不算「变化」 */
export interface PortraitChange { section: string; text: string; sure: string | null; date: string; reviewed: string | null; raw: string; evidence: string }

/** 数值结论（量表分数「外向性：3.2 / 5」）：数字变了直接更新，不用用户判断对不对；只有语言描述才问「对 / 不对」 */
export const isNumericConclusion = (text: string) =>
  /[：:]\s*\d+(?:\.\d+)?\s*\/\s*\d+/.test(text)
  || /[：:]\s*[-+−]?\d+(?:\.\d+)?(?:\s*(?:[/→~～]|升至|降至)\s*\d+(?:\.\d+)?)?\s*(?:分|%|％)?$/.test(text)
  || /[：:]\s*(?:高|中|低)\s*→\s*(?:高|中|低)$/.test(text);
export function recentChanges(p: Portrait, today: string, days = 30): PortraitChange[] {
  const out: PortraitChange[] = [];
  for (const s of p.sections) for (const it of s.items) {
    if (!isNumericConclusion(it.text) && it.date && dayNum(today) - dayNum(it.date) < days && dayNum(it.date) <= dayNum(today)) {
      out.push({ section: s.title, text: it.text, sure: it.sure, date: it.date, reviewed: it.reviewed, raw: it.raw, evidence: annotatedEvidence(it.raw) ?? "" });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

const VALUES = ["自主", "刺激", "享乐", "成就", "权力", "安全", "遵从", "传统", "关爱", "普世"];
/** 量表中心化差值：保留带符号的原分数供雷达提示。 */
export function valueDeltas(p: Portrait) {
  return p.sections.filter(section => section.title === "价值观").flatMap(section => section.items).flatMap(item => {
    const score = /^([^：:]+)[：:]\s*([+-]\d+(?:\.\d+)?)$/.exec(item.text);
    return score && VALUES.includes(score[1]) ? [{ name: score[1], value: Number(score[2]), tip: item.text }] : [];
  });
}

function annotatedEvidence(raw: string): string | undefined {
  const annotated = raw.split("｜").find((part) => /^\s*(依据|证据)[：:]/.test(part));
  return annotated?.replace(/^\s*(依据|证据)[：:]\s*/, "").trim();
}

/** 图表提示也支持结论后直接链接的原话。 */
function evidence(raw: string): string {
  return annotatedEvidence(raw) ?? Array.from(raw.matchAll(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g), (link) => link[2] ?? link[1]).join("、");
}

const WEIGHT: Record<string, number> = { 高: 3, 中: 2 };

/** 价值观雷达：每个价值按结论的把握加权（高 3、中 2、低和没写 1）求和；带〔价值〕标签的结论不满 3 条不画（返回 null） */
export function valueRadar(p: Portrait): { name: string; weight: number; tip: string }[] | null {
  const sec = p.sections.find((s) => s.title === "价值观");
  const tagged = (sec?.items ?? []).flatMap((it) => {
    const name = /^〔([^〕]+)〕/.exec(it.text)?.[1];
    return name && VALUES.includes(name) ? [{ name, w: WEIGHT[it.sure ?? ""] ?? 1, text: it.text.replace(/^〔[^〕]+〕/, ""), sure: it.sure, evidence: evidence(it.raw) }] : [];
  });
  if (tagged.length < 3) return null;
  return VALUES.map((name) => {
    const related = tagged.filter((t) => t.name === name);
    const lines = related.map((t) => [t.text, t.sure && `把握：${t.sure}`, t.evidence && `依据：${t.evidence}`].filter(Boolean).join("\n"));
    return { name, weight: related.reduce((n, t) => n + t.w, 0), tip: [name, ...(lines.length ? lines : ["还没看到相关结论"])].join("\n") };
  });
}

const REVIEWED_TAIL = /\s*｜\s*已看过[:：]\s*\d{4}-\d{2}-\d{2}/;

/** 点「对」写 `｜已看过：日期`，「撤回」（date 传 null）删掉它；按原行定位，其余内容和换行不动。找不到原行就抛错 */
export function setReviewed(text: string, change: { raw: string }, date: string | null): string {
  const parts = text.split(/(\r?\n)/);
  const at = parts.findIndex((l, i) => i % 2 === 0 && l.replace(/\s+$/, "") === change.raw);
  if (at < 0) throw new Error("画像里找不到这一条，可能已经改过");
  const [, body, tail] = /^(.*?)(\s*)$/.exec(parts[at]) as RegExpExecArray;
  const bare = body.replace(REVIEWED_TAIL, "");
  parts[at] = (date ? `${bare}｜已看过：${date}` : bare) + tail;
  return parts.join("");
}

const disputedPrefix = (conclusion: string) =>
  `关于「${conclusion.replace(/\s+/g, " ")}」：用户说不对，`;
export const disputedEntry = (conclusion: string, reason: string) =>
  disputedPrefix(conclusion) + reason.replace(/\s+/g, " ").trim();

/** 全部未核对（没有 已看过、也没被点不对）的语言结论，不限 30 天，按日期倒序 */
export function unreviewedChanges(portrait: Portrait, today: string): PortraitChange[] {
  const out: PortraitChange[] = [];
  const todayNum = dayNum(today);
  for (const s of portrait.sections) for (const it of s.items) {
    if (isNumericConclusion(it.text) || it.reviewed) continue;
    if (portrait.pending.some((entry) => entry.startsWith(disputedPrefix(it.text)))) continue;
    if (it.date && dayNum(it.date) > todayNum) continue;
    out.push({ section: s.title, text: it.text, sure: it.sure, date: it.date ?? "", reviewed: it.reviewed, raw: it.raw, evidence: annotatedEvidence(it.raw) ?? "" });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

const ASKED = /｜\s*问过[:：]\s*\d{4}-\d{2}-\d{2}/;
const FOLLOWUPS_PER_WEEK = 2;
export interface Followup { kind: "不对" | "待追问" | "把握低"; line: string; /** 点「不对」的那条结论原行；画像里已经没有了是 null */ conclusion: string | null }

/** 每周回顾第 1 轮顺带问画像的题：先问点过「不对」的，再问别的待追问，合计最多 2 条；都没有才挑最早的 1 条把握低的。
 *  标了「问过」的不再问（用户跳过了）；点过「对」的、量表分数不问 */
export function weeklyFollowups(p: Portrait | null): Followup[] {
  if (!p) return [];
  const items = p.sections.flatMap((s) => s.items).filter((it) => !isNumericConclusion(it.text));
  const disputedBy = (entry: string) => items.find((it) => entry.startsWith(disputedPrefix(it.text)));
  const rows = p.pending.filter((entry) => !ASKED.test(entry)).map((entry): Followup => ({
    kind: /^关于「.+」：用户说不对，/.test(entry) ? "不对" : "待追问", line: `- ${entry}`, conclusion: disputedBy(entry)?.raw.trim() ?? null,
  }));
  if (rows.length) return [...rows.filter((r) => r.kind === "不对"), ...rows.filter((r) => r.kind !== "不对")].slice(0, FOLLOWUPS_PER_WEEK);
  const disputed = new Set(p.pending.map(disputedBy));
  return items.filter((it) => it.sure === "低" && !it.reviewed && !ASKED.test(it.raw) && !disputed.has(it))
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "")).slice(0, 1)
    .map((it) => ({ kind: "把握低", line: it.raw.trim(), conclusion: null }));
}

/** 点「不对」：在 `## 待追问` 追加一条带原因的行，下次每周回顾问它；没有这一节就补一节 */
export function addDisputed(text: string, conclusion: string, reason: string): string {
  const line = `- ${disputedEntry(conclusion, reason)}`;
  const lines = text.replace(/\s+$/, "").split(/\r?\n/);
  const at = lines.findIndex((l) => /^##\s+待追问\s*$/.test(l));
  if (at < 0) return `${lines.join("\n")}\n\n## 待追问\n${line}\n`;
  let end = at + 1;
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++;
  while (end > at + 1 && !lines[end - 1].trim()) end--;
  lines.splice(end, 0, line);
  return lines.join("\n") + "\n";
}

export function removeDisputed(text: string, entry: string): string {
  let pending = false;
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const at = lines.findIndex((line) => {
    if (/^#{1,2}\s/.test(line)) pending = /^##\s+待追问\s*$/.test(line);
    return pending && line.trim() === `- ${entry}`;
  });
  if (at < 0) throw new Error("画像里找不到这一条待追问，可能已经改过");
  lines.splice(at, 1);
  return lines.join("");
}
