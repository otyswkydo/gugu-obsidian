// 流程台的看板（流程台页就是一块 Notion 式看板）。纯函数：列、卡面、拖到别的列做什么。
//   每一步一列；卡片的 步骤 认不出的放最后一列「步骤对不上」。第一步带 缓冲: 的，第一列是选题池。
//   拖卡片换列 = 换步骤（改 步骤:、重写导航页标记块、记流转），不建文件；哪一列都能拖进拖出（#152 没有开工门）。
//   看板上的卡都算没做完；点「完成并归档」才算一次产出。
import { linkTarget } from "../frontmatter";
import { P, re } from "../paths";
import { ARCHIVED, isCardFolder, cleanName, poolStep, type Flow, type Fm, type Transition } from "./flowfile";
import { daysInStep, isStuck } from "./stats";
import { diffDays, shortDate, normDue } from "../day";
import { assessOf, shelved, type LoadedCard } from "./card";
import { navBlockFor, stripNavBlock, withNavBlock } from "./navpage";
import { formatRelatedSection, type RelatedAsset } from "../related";

export const UNKNOWN_STEP = "步骤对不上";

export interface Column {
  step: string;
  cards: LoadedCard[];
  /** 流程.md 里有这一步（「步骤对不上」那一列没有） */
  known: boolean;
}

/** 旧卡残留的 状态: 完成（#152 前在最后一步做完、没归档的）：不算卡住、临近截止、进行中 */
const legacyDone = (c: LoadedCard) => c.nav.fm["状态"] === "完成";
/** 在池子里（第一步带 缓冲: 的第一列） */
const inPool = (flow: Flow, c: LoadedCard) => c.step === poolStep(flow);

/** 看板的列：流程的每一步，再加上步骤对不上的（有才加）。hideEmpty = 不显示空列 */
export function columns(flow: Flow, cards: LoadedCard[], hideEmpty = false): Column[] {
  const out: Column[] = flow.steps.map((s) => {
    return { step: s.name, cards: cards.filter((c) => c.step === s.name), known: true };
  });
  const lost = cards.filter((c) => !flow.steps.some((s) => s.name === c.step));
  if (lost.length) out.push({ step: UNKNOWN_STEP, cards: lost, known: false });
  // 隐藏空列时第一列总留着：空看板也有「+ 新建」
  return hideEmpty ? out.filter((c, i) => c.cards.length || (i === 0 && c.known)) : out;
}

export type Drop =
  | { kind: "none" } // 放回原来那一列
  | { kind: "move"; step: string } // 换步骤
  | { kind: "refuse"; why: string };

/** 把一张卡拖到某一列，要做什么 */
export function dropAction(flow: Flow, card: LoadedCard, to: string): Drop {
  if (to === card.step) return { kind: "none" };
  if (to === UNKNOWN_STEP || !flow.steps.some((s) => s.name === to)) return { kind: "refuse", why: "这一列不是流程里的步骤" };
  return { kind: "move", step: to };
}

export interface Face {
  /** 属性小标签（原型）：课程、分组、领域，截止「12/5 截止」（有值才显示），字数「3000 字」，搁置、池子里的「可做」（标题只写题目，这些不进标题） */
  chips: string[];
  /** 截止在今天起 7 天内（含今天）且还没做完：橙色「临近截止」标签 */
  soon: boolean;
  /** 「在这一步 3 天」（池子里没进过流转的卡从记下那天算起）；卡住时旁边多一个「卡住」标签 */
  when: string;
  /** 同一个意思，表格里用：列名已经写了「在这一步」，只写「3 天」「今天」 */
  stay: string;
  stuck: boolean;
  /** 两行摘要（属性 摘要:，没有就用正文第一段；标记块不算） */
  summary: string;
}

/** 「[a, b]」「a, b」「a」都认 */
const listOf = (v: string | undefined) =>
  (v ?? "")
    .replace(/^\[(?!\[)/, "")
    .replace(/(?<!\])\]$/, "")
    .split(/[,，]/)
    .map(linkTarget)
    .filter(Boolean);

/** 正文第一段（跳过属性区、标题、引用、注释和「## 相关」一节） */
export function firstParagraph(text: string): string {
  const body = stripNavBlock(text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, ""));
  const out: string[] = [];
  let inRelated = false;
  for (const l of body.split(/\r?\n/)) {
    const t = l.trim();
    if (/^##\s+/.test(t)) {
      inRelated = /^##\s+相关\s*$/.test(t);
      if (out.length) break;
      continue;
    }
    if (inRelated) continue;
    if (!t) {
      if (out.length) break;
      continue;
    }
    if (/^(#|>|<!--|---|```)/.test(t)) {
      if (out.length) break;
      continue;
    }
    out.push(t.replace(/^[-*]\s+(\[[ xX]\]\s+)?/, ""));
  }
  return out.join(" ");
}

/** 临近截止：有具体日期，且在今天起 7 天内（含今天）。 */
export function isSoon(due: string, today: string): boolean {
  const date = normDue(due);
  if (date?.length !== 10) return false;
  const n = diffDays(date, today);
  return n >= 0 && n <= 7;
}

/** 卡面。在这一步几天照常显示；卡住只对写了节拍的流程算：停满节拍的一半（向上取整），且未搁置、不在池子 */
export function cardFace(flow: Flow, c: LoadedCard, trans: Transition[], today: string): Face {
  const fm = c.nav.fm;
  const chips: string[] = [];
  const pool = inPool(flow, c);
  chips.push(...listOf(fm["课程"]).slice(0, 1), ...listOf(fm["分组"]).slice(0, 1), ...listOf(fm["领域"]).slice(0, 2));
  const due = fm["截止"]?.trim() ?? "";
  if (due) {
    const date = normDue(due);
    const label = date ? (date.length === 7 ? `${+date.slice(5)}月` : `${shortDate(date, today)} `) : due;
    chips.push(`${label}截止`);
  }
  const words = fm["字数"]?.trim();
  if (words) chips.push(/^\d+$/.test(words) ? `${words} 字` : words);
  const off = shelved(c);
  if (off) chips.push("搁置");
  else if (pool && assessOf(c) === "可做") chips.push("可做");
  const day = fm["日期"] ?? "";
  let days = daysInStep(c.name, c.step, trans, today);
  const entered = days > 0 || trans.some((t) => t.card === c.name && t.to === c.step);
  if (!entered && /^\d{4}-\d{2}-\d{2}/.test(day)) days = Math.max(0, diffDays(today, day.slice(0, 10)));
  const stuck = !pool && !off && !legacyDone(c) && isStuck(flow.beat, days);
  const when = days ? `在这一步 ${days} 天` : pool ? "" : "今天到这一步";
  const stay = days ? `${days} 天` : pool ? "" : "今天";
  const summary = (fm["摘要"] || firstParagraph(c.nav.text)).slice(0, 120);
  const soon = isSoon(due, today) && !off && !legacyDone(c);
  return { chips, soon, when, stay, stuck, summary };
}

/** 卡住的张数 */
export const stuckCount = (flow: Flow, cards: LoadedCard[], trans: Transition[], today: string) => cards.filter((c) => cardFace(flow, c, trans, today).stuck).length;

/** 切换菜单每项的计数：进行中 = 在流程的某一步（含最后一步）、不在池子、没搁置；卡住同看板 */
export function flowCounts(flow: Flow, cards: LoadedCard[], trans: Transition[], today: string): { active: number; stuck: number } {
  const active = cards.filter((c) => !shelved(c) && !legacyDone(c) && !inPool(flow, c) && flow.steps.some((s) => s.name === c.step)).length;
  return { active, stuck: stuckCount(flow, cards, trans, today) };
}

/** 「+ 新建」建的题目文件夹：导航页 <题目>.md（带标记块、有相关资产时的 ## 相关、## 素材、## 记录）。写 步骤: <所在列>，第一列再加 评估: 模糊。不建步骤文件 */
export function newCard(
  flow: Flow, step: string, title: string, today: string,
  env = { hasSetting: false }, related: readonly RelatedAsset[] = [],
): { dir: string; path: string; text: string } {
  const name = cleanName(title);
  if (!name) throw new Error("题目是空的，或者只有不能用在文件名里的字符");
  if (!isCardFolder(name)) throw new Error(`「${name}」是流程台专用文件夹，请换个题目`);
  const dir = `${P.flows}/${flow.name}/${name}`;
  const prop = `步骤: ${step}` + (step === flow.steps[0]?.name ? "\n评估: 模糊" : "");
  const head = `---\n流程: "[[${flow.name}]]"\n${prop}\n日期: ${today}\n---\n# ${name}\n`;
  const path = `${dir}/${name}.md`;
  // 「相关」放在素材前面：AI 往导航页末尾追加记录时不会落进这一节
  const rel = related.length ? `\n${formatRelatedSection(related)}\n` : "";
  return { dir, path, text: withNavBlock(head, navBlockFor(flow, path, head, env)) + rel + "\n## 素材\n\n## 记录\n" };
}

/** 列头「n / 上限」：搁置的卡不占名额；没写上限只写张数；超了 over */
export function capLabel(cap: number | null, cards: LoadedCard[]): { text: string; over: boolean } {
  const n = cards.filter((c) => !shelved(c)).length;
  return { text: cap === null ? String(n) : `${n} / ${cap}`, over: cap !== null && n > cap };
}

/** 节拍胶囊的字（只读） */
export const beatLabel = (flow: Flow) => (flow.beat === null ? "节拍不固定" : `每 ${flow.beat} 天一篇`);

export const archiveDir = (flow: Pick<Flow, "name">) => `${P.flows}/${flow.name}/归档`;

export interface ArchivedCard {
  /** 题目（导航页文件名） */
  name: string;
  /** 归档里的导航页路径 */
  path: string;
  /** 归档日：流转「→ 归档」那一行；旧卡没记过 = null */
  date: string | null;
  /** 导航页属性 复盘:（日期或「无」）；没写 = null */
  review: string | null;
}

/** 归档里的卡：<流程>/归档/<文件夹>/<题目>.md，文件夹是题目或同名归档加的「 2」「 3」后缀。
 *  同名的几张按后缀排，和流转里这个名字的「→ 归档」从后往前对（没记过的旧卡在最前面） */
export function archivedCards(flow: Pick<Flow, "name">, files: { path: string; fm: Fm }[], trans: Transition[]): ArchivedCard[] {
  const root = archiveDir(flow) + "/";
  const folders = new Map<string, { name: string; path: string; n: number; fm: Fm }>();
  for (const { path, fm } of files) {
    if (!path.startsWith(root)) continue;
    const parts = path.slice(root.length).split("/");
    if (parts.length !== 2 || !parts[1].endsWith(".md")) continue;
    const name = parts[1].slice(0, -3);
    const n = parts[0] === name ? 1 : new RegExp(`^${re(name)} (\\d+)$`).exec(parts[0])?.[1];
    if (!n) continue;
    // 题目本身可以以数字结尾，优先读与文件夹完全同名的导航页。
    if (parts[0] === name || !folders.has(parts[0])) folders.set(parts[0], { name, path, n: +n, fm });
  }
  const found = [...folders.values()];
  const out: ArchivedCard[] = [];
  for (const name of [...new Set(found.map((x) => x.name))]) {
    const same = found.filter((x) => x.name === name).sort((a, b) => a.n - b.n);
    const dates = trans.filter((t) => t.card === name && t.to === ARCHIVED).map((t) => t.date).sort();
    const skip = same.length - dates.length;
    same.forEach((x, i) => {
      const r = x.fm?.["复盘"];
      out.push({ name, path: x.path, date: i >= skip ? dates[i - skip] : null, review: r === undefined || r === null || r === "" ? null : String(r) });
    });
  }
  return out.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.name.localeCompare(b.name, "zh"));
}

/** 卡放下后在目标列里的位置（0 起，= 排在这一列第几张卡前面）。列里的顺序就是 cards 的顺序（读文件的顺序），不看放在哪；
 *  放不下（回原列、不让拖）算不出，返回 null */
export function dropIndex(flow: Flow, cards: LoadedCard[], dragged: LoadedCard, to: string): number | null {
  if (dropAction(flow, dragged, to).kind !== "move") return null;
  const at = cards.indexOf(dragged);
  if (at < 0) return null;
  return cards.filter((c) => c !== dragged && c.step === to && cards.indexOf(c) < at).length;
}
