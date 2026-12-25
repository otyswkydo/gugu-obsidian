// 复盘页（复盘四块）：周报文件。纯函数。
//   周报：整理/41 复盘/周报/YYYY-Www.md（每周回顾写，格式见 整理/41 复盘/索引.md）
//     ## 计划和实际     - [[整理/23 项目/个人网站/项目]]：打算 写完首页三段 → 实际 写完两段（周三被搬家占了）
//     ## 学到一条       - …
//     ## 调整           - 开始 / 停止 / 继续 / 放下 / 交给别人：…（每种最多一条，可以没有；行尾 （减负） 是减负标记）
//     ## 下周最重要的 3 件  - …（最多 3 条；旧写法 - [ ] … 也读）
//     ## 周末进度       - [[整理/23 项目/个人网站/项目]]：40（0–100）
//   项目的进度条 = 这份的周末进度对上一份的（没有上一份就只画这份的数）。
import { unquote } from "../../frontmatter";
import { P } from "../../paths";

export const REPORT_DIR = `${P.review}/周报`;

export const reportPath = (week: string) => `${REPORT_DIR}/${week}.md`;

interface PlanRow {
  link: string;
  plan: string;
  actual: string;
  /** 打算和实际差得多时的原因（行尾全角括号） */
  why: string | null;
}

export type AdjustKind = "start" | "stop" | "keep" | "drop" | "hand";
export const ADJUST_LABELS: Record<AdjustKind, string> = { start: "开始", stop: "停止", keep: "继续", drop: "放下", hand: "交给别人" };
const ADJUST_BY_LABEL = Object.fromEntries(Object.entries(ADJUST_LABELS).map(([k, v]) => [v, k as AdjustKind]));

export interface Report {
  week: string;
  summary: string | null;
  plans: PlanRow[];
  learned: string | null;
  adjust: Record<AdjustKind, string | null>;
  /** 行尾带 （减负） 的那几类 */
  relief: AdjustKind[];
  /** 下周最重要的几件（最多 3 条） */
  /** source：行末 ` · [[来源]]` 里的来源（项目或待办文件，去掉 .md）；老格式没写就没有 */
  /** why：来源的显示文字 `[[来源|理由]]`，为什么挑它；没写或只是来源名就没有 */
  top3: { text: string; done: boolean; source?: string; why?: string }[];
  /** 周末进度：项目（链接里的路径，去掉 .md）→ 0–100 */
  progress: { link: string; value: number }[];
}

const LINK = /^\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]\s*[:：]\s*/;
const HEADINGS = ["计划和实际", "学到一条", "调整", "下周最重要的 3 件", "周末进度"];
const sectionKey = (name: string) => name.replace(/\s+/g, "");

/** issues 收集被跳过的行和格式问题；读页时仍按旧规则取可用的内容。 */
export function parseReport(text: string | null, week: string, issues?: string[]): Report | null {
  if (text === null) return null;
  const r: Report = { week, summary: null, plans: [], learned: null, adjust: { start: null, stop: null, keep: null, drop: null, hand: null }, relief: [], top3: [], progress: [] };
  const lines = text.split(/\r?\n/);
  let i = 0;
  if (lines[0]?.trim() === "---") {
    for (i = 1; i < lines.length && lines[i].trim() !== "---"; i++) {
      const m = /^([^:：]+)[:：]\s*(.*)$/.exec(lines[i]);
      if (!m) continue;
      const v = unquote(m[2].trim());
      if (m[1].trim() === "周" && v) r.week = v;
      if (m[1].trim() === "摘要") r.summary = v || null;
    }
    i++;
  }
  let sec = "";
  let top3Lines = 0;
  const missing = new Set(HEADINGS);
  for (; i < lines.length; i++) {
    const l = lines[i];
    const skip = (reason = "请按本节格式填写") => issues?.push(`第 ${i + 1} 行「${[...l.trim()].slice(0, 20).join("")}」：${reason}`);
    const h = /^##\s+(.+?)\s*$/.exec(l);
    if (h) {
      sec = sectionKey(h[1]);
      for (const title of missing) if (sectionKey(title) === sec) missing.delete(title);
      continue;
    }
    const raw = /^\s*[-*]\s+(.*\S)\s*$/.exec(l)?.[1];
    if (!raw) {
      if (l.trim() && HEADINGS.some((title) => sectionKey(title) === sec)) skip("请用列表行填写");
      continue;
    }
    if (sec === "计划和实际") {
      const lk = LINK.exec(raw);
      if (!lk) { skip(); continue; }
      const rest = raw.slice(lk[0].length);
      const m = /^打算\s*(.*?)\s*(?:→|->)\s*实际\s*(.*)$/.exec(rest);
      if (!m) { skip(); continue; }
      const w = /^(.*?)\s*（([^（）]*)）\s*$/.exec(m[2]);
      r.plans.push({ link: lk[1].replace(/\.md$/, "").trim(), plan: m[1].trim(), actual: (w ? w[1] : m[2]).trim(), why: w ? w[2].trim() || null : null });
    } else if (sec === "学到一条") {
      if (r.learned !== null) skip("「学到一条」只留一条");
      r.learned ??= raw;
    } else if (sec === "调整") {
      const m = /^(开始|停止|继续|放下|交给别人)\s*[:：]\s*(.*)$/.exec(raw);
      const relief = m ? /\s*[（(]减负[）)]\s*$/.exec(m[2]) : null;
      const body = m ? (relief ? m[2].slice(0, relief.index) : m[2]).trim() : "";
      if (!m || !body || /^[…\.]+$/.test(body)) { skip(); continue; }
      const k = ADJUST_BY_LABEL[m[1]];
      if (r.adjust[k] !== null) { skip(`「${m[1]}」最多写 1 条`); continue; }
      r.adjust[k] = body;
      if (relief) r.relief.push(k);
    } else if (sec === "下周最重要的3件") {
      const t = /^\[([ xX])\]\s*(.*)$/.exec(raw);
      const whole = (t ? t[2] : raw).trim();
      const src = TOP3_SOURCE.exec(whole);
      const text = (src ? src[1] : whole).trim();
      // 只看前三行（没填的「…」也占一行）
      if (++top3Lines > 3) skip("下周最重要的事最多写 3 条");
      else if (!text || /^[…\.]+$/.test(text)) skip("请写具体行动或删掉占位行");
      else r.top3.push({ text, done: !!t && t[1] !== " ", ...(src ? sourceAndWhy(src[2], src[3]) : {}) });
    } else if (sec === "周末进度") {
      const lk = LINK.exec(raw);
      const v = lk && /^(\d+(?:\.\d+)?)\s*%?/.exec(raw.slice(lk[0].length));
      if (!lk || !/^\d+\s*%?\s*$/.test(raw.slice(lk[0].length)) || !v || +v[1] > 100) {
        skip("请写项目链接和 0–100 的整数进度");
        continue; // 写错的数不画，免得画出没记过的进度
      }
      r.progress.push({ link: lk[1].replace(/\.md$/, "").trim(), value: +v[1] });
    }
  }
  for (const title of missing) issues?.push(`请补上「## ${title}」`);
  return r;
}

/** 链接 → 项目名（整理/23 项目/个人网站/项目 → 个人网站） */
/** `<行动> · [[<来源>|<理由>]]`（理由可省） */
const TOP3_SOURCE = /^(.*?)\s*[·・]\s*\[\[([^\]|]+)(?:\|([^\]]*))?\]\]\s*$/;
export const linkName = (link: string) => {
  const parts = link.split("/");
  return parts[parts.length - 1] === "项目" && parts.length > 1 ? parts[parts.length - 2] : parts[parts.length - 1];
};

/** 来源和理由；旧周报的别名只是来源名（如 `|待办`），不当理由 */
function sourceAndWhy(link: string, alias = ""): { source: string; why?: string } {
  const source = link.replace(/\.md$/, "").trim();
  const why = alias.trim();
  const path = source.replace(/#.*$/, "");
  const names = [source, path, linkName(path), path.split("/").pop()];
  return why && !names.includes(why.replace(/\.md$/, "")) ? { source, why } : { source };
}

/** 一个项目这周的进度：这份周报的周末进度和上一份的 */
export function progressOf(link: string, cur: Report, prev: Report | null): { now: number; before: number | null } | null {
  const same = (x: { link: string }) => x.link === link || linkName(x.link) === linkName(link);
  const p = cur.progress.find(same);
  if (!p) return null;
  const b = prev?.progress.find(same);
  return { now: p.value, before: b ? b.value : null };
}
