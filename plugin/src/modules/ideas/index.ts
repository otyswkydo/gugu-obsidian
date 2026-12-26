import { saveWith } from "../../ui/busy";
import { openFile } from "../../ui/open";
import { answerLookback, answerQuestion, hasActiveOrganizeJob, pendingAnswers, readAnswers } from "../../qa";
import { listPending } from "../../ai/requests";
import { readDeviceState } from "../../deviceState";
import { aiButton } from "../../ui/aiButton";
import { emptyBlock, noteBlock, pager, sourceLabel, swapIn, swapTo, talkBlock, threadCard, writeButton } from "../../ui/threadCard";
// 想法模块（我的/想法）：今天这张想法卡、待回答的追问、随机三篇卡片。
// 想法页不显示任何数字、完成率、连续天数（ADR-0001）。
import type { App, TFile } from "obsidian";
import { shortDate } from "../../day";
import { P } from "../../paths";
import type { CardContext, HomeModule } from "../../cards";
import { mustBeLocal, unmaskIcloud } from "../../store";
import { isIndex } from "../../files";
import { cardStateOf, oneSentence, parseIdeaWithMeta, type IdeaNote, pickCard, pickNotes, resumeCard, skipQuestion } from "./ideafile";

const watches = (path: string) => [P.ideas, P.cards, P.qaCards, P.aiRequests].some(dir => path.startsWith(dir + "/"));
let shift = 0; // 想法卡往后翻了几张（往回翻减一）
let qaShift = 0; // 追问往后翻了几张
const qIndex = new Map<string, number>(); // 想法卡当前看第几道未答题
let readShift = 0; // 读书和感想「换一批」点了几次
/** 今天这张：挑定以后同一天不再换（答完问题它就不再「有没答的问题」，重新挑会突然换成别的卡） */
let shown: { key: string; path: string } | null = null;
const cardFiles = (app: App) => app.vault.getMarkdownFiles().filter(f => f.parent?.path === P.cards && !isIndex(f.path));

interface CachedIdea {
  mtime: number;
  size: number;
  n: IdeaNote;
  resumed: string;
}
export interface LoadedIdeaNote {
  f: TFile;
  n: IdeaNote;
  resumed: string;
}
const ideaCaches = new WeakMap<object, Map<string, CachedIdea>>();
const ideaInflight = new WeakMap<object, Promise<LoadedIdeaNote[]>>();

/** 按 (路径, mtime) 缓存想法卡解析结果；同一时刻两张卡同时画时合并为一次读取 */
export function loadIdeaNotes(app: App): Promise<LoadedIdeaNote[]> {
  const key = app.vault;
  const running = ideaInflight.get(key);
  if (running) return running;
  let cache = ideaCaches.get(key);
  if (!cache) ideaCaches.set(key, (cache = new Map()));
  const files = cardFiles(app);
  const alive = new Set(files.map((f) => f.path));
  for (const p of cache.keys()) if (!alive.has(p)) cache.delete(p);
  const run = Promise.all(files.map(async (f) => {
    const mtime = f.stat.mtime;
    const size = f.stat.size;
    const hit = cache!.get(f.path);
    if (hit && hit.mtime === mtime && hit.size === size) return { f, n: hit.n, resumed: hit.resumed };
    const { note, resumed } = parseIdeaWithMeta(await app.vault.cachedRead(f));
    cache!.set(f.path, { mtime, size, n: note, resumed });
    return { f, n: note, resumed };
  })).finally(() => {
    if (ideaInflight.get(key) === run) ideaInflight.delete(key);
  });
  ideaInflight.set(key, run);
  return run;
}

/** 追问卡收的卡：想法卡、有没答的题、以前答过。想法卡跳过它们，两张卡不显示同一张 */
async function followupOf(ctx: CardContext, f: TFile, n: IdeaNote, qaFiles: ReadonlySet<string>) {
  const p = n.kind === "想法卡" ? n.questions.find(q => !q.a) : undefined;
  if (!p || !qaFiles.has(`问答 · ${f.basename}.md`)) return null;
  const before = await readAnswers(ctx.store, "想法卡", f.basename);
  return before.length ? { p, before } : null;
}

/** 想法卡有还没整理的新回答、且没有正在排队/运行的「整理笔记」任务时，标题行露「AI 整理回答」（收件箱空着时这是唯一入口） */
async function answersButton(ctx: CardContext) {
  const st = await readDeviceState(ctx.app, { readOnly: Boolean(ctx.plugin.store.readOnly || ctx.plugin.lock) });
  const doneAt = st.ideaAnswersDoneAt ?? 0;
  const n = pendingAnswers(ctx.app.vault.getFiles().map((f) => ({ path: f.path, mtime: f.stat.mtime })), doneAt);
  if (!n) return;
  const jobs = ctx.plugin.ai.queue?.jobs ?? [];
  const pending = await listPending(ctx.store).catch(() => []);
  if (hasActiveOrganizeJob(jobs, pending)) return;
  const run = () => ctx.ai("整理笔记", "处理想法卡的新回答（我的/问答/想法卡/）");
  ctx.headerSlot((bar) => {
    const b = aiButton(bar, "AI 整理回答", `把 ${n} 份新回答整理进想法卡`, run, { className: "ls-btn" });
    bar.prepend(b);
  });
}

/** 卡头的「‹ k/N ›」：按顺序翻，翻过头回到第一张，往回翻能回到刚才那张 */
function cardPager(ctx: CardContext, id: string, i: number, n: number, move: (step: number) => void) {
  if (n < 2) return;
  ctx.headerSlot((bar) => pager(bar, "张", i, n, (_to, step) => {
    move(step);
    swapTo(id, () => ctx.refresh(id), step, step < 0 ? "上一张" : "下一张");
  }, true));
}

async function ideaCard(el: HTMLElement, ctx: CardContext) {
  const [notes, qaList] = await Promise.all([loadIdeaNotes(ctx.app), ctx.store.list(P.qaCards)]);
  const qaFiles = new Set(qaList.map(unmaskIcloud));
  // 追问卡收的卡不进想法卡；今天已经停在这里的那张（比如刚答了第一题）不挪走
  const key = `${ctx.today}#${shift}`;
  const inQa = await Promise.all(notes.map((x) => followupOf(ctx, x.f, x.n, qaFiles)));
  const cards = notes.filter((x, i) => x.n.kind === "想法卡" && (!inQa[i] || (shown?.key === key && shown.path === x.f.path)));
  const at = pickCard(cards.map((x) => ({ path: x.f.path, open: x.n.questions.filter((q) => !q.a).length })), ctx.today, shift);
  // 今天这张：同一天、同一个位置不换（答完问题它就不再「有没答的问题」，重新挑会突然换成别的卡）
  const path = shown?.key === key && cards.some((x) => x.f.path === shown!.path) ? shown.path : at?.path ?? null;
  if (path) shown = { key, path };
  const pick = cards.find((x) => x.f.path === path);
  if (!pick || !at) return;
  const { f, n, resumed } = pick;
  const { open: unanswered, paused } = cardStateOf(n, resumed, ctx.today);
  cardPager(ctx, "idea-card", at.i, at.n, (step) => { shift += step; });
  const idx = Math.min(qIndex.get(f.path) ?? 0, Math.max(unanswered.length - 1, 0));
  const cur = unanswered[idx];
  const question = cur?.q || n.questions[n.questions.length - 1]?.q || (n.thought && oneSentence(n.thought)) || f.basename;
  const { top, body, foot } = threadCard(el, { cls: "lh-idea", title: f.basename, onTitle: () => openFile(ctx.app, f), question, key: `idea:${f.path}` });
  // 一张卡有几道没答的题：名字那一行右边「‹ 1/3 ›」翻题
  if (unanswered.length > 1) {
    pager(top, "个问题", idx, unanswered.length, (to) => {
      qIndex.set(f.path, to);
      swapTo("idea-card", () => ctx.refresh("idea-card"), to < idx ? -1 : 1, to < idx ? "上一个问题" : "下一个问题", to < idx ? "下一个问题" : "上一个问题");
    }, false, false);
  }
  if (n.thought) noteBlock(body, n.thought, "我的想法");
  for (const q of n.quotes) noteBlock(body, q.text, sourceLabel(q.source));
  for (const qa of await readAnswers(ctx.store, "想法卡", f.basename)) talkBlock(body, qa.question, qa.answer, qa.date && shortDate(qa.date, ctx.today));
  if (paused && cur) {
    const bar = body.createDiv({ cls: "lh-q-row lh-snap-at" });
    bar.createSpan({ cls: "lh-meta", text: "满 8 周未答，已暂停加题" });
    const edit = (label: string, fn: (cur: string) => string) => {
      const b = bar.createEl("button", { cls: "ls-btn-text", text: label });
      b.onclick = () =>
        saveWith(b, async () => {
          await mustBeLocal(ctx.store, f.path, "iCloud 文件还没下载下来");
          await ctx.store.update(f.path, (c) => (c === null ? null : fn(c)));
          ctx.refresh();
        });
    };
    edit("继续", (c) => resumeCard(c, ctx.today));
    edit("归档这题", (c) => skipQuestion(c, cur.q, ctx.today));
  }
  if (!body.childElementCount) emptyBlock(body, "还没有记录");
  await answersButton(ctx);
  // 有没答的题就答这一道；都答完了（或本来没有题）就是回看想法卡
  if (cur) writeButton(foot, ctx.app, {
    title: cur.q,
    hint: "记进我的问答",
    submit: async (text) => {
      await answerQuestion(ctx.store, "想法卡", f.path, cur.q, text, ctx.today);
      qIndex.set(f.path, idx < unanswered.length - 1 ? idx : 0);
      ctx.refresh("idea-card");
    },
  });
  else writeButton(foot, ctx.app, {
    title: "回看想法卡",
    placeholder: "现在怎么看",
    hint: "记进卡片「回看」",
    submit: async (words) => {
      await answerLookback(ctx.store, f.path, words, ctx.today);
      ctx.refresh("idea-card");
    },
  });
  swapIn(el, "idea-card");
}

/** 追问：之前答过、又有新题的想法卡；和想法卡同一个骨架 */
async function qaCard(el: HTMLElement, ctx: CardContext) {
  const [notes, qaList] = await Promise.all([loadIdeaNotes(ctx.app), ctx.store.list(P.qaCards)]);
  const qaFiles = new Set(qaList.map(unmaskIcloud));
  const sorted = [...notes].sort((a, b) => b.f.stat.mtime - a.f.stat.mtime);
  const hits = await Promise.all(sorted.map(async ({ f, n }) => {
    if (shown?.key.startsWith(`${ctx.today}#`) && shown.path === f.path) return null; // 正在想法卡里
    const hit = await followupOf(ctx, f, n, qaFiles);
    return hit ? { f, n, ...hit } : null;
  }));
  const pend = hits.filter((x): x is NonNullable<typeof x> => x !== null);
  if (!pend.length) return swapIn(el, "idea-qa");
  const i = ((qaShift % pend.length) + pend.length) % pend.length;
  cardPager(ctx, "idea-qa", i, pend.length, (step) => { qaShift += step; });
  const { f, n, p, before } = pend[i];
  const { body, foot } = threadCard(el, { cls: "lh-qa", title: f.basename, onTitle: () => openFile(ctx.app, f), question: p.q, key: `qa:${f.path}` });
  // 按聊的顺序：先是引出问题的原话，再是之前的问答
  for (const q of n.quotes) noteBlock(body, q.text, sourceLabel(q.source));
  for (const x of [...before].reverse()) talkBlock(body, x.question, x.answer, x.date && shortDate(x.date, ctx.today));
  writeButton(foot, ctx.app, {
    title: p.q,
    hint: "记进我的问答",
    submit: async (text) => {
      await answerQuestion(ctx.store, "想法卡", f.path, p.q, text, ctx.today);
      ctx.refresh("idea-qa");
    },
  });
  swapIn(el, "idea-qa");
}

/** 随机卡片：每天随机三篇，「换一批」再挑 */
async function readingCard(el: HTMLElement, ctx: CardContext) {
  const all = ctx.app.vault.getMarkdownFiles();
  const files = pickNotes(all, 3, `${ctx.today}#${readShift}`);
  if (!files.length) return;
  ctx.action("shuffle", "换一批", () => {
    readShift++;
    swapTo("idea-reading", () => ctx.refresh("idea-reading"), 1, "换一批");
  });
  for (const f of files) {
    const tile = el.createDiv({ cls: "lh-tile lh-link lh-reading" });
    tile.createDiv({ cls: "lh-tile-title lh-tr-t", text: f.basename });
    const s = oneSentence(await ctx.app.vault.cachedRead(f));
    if (s) tile.createDiv({ cls: "lh-meta lh-tr-s", text: s });
    tile.onclick = () => openFile(ctx.app, f);
  }
  swapIn(el, "idea-reading");
}

export const ideas: HomeModule = {
  id: "ideas",
  cards: [
    { id: "idea-card", column: "ideas", order: 10, watches, render: ideaCard },
    { id: "idea-qa", column: "qa", order: 10, watches, render: qaCard },
    { id: "idea-reading", column: "reading", order: 10, watches, render: readingCard },
  ],
};
