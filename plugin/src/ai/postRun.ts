// AI 动作跑完后的插件收尾：归档已答询问、往系统日志追加一行、愿景有了草稿就勾开始清单。
import { logicalToday } from "../day";
import { parseFrontmatter, unquote } from "../frontmatter";
import { isAskPath } from "../modules/ask/askfile";
import { archiveAsk } from "../modules/ask/rounds";
import { isVisionFile, visionStarted } from "../modules/direction/vision";
import { markStartItem, VISION_DEEPEN } from "../modules/onboarding/progress";
import { F, journalPath, P } from "../paths";
import type { Store } from "../store";
import type { RunResult } from "./runner";

const journalHeader = (month: string) => `---
类型: 日志
摘要: ${month} AI 动作日志，只追加；平时不读，要查时 grep 或只读当月
---
# ${month} 日志

只追加，不改写。格式：\`- YYYY-MM-DD 谁：做了什么 → 改了哪些文件\`。`;

const MAX_SUMMARY = 80;
const MAX_FALLBACK = 40;
const MAX_FILES = 8;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const cut = (s: string, max: number) => {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join("");
};

/** 跑完通知里的一句话：东西去了哪，长了截断 */
export const brief = (result: string) => {
  const s = oneLine(result);
  const short = cut(s, MAX_SUMMARY);
  return short === s ? s : `${short}…`;
};

export interface AiJournalInput {
  today?: string;
  action: string;
  param: string;
  result: Pick<RunResult, "ok" | "code" | "cancelled" | "result" | "changes">;
}

/** 构造追加到 整理/41 复盘/日志/YYYY-MM.md 的一行；不该写（取消/失败且无改动）时返回 null */
export function formatAiJournalLine({ today = logicalToday(), action, param, result }: AiJournalInput): string | null {
  const files = [...new Set([...result.changes.added, ...result.changes.changed, ...result.changes.removed])]
    .filter((file) => !file.startsWith(`${P.journalDir}/`));
  const hasChanges = files.length > 0;
  if (result.cancelled && !hasChanges) return null;
  if (!result.ok && !hasChanges) return null;

  const rawSummary = oneLine(result.result);
  const summary = rawSummary
    ? cut(rawSummary, MAX_SUMMARY)
    : cut(oneLine(param ? `${action} ${param}` : action), MAX_FALLBACK);
  const filesPart = !files.length
    ? ""
    : files.length <= MAX_FILES
      ? ` → ${files.join("、")}`
      : ` → ${files.slice(0, MAX_FILES).join("、")} 等 ${files.length} 个`;
  const incomplete = !result.ok && hasChanges ? "（没做完）" : "";
  return `- ${today} 主页 AI：${action}：${summary}${filesPart}${incomplete}`;
}

export async function appendAiJournal(store: Store, input: AiJournalInput): Promise<boolean> {
  const today = input.today ?? logicalToday();
  const line = formatAiJournalLine({ ...input, today });
  if (!line) return false;
  const path = journalPath(today);
  return store.update(path, (cur) => {
    if (cur === null) return `${journalHeader(today.slice(0, 7))}\n\n${line}\n`;
    const base = !cur ? "" : cur.endsWith("\n") ? cur : `${cur}\n`;
    return `${base}${line}\n`;
  });
}

/** 参数是询问文件且成功跑完（没有跳过的步骤）、文件仍在 询问/ 里且状态不是待答时，移进同目录 归档/（撞名自动加 -2、-3） */
export async function archiveAnsweredAsk(
  store: Store,
  param: string,
  result: Pick<RunResult, "code" | "cancelled" | "denied">,
): Promise<string | null> {
  if (result.code !== 0 || result.cancelled || result.denied) return null;
  const target = param.trim();
  if (!isAskPath(target)) return null;
  const text = await store.read(target);
  if (text === null) return null;
  const status = unquote(parseFrontmatter(text).fm["状态"] ?? "");
  if (status === "待答") return null;
  return archiveAsk(store, target);
}

/** 这次改到的愿景文件里有一份聊过了（草稿或已确认）：开始清单「愿景」勾上（跳过过的也改；已勾的不写盘）。没有「## 开始」一节不动 */
export async function markVisionStart(store: Store, result: Pick<RunResult, "changes">): Promise<boolean> {
  for (const path of new Set([...result.changes.added, ...result.changes.changed].filter(isVisionFile))) {
    const text = await store.read(path);
    if (text === null || !visionStarted(unquote(parseFrontmatter(text).fm["状态"] ?? "") || null)) continue;
    return store.update(F.status, (cur) => (cur === null ? null : markStartItem(cur, VISION_DEEPEN)));
  }
  return false;
}
