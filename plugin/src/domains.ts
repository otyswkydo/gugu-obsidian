import { F } from "./paths";
// 领域（属性 领域: [..] 的可选值）和它们的颜色。插件不写死用户的领域：读 整理/11 画像/偏好.md 里「领域」那一行，
// 读不到用默认值；颜色按清单顺序从调色板里轮着取。项目的 颜色 属性写了颜色名就用它。
export const PREF_PATH = F.preferences;
export const DEFAULT_DOMAINS = ["学业职业", "健康", "关系", "兴趣", "财务", "生活事务"];
/** 领域、项目可用的颜色名（项目的 颜色 属性也写这些名字）；领域按清单顺序轮着取 */
export const PALETTE = ["blue", "green", "pink", "orange", "yellow", "purple", "cyan", "red"];

/** 颜色名 → 分类色变量（styles/base.css --ls-cat-*，Apple 系统色一套，深浅主题各一版）。不借 Obsidian 主题的 --color-*。
 *  分类色只当小记号用（圆点），不写字、不铺底（界面规则「颜色」）；日历「色块」样式另有色卡 styles/palette.css。
 *  red 和信号红（逾期、异常、今天）撞意思：映射到 brown，色相离红和其余七色都远，也不像警示 */
const CAT: Record<string, string> = { red: "brown" };

const lineRe = (key: string) => new RegExp(`^${key}\\s*(?:[（(][^）)]*[）)])?\\s*[：:]\\s*(.*)$`);

/** 偏好文件里「- **<key>**（……）：a、b、c」那一行的清单；没有这一行是 null */
function listLine(text: string | null, key: string): string[] | null {
  if (!text) return null;
  for (const raw of text.split("\n")) {
    const m = lineRe(key).exec(raw.replace(/\*\*/g, "").replace(/^\s*[-*]\s*/, "").trim());
    if (!m) continue;
    return [...new Set(m[1].split(/[、,，;；\/]/).map((x) => x.replace(/[`[\]"]/g, "").trim()).filter((x) => x && !/^[（(].*[）)]$/.test(x)))];
  }
  return null;
}

/** 从偏好文件里读领域清单（含收起的，颜色按它排）：「- **领域**（……）：a、b、c」或「领域：a, b」都认；没有就是 null */
export function parseDomains(text: string | null): string[] | null {
  const list = listLine(text, "领域");
  return list?.length ? list : null;
}

/** 用户在方向页收起的领域：还在「领域」清单里（颜色不变），方向页不显示，项目不再用 */
export const hiddenDomains = (text: string | null): string[] => listLine(text, "收起的领域") ?? [];

/** 方向页、复盘显示的领域：清单去掉收起的 */
export const shownDomains = (text: string | null): string[] => {
  const hidden = hiddenDomains(text);
  return (parseDomains(text) ?? DEFAULT_DOMAINS).filter((d) => !hidden.includes(d));
};

/** 改偏好文件里的一行清单：有这一行就换掉冒号后面，保留前面的说明；没有就加在「领域」那行后面（再没有就加在末尾） */
function setLine(text: string, key: string, label: string, list: string[]): string {
  const value = list.length ? list.join("、") : "（无）";
  const lines = text.split("\n");
  const at = lines.findIndex((l) => lineRe(key).test(l.replace(/\*\*/g, "").replace(/^\s*[-*]\s*/, "").trim()));
  if (at >= 0) {
    lines[at] = lines[at].replace(new RegExp(`^(\\s*(?:[-*]\\s*)?(?:\\*\\*)?${key}(?:\\*\\*)?\\s*(?:[（(][^）)]*[）)])?\\s*(?:\\*\\*)?[：:]).*$`), `$1${value}`);
    return lines.join("\n");
  }
  const after = lines.findIndex((l) => lineRe("领域").test(l.replace(/\*\*/g, "").replace(/^\s*[-*]\s*/, "").trim()));
  const row = `- **${key}**${label}：${value}`;
  if (after >= 0) lines.splice(after + 1, 0, row);
  else lines.splice(lines.length - (lines[lines.length - 1] === "" ? 1 : 0), 0, row);
  return lines.join("\n");
}

/** 方向页「调整领域」存回偏好：all 是全部领域（新加的接在最后），hidden 是收起的 */
export function writeDomains(text: string | null, all: string[], hidden: string[]): string {
  let out = setLine(text ?? "", "领域", "（属性 `领域: [..]` 的可选值，默认值，用户可以改）", all);
  out = setLine(out, "收起的领域", "（方向页不显示，项目不用）", hidden.filter((d) => all.includes(d)));
  return out;
}

/** 新领域名：去掉空白；不能带分隔符，最多 8 个字 */
export const domainNameError = (name: string, all: string[]): string | null =>
  !name ? "写一个名字" : /[、,，;；/\[\]`"：:]/.test(name) ? "名字里不能有标点" : [...name].length > 8 ? "最多 8 个字" : all.includes(name) ? "已经有这个领域" : null;

/** 领域 → 颜色名，按清单顺序轮着取；读到偏好时由 view.ts 更新，日历「色块」样式按它归格 */
export const domainColors = new Map<string, string>();
export function setDomainColors(domains: string[]) {
  domainColors.clear();
  domains.forEach((d, i) => domainColors.set(d, PALETTE[i % PALETTE.length]));
}

/** 每个领域一个 CSS 变量：--lh-c-<领域>: var(--ls-cat-<颜色>)；颜色名本身也各有一个，项目的 颜色 属性可以直接写 blue、green… */
export function domainVars(domains: string[]): Record<string, string> {
  const vars: Record<string, string> = {};
  const of = (c: string) => `var(--ls-cat-${CAT[c] ?? c})`;
  for (const c of PALETTE) vars[`--lh-c-${c}`] = of(c);
  domains.forEach((d, i) => (vars[`--lh-c-${d}`] = of(PALETTE[i % PALETTE.length])));
  return vars;
}
