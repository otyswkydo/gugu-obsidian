// 规划询问的固定题由插件直接写，不叫 AI（2b Q19、Q31；ADR-0010）：
//   ＋ 新项目、想做的「规划」：<项目>/询问/YYYY-MM-DD 规划.md，起点、终点、日期、限制、可用时间、卡点、颗粒度 7 道事实题。
//   第一个项目（开始弹窗第 5 步）：整理/23 项目/询问/YYYY-MM-DD 第一个项目.md，一件事 + 同样 7 题（题干写「这件事」）。
//   旧库里这一步叫「快速开始」（文件名、原请求、项目的 来源:），照样认；命令行 rename-first-project 一次改成新名字。
//   可用时间、卡点、颗粒度所有项目共用，答案存在偏好.md，已有就不出（「投入」的每周投入、「## 卡点」一节、「投入」的颗粒度）。答完插件照常叫「批改并出下一轮」，AI 查资料后排路线（project 技能 references/规划.md）。
//   题目和 系统/技能/project/references/规划.md、规划询问.md 的范例一致，改一处要两处一起改。
import type { App } from "obsidian";
import type { Store } from "../../store";
import { parseFrontmatter } from "../../frontmatter";
import { F, P } from "../../paths";
import { ensureRound } from "../ask/rounds";
import { fixedAskText, type FixedQ as Q } from "../ask/fixedAsk";
import { findRelatedAssets, formatRelatedSection, type RelatedAsset } from "../../related";
import { isArchivedProjectFile, isProjectFile, parseProject } from "./projfile";

/** 所有项目共用、答案存进偏好.md 的题 */
type Shared = "可用时间" | "卡点" | "颗粒度";

/** 规划询问：只问用户自己知道、AI 查不到的事；学什么、用什么教程由 AI 查好写进路线。subject 是「<项目名>」或「这件事」；skip 里的共用题偏好里已有，不出 */
function planQuestions(subject: string, skip: ReadonlySet<Shared> = new Set()): Q[] {
  const all: Q[] = [
    { name: "起点", why: "从你现在的位置往后排，做过的不再重复。", prompt: `${subject}你现在做到哪一步了？`, hint: "写已经做过的和现有的底子，还没开始就写「还没开始」。例如：背完一半核心词，做过 2 套阅读真题（约 6 分），听力口语还没练。" },
    { name: "终点", why: "先定怎么算做成，才好倒推要分几步。", prompt: `${subject}做到什么程度，就算做成了？`, hint: "写数字或做出的东西，一眼能判断做没做到。例如：总分 6.5、单项不低于 6；考前完整模考 3 次都过线。" },
    { name: "日期", why: "按日子倒排每一段，到时没做完会提醒你重排。", prompt: `想在哪天前把${subject}做成？`, hint: "考试、报名、交稿这类外面定死的日子也写上，注明「定死」。没想好就空着。例如：想 6 月 10 号前冲刺完；6 月 20 号考试（定死）。" },
    { name: "限制", why: "排计划时避开你没有或不打算用的条件。", prompt: `做${subject}有什么预算、场地或方式上的限制？`, hint: "没有就写「没有」。例如：不报线下班，资料预算 300 元以内；晚上 10 点后宿舍不方便练口语。" },
    { name: "可用时间", why: "按你能拿出的时段拆步骤、排日程。", prompt: `接下来几周，你打算哪几天、什么时段做${subject}？`, hint: "按天写时段和时长，哪几周不做（考试周、旅行）也写上。例如：周二、周四晚上 8–9 点，周六上午 9–11 点；7 月第 2 周旅行不做。" },
    { name: "卡点", why: "提前想好最容易停下来的地方怎么接着做。", prompt: "以前做类似的事，上次半途停下来是卡在哪一步？", hint: "写让你停住的那一刻，没卡过就写「没有」。例如：听力一段听不懂就烦，顺手刷了半小时手机，当天没再学。" },
    { name: "颗粒度", why: "决定计划写多细，所有项目共用，答一次就行。", prompt: "计划要多细？", options: ["每天一条：写清做什么、用什么材料、做到哪算完", "每周一个目标", "只要阶段，每天自己定"] },
  ];
  return all.filter((q) => !skip.has(q.name as Shared));
}

/** 偏好.md 里「## <名>」一节的正文 */
const prefSection = (prefs: string | null, name: string) =>
  new RegExp(`^##[ \\t]+${name}[ \\t]*\\r?\\n([\\s\\S]*?)(?=^#{1,2}[ \\t]|(?![\\s\\S]))`, "m").exec(prefs ?? "")?.[1];
/** 「投入」一节里「- **<键>**：值」那一行的值 */
const investValue = (prefs: string | null, key: string) =>
  new RegExp(`^\\s*(?:[-*]\\s+)?(?:\\*\\*)?${key}(?:\\*\\*)?[ \\t]*[:：](.*)$`, "m").exec(prefSection(prefs, "投入") ?? "")?.[1];
const unanswered = (v: string | undefined) => !v?.trim() || /^[（(]\s*还没问/.test(v.trim());

/** 偏好.md「投入」里写了每周投入（不是「还没问」）就不再问 */
export function hasWeeklyHours(prefs: string | null): boolean {
  const value = investValue(prefs, "每周投入");
  return /(?:\d+(?:\.\d+)?|[半一二两三四五六七八九十百]+)\s*(?:个?小时|钟头|小時|hours?\b|h\b)/i.test(value ?? "");
}

/** 偏好.md 有「## 卡点」一节且不空 */
const hasStuckPoints = (prefs: string | null) => !unanswered(prefSection(prefs, "卡点"));
/** 偏好.md「投入」的「颗粒度」有值 */
const hasGranularity = (prefs: string | null) => !unanswered(investValue(prefs, "颗粒度"));

/** 偏好里已有、这次不出的共用题 */
function sharedSkips(prefs: string | null): Set<Shared> {
  const skip = new Set<Shared>();
  if (hasWeeklyHours(prefs)) skip.add("可用时间");
  if (hasStuckPoints(prefs)) skip.add("卡点");
  if (hasGranularity(prefs)) skip.add("颗粒度");
  return skip;
}

const planReads = "系统/技能/project/references/规划.md「查资料、排路线」「排阶段」和按需的「摸底」、项目主文件、偏好.md「投入」、本文件「相关」一节列的文件";

const QUICK: Q[] = [
  { name: "一件事", why: "先定一件事，好拆出第一步。", prompt: "最近你最想先做成哪一件事？", hint: "写一件要分几步做的事，一句话就行。例如：考过雅思 6.5 分。" },
]

export function projectPlanText(projectPath: string, name: string, skip: ReadonlySet<Shared> = new Set(), related: readonly RelatedAsset[] = []): string {
  return fixedAskText(`${name}规划`, projectPath.replace(/\.md$/, ""), `按 project 技能「新建项目」第 3 步规划「${name}」（${projectPath}）。先跑 node .lifesystem/cli.mjs portrait，写法照它的「AI 怎么跟我打交道」。只读 ${planReads}`, planQuestions(`「${name}」`, skip), formatRelatedSection(related));
}

/** 开始清单里这一行、询问标题和文件名都叫它 */
export const FIRST_PROJECT = "第一个项目";
/** 第一个项目建出来的项目写 来源: 开始（旧库写的是「快速开始」） */
export const FIRST_SOURCE = "开始";
/** 旧库的叫法（v0.45.0 及更早，ADR-0007 改名为「第一个项目」）：只用来认旧文件，不再写。
 *  退役条件：下个库结构大版本升级（ADR-0006，CURRENT_SCHEMA > 1）或确认存量库已清完「快速开始」后，连同 cli rename-first-project 一并删除。 */
export const LEGACY_FIRST = "快速开始";
export const isFirstSource = (v: string) => v === FIRST_SOURCE || v === LEGACY_FIRST;
const FIRST_REQUEST = /^按 start 技能「(?:第一个项目|快速开始)」/;

export function quickStartText(skip: ReadonlySet<Shared> = new Set()): string {
  return fixedAskText(FIRST_PROJECT, null, `按 start 技能「${FIRST_PROJECT}」建小项目（第 1 题是一件事，后面是规划询问）。只读 ${planReads}，另读 系统/技能/start/SKILL.md「${FIRST_PROJECT}」`, [...QUICK, ...planQuestions("这件事", skip)]);
}

const skips = async (store: Store) => sharedSkips(await store.read(F.preferences).catch(() => null));

export async function fixedQuestionCount(store: Store, quick: boolean) {
  return planQuestions("这件事", await skips(store)).length + (quick ? QUICK.length : 0);
}

async function projectRelated(store: Store, projectPath: string, name: string): Promise<RelatedAsset[]> {
  const raw = await store.read(projectPath).catch(() => null);
  const p = raw ? parseProject(raw) : null;
  const query = [name, p?.why ?? "", ...(p?.criteria ?? [])].filter(Boolean).join("\n");
  return findRelatedAssets(store, query);
}

export async function ensureProjectPlan(store: Store, projectPath: string, name: string, today: string) {
  const dir = `${projectPath.slice(0, projectPath.lastIndexOf("/"))}/询问`;
  return ensureRound(store, dir, `${today} 规划.md`, (n, text) => /规划(?: 第\d+轮)?(?:-\d+)?\.md$/.test(n)
    || (parseFrontmatter(text).fm["原请求"] ?? "").startsWith("按 project 技能「新建项目」第 3 步规划"),
    async () => {
      const [skip, related] = await Promise.all([skips(store), projectRelated(store, projectPath, name)]);
      return projectPlanText(projectPath, name, skip, related);
    }, undefined, `${dir}::规划`);
}

const QUICK_NAME = /(?:第一个项目|快速开始)(?: 第\d+轮)?(?:-\d+)?\.md$/;
/** 第一个项目的询问文件（首轮和后续轮；旧库叫「快速开始」） */
export const isQuickStartRound = (path: string) => path.startsWith(`${P.projects}/询问/`) && QUICK_NAME.test(path);

/** 已经有项目开工（在做、暂停、完成）：第一个项目这一步的目的达到了，比如在外部 AI 里建好了项目。
 *  第一个项目这一步自己建的项目到确认开工前是「排队」，不算 */
export function projectStarted(app: App): boolean {
  return app.vault.getMarkdownFiles().some((f) => (isProjectFile(f.path) || isArchivedProjectFile(f.path))
    && ["在做", "暂停", "完成"].includes(String(app.metadataCache.getFileCache(f)?.frontmatter?.["状态"] ?? "")));
}

export async function ensureQuickStart(store: Store, today: string) {
  return ensureRound(store, `${P.projects}/询问`, `${today} ${FIRST_PROJECT}.md`,
    (n, text) => QUICK_NAME.test(n)
    || FIRST_REQUEST.test(parseFrontmatter(text).fm["原请求"] ?? ""), async () => quickStartText(await skips(store)),
    undefined, `${P.projects}/询问::第一个项目`);
}
