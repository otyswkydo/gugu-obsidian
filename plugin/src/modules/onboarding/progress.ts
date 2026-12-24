import { STEPS, type StepId } from "./copy";
import { FIRST_PROJECT, LEGACY_FIRST } from "../projects/planAsk";
// 「开始」清单（ADR-0007）：第一个项目和四项加深做到哪，存在 整理/11 画像/现状.md 的「## 开始」一节，
// 插件或 AI 做完一项打 [x]（价值观问卷计分、愿景有了草稿、例行面板保存时插件自己勾），用户在开始弹窗里点「跳过」时插件写 [-]。格式见 系统/技能/start/SKILL.md。
// 开始弹窗的八步里，后五步就是这五行（见 copy.ts 的 STEPS）。
//   ## 开始
//   - [x] 第一个项目（旧库写「快速开始」，照样认）
//   - [ ] 导入旧材料
//   - [-] 价值观问卷（旧库写「画像和量表」，照样认）
//   - [ ] 愿景
//   - [ ] 例行（旧库写「例行和流程」，照样认）

// 开始弹窗的进度：step、skipped 随库存在 .lifesystem/state.json（跨设备一致），loginOk 留在本机 localStorage
/** v：2 起按步骤 id 存；step：弹窗停在哪一步；skipped：点过「跳过」的步；loginOk：本机上次查到已登录的是哪个 AI（loginKey），换了 AI 或主页 AI 报没登录就不算 */
export type Progress = { v?: 2; step?: StepId; skipped?: StepId[]; loginOk?: string };
/** 旧版按下标存（0 示例 1 登录 2 导入 3 日历 4 第一个项目），读到就换成 id */
const OLD_ORDER: StepId[] = ["demo", "ai", "import", "calendar", "quick"];
export function migrateProgress(raw: unknown): Progress {
  const p = (raw ?? {}) as { v?: number; step?: unknown; skipped?: unknown[]; loginOk?: string };
  if (p.v === 2) return p as Progress;
  const id = (x: unknown) => (typeof x === "number" ? OLD_ORDER[x] : undefined);
  return { v: 2, step: id(p.step), skipped: (p.skipped ?? []).map(id).filter((x): x is StepId => !!x), loginOk: p.loginOk };
}

export interface Deepen {
  /** 开始弹窗里对应的步 */
  id: StepId;
  /** 清单里这一行的名字 */
  name: string;
  /** 认这一行用的关键词（AI 可能写得略有出入） */
  key: string;
  /** 旧库里这一行的关键词（改名前的写法），照样认 */
  legacy?: string;
}

export const DEEPEN: Deepen[] = [
  { id: "import", name: "导入旧材料", key: "导入" },
  { id: "portrait", name: "价值观问卷", key: "价值观", legacy: "画像" },
  { id: "vision", name: "愿景", key: "愿景" },
  // 旧库写「例行和流程」，key「例行」照样认
  { id: "routines", name: "例行", key: "例行" },
];
export const PORTRAIT_DEEPEN = DEEPEN.find((d) => d.id === "portrait")!;
export const VISION_DEEPEN = DEEPEN.find((d) => d.id === "vision")!;
export const ROUTINES_DEEPEN = DEEPEN.find((d) => d.id === "routines")!;
/** 清单里这一行是不是这一项（新名字或旧库的写法） */
export const isItemLine = (line: string, d: { key: string; legacy?: string }) => line.includes(d.key) || (!!d.legacy && line.includes(d.legacy));

type Mark = "todo" | "done" | "skipped";
export interface StartList { quick: Mark; items: Record<string, Mark> }

const ITEM = /^\s*[-*]\s*\[(.)\]\s*(.+)$/;
const markOf = (c: string): Mark => (c === " " ? "todo" : c === "-" ? "skipped" : "done");

/** 读现状.md 的「## 开始」；没有这一节返回 null。清单里没写的加深算没做 */
export function parseStart(md: string | null): StartList | null {
  if (!md) return null;
  const m = /^##\s*开始\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(md);
  if (!m) return null;
  const out: StartList = { quick: "todo", items: Object.fromEntries(DEEPEN.map((d) => [d.name, "todo" as Mark])) };
  for (const line of m[1].split(/\r?\n/)) {
    // 旧写法「- 快速开始 ✓」（start 技能改格式之前写的）：带 ✓ 的算做完，其余算没做
    const it = ITEM.exec(line) ?? (/^\s*[-*]\s*(.+)$/.exec(line) && [line, /[✓✔]/.test(line) ? "x" : " ", line.replace(/^\s*[-*]\s*/, "")]);
    if (!it) continue;
    if (it[2].includes(FIRST_PROJECT) || it[2].includes(LEGACY_FIRST)) out.quick = markOf(it[1]);
    const d = DEEPEN.find((x) => isItemLine(it[2], x));
    // 季度回顾里答了「不要」的行尾有「（不再提：日期）」：和跳过一样，开始卡不再露它
    if (d) out.items[d.name] = /不再提/.test(it[2]) && it[1] === " " ? "skipped" : markOf(it[1]);
  }
  return out;
}

/** 一步过了没有：做完 done、跳过 skipped，没过就没有这一项 */
export type Passed = Partial<Record<StepId, "done" | "skipped">>;

/** 清单五行各自算到哪一步：做完 / 跳过（没做的不写） */
export function listMarks(list: StartList | null): Passed {
  if (!list) return {};
  const out: Passed = {};
  const put = (id: StepId, m: Mark) => { if (m !== "todo") out[id] = m; };
  put("quick", list.quick);
  for (const d of DEEPEN) put(d.id, list.items[d.name]);
  return out;
}

/** 本机和环境准备的三步：第一个项目做完后不再挡着开始卡（还能在弹窗里点开做） */
const SETUP = new Set<StepId>(["demo", "ai", "calendar"]);

/** 开始卡露哪一步：第一个没过的；都过了返回 null，开始卡不出现。
 *  retired：没有「开始」清单、但已经有项目的老库，和以前一样开始卡不出现 */
export function nextOpen(passed: Passed, retired = false): StepId | null {
  if (retired) return null;
  const pastSetup = passed.quick === "done";
  return STEPS.find((s) => !passed[s.id] && !(pastSetup && SETUP.has(s.id)))?.id ?? null;
}

/** 跳过清单里的一行（第一个项目或一项加深）：那一行改成 [-]；没有这一行就补在「## 开始」末尾。没有「## 开始」一节原样返回 */
export const skipStartItem = (md: string, d: { name: string; key: string; legacy?: string }) => setStartItem(md, d, "-");
/** 插件做完一项（如价值观问卷计分写进画像）：那一行改成 [x]，跳过过的也改 */
export const markStartItem = (md: string, d: { name: string; key: string; legacy?: string }) => setStartItem(md, d, "x");

function setStartItem(md: string, d: { name: string; key: string; legacy?: string }, mark: "-" | "x"): string {
  const head = /^##\s*开始\s*$/m.exec(md);
  if (!head) return md;
  const start = head.index + head[0].length;
  const rest = md.slice(start);
  const next = /^##\s/m.exec(rest);
  const end = next ? start + next.index : md.length;
  const lines = md.slice(start, end).split("\n");
  // 旧写法没有方括号（「- 愿景和目标」）的行也认，原地改成「- [-] …」，不另补一行
  const i = lines.findIndex((l) => /^\s*[-*]\s/.test(l) && isItemLine(l, d));
  if (i >= 0) lines[i] = ITEM.test(lines[i]) ? lines[i].replace(/\[.\]/, `[${mark}]`) : lines[i].replace(/^(\s*[-*])\s*/, `$1 [${mark}] `);
  else {
    let last = lines.length - 1;
    while (last > 0 && !lines[last].trim()) last--;
    lines.splice(last + 1, 0, `- [${mark}] ${d.name}`);
  }
  return md.slice(0, start) + lines.join("\n") + md.slice(end);
}
