// 想法卡和开放问题共用的回答文件与来源引用（#139）。
import { isIndex } from "./files";
import { P } from "./paths";
import { ensureLocal, mustBeLocal, type Store } from "./store";

type Source = "想法卡" | "开放问题";
const answerName = (name: string) => `问答 · ${name}`;
export const answerPath = (kind: Source, name: string) =>
  `${kind === "想法卡" ? P.qaCards : P.qaOpenq}/${answerName(name)}.md`;

function blockId(text: string, date: string) {
  const prefix = "q" + date.replace(/-/g, "") + "-";
  const existing = text.split("^" + prefix).length - 1;
  return prefix + (existing + 1);
}

function answerLink(name: string, id: string) {
  return `[[${answerName(name)}#^${id}]]`;
}

function firstSentences(text: string) {
  const one = text.replace(/\s*\r?\n\s*/g, "").trim();
  return (one.match(/[^。！？!?]+[。！？!?]?/g) ?? [one]).slice(0, 2).join("");
}

export function appendAnswer(cur: string | null, name: string, question: string, answer: string, date: string) {
  const said = answer.replace(/\r/g, "").trim();
  if (!said) throw new Error("回答是空的");
  const id = blockId(cur ?? "", date);
  const head = cur === null ? `---\n类型: 问答\n关于: ${JSON.stringify(`[[${name}]]`)}\n---\n` : cur + (cur.endsWith("\n") ? "\n" : "\n\n");
  return {
    text: `${head}## ${date} ^${id}\n> ${question.trim()}\n\n${said}\n`,
    reference: `**${answerLink(name, id)}** ${date.slice(5)}\n> ${firstSentences(said)}`,
  };
}

function replaceQuestion(text: string, kind: Source, question: string, reference: string) {
  const lines = text.replace(/\r/g, "").split("\n");
  const head = (name: string) => lines.findIndex(line => line.trimEnd() === "## " + name);
  const nextHead = (i: number) => {
    const next = lines.findIndex((l, n) => n > i && /^##\s/.test(l));
    return next < 0 ? lines.length : next;
  };
  const think = head("继续思考");
  const stop = nextHead(think);
  const qMark = /^\*\*Q[：:]\*\*\s*/;
  const at = lines.findIndex((l, i) => i > think && i < stop && qMark.test(l.trim()) &&
    l.trim().replace(qMark, "").replace(/\s*<!--\s*加于\s*\d{4}-\d{2}-\d{2}\s*-->$/, "").trim() === question.trim());
  if (think < 0 || at < 0) throw new Error("文件里找不到这个问题（可能刚被 AI 改过），刷新一下再试");
  let end = at + 1;
  while (end < stop && !qMark.test(lines[end].trim())) end++;
  if (lines.slice(at + 1, end).join("\n").replace(/^\s*\*\*A[：:]\*\*/, "").trim())
    throw new Error("这道题在文件里已经有回答了，刷新一下再看");
  lines.splice(at, end - at);
  const target = kind === "想法卡" ? "我的原话" : "线索";
  if (head(target) < 0) {
    if (kind === "开放问题") {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines.push("", "## " + target, "");
    } else {
      const anchor = head("我的想法");
      lines.splice(anchor < 0 ? head("继续思考") : nextHead(anchor), 0, "## " + target, "");
    }
  }
  const h = head(target);
  let insert = nextHead(h);
  while (insert > h + 1 && !lines[insert - 1].trim()) insert--;
  lines.splice(insert, 0, ...(insert > h + 1 ? [""] : []), reference);
  return lines.join("\n").trimEnd() + "\n";
}

export async function answerQuestion(store: Store, kind: Source, path: string, question: string, answer: string, date: string) {
  const name = path.split("/").pop()!.replace(/\.md$/, "");
  const note = answerPath(kind, name);
  await mustBeLocal(store, path, "iCloud 文件还没下载下来");
  await mustBeLocal(store, note, "iCloud 文件还没下载下来");
  replaceQuestion((await store.read(path)) ?? "", kind, question, "");
  let reference = "";
  const saved = await store.update(note, cur => {
    const entry = appendAnswer(cur, name, question, answer, date);
    reference = entry.reference;
    return entry.text;
  });
  if (!saved) throw new Error(`回答没有存进 ${note}，刷新一下再试`);
  try {
    const changed = await store.update(path, cur => {
      if (cur === null) throw new Error(`${path} 不在了，刷新一下再试`);
      return replaceQuestion(cur, kind, question, reference);
    });
    if (!changed) throw new Error(`${path} 没有更新，刷新一下再试`);
  } catch (e) {
    throw new Error(`${(e as Error).message}（回答已存在 ${note}）`);
  }
  return note;
}

export async function readAnswers(store: Store, kind: Source, name: string) {
  const path = answerPath(kind, name);
  const st = await store.state(path);
  if (st === "missing") return [];
  if (st === "remote" && !(await ensureLocal(store, path))) return [];
  const text = ((await store.read(path)) ?? "").replace(/\r/g, "");
  const headings = [...text.matchAll(/^## (\d{4}-\d{2}-\d{2}) \^q\d{8}-\d+\n> ([^\n]+)\n\n/gm)];
  return headings.map((heading, i) => ({
    path,
    date: heading[1],
    question: heading[2],
    answer: text.slice(heading.index + heading[0].length, headings[i + 1]?.index).trim(),
  })).reverse().sort((a, b) => b.date.localeCompare(a.date));
}

/** 回看旧想法卡（没有预设问题时主页的回看框、每周回顾的「现在怎么看？」）问的那一句 */
const LOOKBACK_Q = "现在怎么看？";

/** 把一条引用加在「## 回看」下面（没有就在最后加这一节）。旧卡里已有的 `- 日期：原话` 原样留着 */
export function appendLookback(text: string, reference: string): string {
  const lines = text.replace(/\r/g, "").split("\n");
  const h = lines.findIndex((l) => /^##\s+回看\s*$/.test(l));
  if (h < 0) return text.replace(/\s*$/, "") + `\n\n## 回看\n${reference}\n`;
  let end = h + 1;
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++;
  while (end > h + 1 && !lines[end - 1].trim()) end--;
  lines.splice(end, 0, ...(end > h + 1 ? [""] : []), reference);
  return lines.join("\n");
}

/** 回看的原话和回答追问一样存进 我的/问答/想法卡/，卡的「## 回看」只放链接和引文（原话受 我的/ 守护） */
export async function answerLookback(store: Store, path: string, answer: string, date: string) {
  const name = path.split("/").pop()!.replace(/\.md$/, "");
  const note = answerPath("想法卡", name);
  await mustBeLocal(store, path, "iCloud 文件还没下载下来");
  await mustBeLocal(store, note, "iCloud 文件还没下载下来");
  let reference = "";
  const saved = await store.update(note, (cur) => {
    const entry = appendAnswer(cur, name, LOOKBACK_Q, answer, date);
    reference = entry.reference;
    return entry.text;
  });
  if (!saved) throw new Error(`回答没有存进 ${note}，刷新一下再试`);
  const changed = await store.update(path, (cur) => (cur === null ? null : appendLookback(cur, reference)));
  if (!changed) throw new Error(`${path} 没有更新，刷新一下再试（回答已存在 ${note}）`);
  return note;
}

/** 想法卡的新回答：比上次「整理笔记」成功跑完时间（ideaAnswersDoneAt）更新的回答文件算还没整理 */
export const pendingAnswers = (files: { path: string; mtime: number }[], doneAt: number) =>
  files.filter((f) => f.path.startsWith(P.qaCards + "/") && f.path.endsWith(".md") && !isIndex(f.path) && f.mtime > doneAt).length;

/** 是否有正在排队或运行中的「整理笔记」任务（含本机队列与手机排到 整理/待 AI/ 的待处理请求）；失败的不算 */
export const hasActiveOrganizeJob = (
  jobs: readonly { action: string; status: string }[],
  pendingRequests: readonly { action: string }[] = [],
) =>
  jobs.some((j) => j.action === "整理笔记" && (j.status === "排队" || j.status === "运行中"))
  || pendingRequests.some((r) => r.action === "整理笔记");
