import { Platform, type App, type TFile } from "obsidian";
import type { Store } from "../../store";
import type { Job } from "../../ai/queue";
import { listPending } from "../../ai/requests";
import { logicalToday } from "../../day";
import { isQuickStartRound, projectStarted } from "../projects/planAsk";
import { allSkipped, conflictBase, isAskPath, parseAsk, progress } from "./askfile";
import { settleRound } from "./confirm";
import { discardAsk, type Discarded } from "./discard";

export type PendingItem = { file: TFile; title: string; done: number; total: number; skippedAll?: boolean };
export type AnsweredItem = { file: TFile; title: string; survey: string | null };

/** 列表里要用的 AI 队列（AiHub 满足这个形状） */
export interface QueueHub {
  forgetAsk(path: string): Promise<boolean>;
  queue: { jobs: Job[]; dismiss(id: number): void };
  on(fn: () => void): () => void;
}

/** 待答和答完等批改各有几轮（一次读完，避免待答为 0 时扫两遍） */
export async function askCounts(app: App): Promise<{ pending: number; answered: number }> {
  const { pending, answered } = await askRounds(app);
  return { pending: pending.length, answered: answered.length };
}

/** 所有模块 询问/ 里的文件。冲突副本（同一文件夹里有正本的「名字 2.md」）在打开时并入，不列；流程台卡片的问题（选题卡的评估、流程里项目的规划）在流程台上答，不进这里：询问/ 的上一层里有带 流程: 的笔记 */
function askFiles(app: App): TFile[] {
  const md = app.vault.getMarkdownFiles();
  // 先按路径筛出询问文件，只查它们上一层目录里有没有带「流程:」的笔记，不对全库每个 md 调 getFileCache
  const rawAsks = md.filter((f) => isAskPath(f.path));
  if (!rawAsks.length) return [];
  const candidateDirs = new Set(rawAsks.map((f) => f.parent?.parent?.path ?? ""));
  const flowDirs = new Set<string>();
  for (const f of md) {
    const dir = f.parent?.path ?? "";
    if (!candidateDirs.has(dir) || flowDirs.has(dir)) continue;
    if (app.metadataCache.getFileCache(f)?.frontmatter?.["流程"]) flowDirs.add(dir);
  }
  const asks = rawAsks.filter((f) => !flowDirs.has(f.parent?.parent?.path ?? ""));
  const names = new Map<string, string[]>();
  for (const f of asks) names.set(f.parent?.path ?? "", [...(names.get(f.parent?.path ?? "") ?? []), f.name]);
  return asks.filter((f) => !conflictBase(f.name, names.get(f.parent?.path ?? "") ?? [])).sort((a, b) => a.path.localeCompare(b.path));
}

/** 一次读完：状态「待答」的（带进度）和「已答」等批改的（带问卷名） */
export async function askRounds(app: App): Promise<{ pending: PendingItem[]; answered: AnsweredItem[] }> {
  const files = askFiles(app);
  const texts = await Promise.all(files.map((file) => app.vault.cachedRead(file)));
  const pending: PendingItem[] = [];
  const answered: AnsweredItem[] = [];
  // 已经有项目开工，第一个项目没答完的那一轮用不上了，不再列（有这一轮才查项目）
  let started: boolean | undefined;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const doc = parseAsk(texts[i]);
    if (doc.kind !== "询问") continue;
    if (doc.status === "待答" && isQuickStartRound(file.path) && (started ??= projectStarted(app))) continue;
    const title = doc.title || file.basename;
    // 整轮都跳过了的（旧库、别的设备同步来的）也列：第二行「都跳过了」，在这里重新答或删掉
    if (doc.status === "待答") pending.push({ file, title, skippedAll: allSkipped(doc), ...progress(doc) });
    else if (doc.status === "已答") answered.push({ file, title, survey: doc.survey });
  }
  return { pending, answered };
}

/** 这一轮的批改已经交给 AI（排着、在跑、没做完）：答完页和待答列表不再出按钮，没做完的在右上角 AI 状态里重试 */
export const queuedGrade = (hub: QueueHub | undefined, path: string) =>
  !!hub?.queue.jobs.some((j) => j.action === "批改并出下一轮" && j.param === path);

/** 删一轮询问：AI 正在处理它就不删；排着的任务、手机请求先清掉 */
export async function deleteRound(store: Store, path: string, hub?: QueueHub, app?: App): Promise<Discarded> {
  if (hub && !(await hub.forgetAsk(path))) throw new Error("AI 正在处理这一轮，等它做完再删");
  return (await discardAsk(store, path, { app }))!;
}

/** 一轮答完时：确认题插件先执行（整轮都执行完就不叫 AI），其余自动排「批改并出下一轮」（标准问卷除外：它点按钮计分）；ask.onload 里接上 */
const queueByStore = new WeakMap<Store, QueueHub & { request(a: string, p: string): Promise<void> }>();
const recheckByStore = new WeakMap<Store, () => void>();
const redrawByStore = new WeakMap<Store, () => void>();
const countByStore = new WeakMap<Store, () => void>();

export function registerAskRuntime(
  store: Store,
  hub: QueueHub & { request(a: string, p: string): Promise<void> },
  recheck: () => void,
  redraw: () => void,
  recount: () => void,
) {
  queueByStore.set(store, hub);
  recheckByStore.set(store, recheck);
  redrawByStore.set(store, redraw);
  countByStore.set(store, recount);
}

export function queueOf(store: Store) {
  return queueByStore.get(store);
}

export function recheckAutoReview(store: Store) {
  recheckByStore.get(store)?.();
}

/** 一轮办完了：重画主页，再重查自动回顾。确认题、计分改的文件是插件自己写的，文件事件不会触发重画（store.isOwnWrite） */
export function roundSettled(store: Store) {
  redrawByStore.get(store)?.();
  recheckAutoReview(store);
}

/** 答题面板关掉：重数侧栏「待答」。插件写的新一轮（聊聊、规划）答到一半关掉，文件事件算自己写的，不重数就找不回来 */
export const askClosed = (store: Store) => countByStore.get(store)?.();

/** 电脑打开时：答完却没交出去的轮次（上次没批改完、重开后队列清空的）重新交给 AI。
 *  手机排给电脑的等用户点顶部「运行」，不在这里跑；问卷点按钮计分，不交。返回交出去几轮 */
export async function resubmitAnswered(app: App, store: Store): Promise<number> {
  const hub = queueByStore.get(store);
  if (!hub || !Platform.isDesktopApp) return 0;
  const { answered } = await askRounds(app);
  const phone = new Set((await listPending(store)).filter((r) => r.action === "批改并出下一轮").map((r) => r.param));
  let n = 0;
  for (const it of answered) {
    if (it.survey || phone.has(it.file.path) || queuedGrade(hub, it.file.path)) continue;
    try {
      if ((await settleRound(store, it.file.path, logicalToday(), hub.request.bind(hub))) === "交给 AI") n++;
    } catch (e) {
      console.error("[咕咕] 重新交出答完的一轮", e);
    }
  }
  return n;
}
