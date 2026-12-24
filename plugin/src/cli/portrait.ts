// portrait 子命令：按需输出「AI 怎么跟我打交道」（已确认）和其余节的高/中把握语言结论。
import { isNumericConclusion, parsePortrait, type PortraitSection } from "../modules/direction/portrait";
import { F } from "../paths";

const AI_SECTION = "AI 怎么跟我打交道";
const MAX_RELATED = 12;

const isAiSection = (s: PortraitSection) => s.title === AI_SECTION || s.group === AI_SECTION;

export function portraitOutput(read: (rel: string) => string | null, topic?: string): string {
  const p = parsePortrait(read(F.portrait));
  if (!p) return "无";

  const aiItems: string[] = [];
  const related: { sure: string; date: string; raw: string }[] = [];
  const q = topic?.trim().toLowerCase() ?? "";

  for (const sec of p.sections) {
    if (isAiSection(sec)) {
      for (const it of sec.items) {
        if (it.reviewed && !isNumericConclusion(it.text)) aiItems.push(it.raw.trim());
      }
      continue;
    }
    for (const it of sec.items) {
      if (isNumericConclusion(it.text)) continue;
      if (it.sure !== "高" && it.sure !== "中") continue;
      const raw = it.raw.trim();
      if (q && !raw.toLowerCase().includes(q)) continue;
      related.push({ sure: it.sure, date: it.date ?? "", raw });
    }
  }

  related.sort((a, b) => {
    const rankA = a.sure === "高" ? 0 : 1;
    const rankB = b.sure === "高" ? 0 : 1;
    if (rankA !== rankB) return rankA - rankB;
    return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
  });
  const relatedItems = related.slice(0, MAX_RELATED).map((x) => x.raw);

  if (!aiItems.length && !relatedItems.length) return "无";
  return [
    `## ${AI_SECTION}`,
    ...(aiItems.length ? aiItems : ["无"]),
    "",
    "## 相关结论",
    ...(relatedItems.length ? relatedItems : ["无"]),
  ].join("\n");
}
