import type { SummaryRow } from "../../ui/summaryCard";
import { isNumericConclusion, type PortraitSection } from "./portrait";

/** 差这么多以内算一样高（分数存两位小数，减平均时有舍入） */
const SAME = 0.1;
/** 离自己的平均不到这么多，不说「最看重 / 最不看重」 */
const NEAR = 0.25;
/** 最高和最低差不到这么多（问卷一格是 0.5），整份算差不多 */
const FLAT = 0.5;
const PICK = 3;
const TOTAL = 10;

interface ValueScore { name: string; value: number }
interface ValuePick { names: string[]; /** 选中的几项分数一样，不分先后 */ tied: boolean }

/** 从高到低排好的分数里取前 3 个；第 3、4 名分数一样时往回收到能分出高低的地方，前几名全一样就全列出来（不硬挑） */
function pick(sorted: ValueScore[]): ValuePick {
  const same = (i: number, j: number) => Math.abs(sorted[i].value - sorted[j].value) < SAME;
  let end = Math.min(PICK, sorted.length);
  while (end > 0 && end < sorted.length && same(end - 1, end)) end--;
  if (!end) while (end < sorted.length && same(0, end)) end++;
  return { names: sorted.slice(0, end).map((s) => s.name), tied: end > 1 && same(0, end - 1) };
}

/** 价值观问卷里最看重的、最不看重的（分数是减去自己平均分后的差值） */
export function valueTopBottom(scores: ValueScore[]): { top: ValuePick; bottom: ValuePick } {
  const none: ValuePick = { names: [], tied: false };
  const sorted = [...scores].sort((a, b) => b.value - a.value);
  if (sorted.length < 2 || sorted[0].value - sorted[sorted.length - 1].value < FLAT) return { top: none, bottom: none };
  return {
    top: pick(sorted.filter((s) => s.value >= NEAR)),
    bottom: pick(scores.filter((s) => s.value <= -NEAR).sort((a, b) => a.value - b.value)),
  };
}

/** 价值观分数写成的几句话；没有分数返回空数组 */
export function valueSentences(scores: ValueScore[]): string[] {
  if (!scores.length) return [];
  const { top, bottom } = valueTopBottom(scores);
  const say = (lead: string, p: ValuePick) => (p.names.length ? `${lead}${p.names.join("、")}${p.tied ? "（分数一样）" : ""}` : "");
  const both = [say("你最看重", top), say("最不看重", bottom)].filter(Boolean);
  const out: string[] = [];
  if (scores.length === 1) out.push(`只有「${scores[0].name}」有分数，还比不出高低。`);
  else if (!both.length) out.push("这几项的分数很接近，没有特别看重或不看重的。");
  else if (both.length === 1) out.push(`${top.names.length ? both[0] : `你${both[0]}`}，其余几项差不多。`);
  else out.push(`${both.join("，")}。`);
  if (scores.length > 1 && scores.length < TOTAL) out.push(`只算了有分数的 ${scores.length} 项，一共 ${TOTAL} 项。`);
  return out;
}

/** 画像卡每一节一行：名字 + 右边一句。价值观有分数就写最看重什么，别的写几条；只有数字结论时写「已测」 */
export function portraitSummaryRows(sections: PortraitSection[], scores: ValueScore[]): SummaryRow[] {
  const { top } = valueTopBottom(scores);
  return sections.map((section) => {
    const count = section.items.filter((item) => !isNumericConclusion(item.text)).length; // 问卷分数不算一条结论
    const text = section.title === "价值观" && top.names.length ? `最看重${top.names.join("、")}` : count ? `${count} 条` : "已测";
    return { name: section.title, text };
  });
}
