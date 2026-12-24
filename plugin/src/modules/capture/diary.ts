// 去向是开心、困扰、日记（今天页心情的原因也是）的记一笔：插件直接追加进当天日记，不经收件箱、不叫 AI。
//   我的/日记/YYYY/YYYY-MM-DD.md，每条「前缀：原话 ^dHHMM」，条目之间空一行，按时间排。
import { P } from "../../paths";

const PREFIX: Record<string, string> = { 开心: "开心", 困扰: "困扰", 日记: "其他" };

/** 这个去向是不是直接进日记 */
export const isDiaryDest = (dest: string | null): dest is string => !!dest && dest in PREFIX;

export const diaryPath = (day: string) => `${P.diary}/${day.slice(0, 4)}/${day}.md`;

/** 一条日记：第一行加前缀，后面的行缩进两格；附件嵌入接在原话后面 */
function entry(dest: string, text: string, embeds: string[], id: string): string {
  const lines = text.trim().split(/\r?\n/);
  const body = [`${PREFIX[dest]}：${lines[0]}`, ...lines.slice(1).map((l) => `  ${l}`), ...embeds.map((e) => `  ${e}`)];
  body[body.length - 1] += ` ^${id}`;
  return body.join("\n");
}

/** 把一条追加进当天日记的全文（cur 为 null 是还没有这天的日记）。同一分钟同样的一条已经在里面（重试）就原样返回 */
export const addDiaryEntry = (cur: string | null, dest: string, text: string, hhmm: string, embeds: string[] = []): string =>
  appendDiary(cur, dest, text, hhmm, embeds).text;

/** 同 addDiaryEntry，另外给出这一条的块 id（dHHMM，同一分钟有了就 dHHMM-2…；重试时是已有那条的 id） */
export function appendDiary(cur: string | null, dest: string, text: string, hhmm: string, embeds: string[] = []): { text: string; id: string } {
  const old = (cur ?? "").replace(/\s+$/, "");
  const fm = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(old)?.[0] ?? "";
  // 条目之间是空行，下一条顶格写；插件写的续行缩进两格（空行也留缩进），所以带缩进的空行不算分界
  const blocks = old.slice(fm.length).split(/\n(?:[ \t]*\n)+(?=[^ \t\n])/).map((b) => b.replace(/^\n+|\s+$/g, "")).filter(Boolean);
  const ids = new Set(blocks.map((b) => / \^(d[\w-]+)$/.exec(b)?.[1]).filter(Boolean));
  const probe = entry(dest, text, embeds, "x").replace(/ \^x$/, "");
  // 只有同一分钟的同一条才算重试；不同时间记的同一句是两次，都留
  const same = blocks.find((b) => b.replace(/ \^d[\w-]+$/, "") === probe && new RegExp(` \\^d${hhmm}(?:-\\d+)?$`).test(b));
  if (same) return { text: cur ?? "", id: / \^(d[\w-]+)$/.exec(same)![1] };
  let id = `d${hhmm}`;
  for (let n = 2; ids.has(id); n++) id = `d${hhmm}-${n}`;
  const add = entry(dest, text, embeds, id);
  // 按 ^dHHMM 插到第一条比它晚的前面；没有时间的排在最后
  const time = (b: string) => / \^d(\d{4})(?:-\d+)?$/.exec(b)?.[1] ?? "9999";
  const at = blocks.findIndex((b) => time(b) > hhmm);
  blocks.splice(at < 0 ? blocks.length : at, 0, add);
  return { text: `${fm}${fm && !fm.endsWith("\n") ? "\n" : ""}${blocks.join("\n\n")}\n`, id };
}
