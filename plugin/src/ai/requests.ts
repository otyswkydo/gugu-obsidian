import { diffDays, isDate, localDate, p2 } from "../day";
import { P } from "../paths";
import { readFrontmatter, setFrontmatter } from "../frontmatter";
import type { Store } from "../store";
// 手机、iPad 上的 AI 请求：写一个文件到 整理/待 AI/，电脑打开主页时处理。
export const REQUEST_DIR = P.aiRequests;
/** 电脑主页顶上的提示：手机排了几件，点「开始」才跑（#172） */
export const phoneQueueText = (n: number) => `手机排了 ${n} 件`;
const one = (s: string) => s.replace(/\s*\r?\n\s*/g, " ").trim();

export function requestPath(now: Date, action: string): string {
  const day = localDate(now);
  return `${REQUEST_DIR}/${day} ${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())} ${action.replace(/[\\/:*?"<>|#^[\]]/g, "-")}.md`;
}

export function requestText(action: string, param: string): string {
  return `---\n动作: ${one(action)}\n参数: ${one(param)}\n状态: 待处理\n---\n`;
}

export function parseRequest(text: string): { action: string; param: string; status: string } | null {
  const lines = text.split(/\r?\n/);
  const { fm, body } = readFrontmatter(lines);
  if (body > lines.length) return null;
  return fm["动作"] ? { action: fm["动作"], param: fm["参数"] ?? "", status: fm["状态"] ?? "" } : null;
}

/** 去掉了的动作：升级前手机排的请求不算件数、不排进队列，点「运行」时移进废纸篓（要问的内容还在画像里，ADR-0021） */
const RETIRED = new Set(["出一轮追问"]);

export interface PendingRequest { path: string; action: string; param: string }
export interface StaleRequest extends PendingRequest { date: string; ageDays: number }
/** 手机 AI 请求超过 7 天还没处理，进自检提示可删除 */
const STALE_REQUEST_DAYS = 7;

const REQ_DATE = /^(\d{4}-\d{2}-\d{2})\b/;

function requestDateOf(path: string, mtimeMs: number | null): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const m = REQ_DATE.exec(name);
  if (m && isDate(m[1])) return m[1];
  if (mtimeMs && Number.isFinite(mtimeMs) && mtimeMs > 0) return localDate(new Date(mtimeMs));
  return null;
}

/** 从已读文件中挑出 整理/待 AI/ 下超过 maxDays 天仍未处理的请求（供 lint 与插件自检共用） */
export function findStaleRequests(
  files: readonly { path: string; text: string; mtime?: number | null }[],
  today: string,
  maxDays = STALE_REQUEST_DAYS,
): StaleRequest[] {
  const out: StaleRequest[] = [];
  for (const f of files) {
    if (!f.path.startsWith(`${REQUEST_DIR}/`) || !f.path.endsWith(".md")) continue;
    const name = f.path.slice(REQUEST_DIR.length + 1);
    if (name.includes("/") || name === "索引.md" || name.startsWith(".")) continue;
    const parsed = parseRequest(f.text);
    if (!parsed || parsed.status !== "待处理") continue;
    const date = requestDateOf(f.path, f.mtime ?? null);
    if (!date) continue;
    const ageDays = diffDays(today, date);
    if (ageDays > maxDays) out.push({ path: f.path, action: parsed.action, param: parsed.param, date, ageDays });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path));
}

/** 列出 整理/待 AI/ 里滞留超过 maxDays 天的未处理请求 */
export async function listStaleRequests(
  store: Store,
  today: string,
  maxDays = STALE_REQUEST_DAYS,
): Promise<StaleRequest[]> {
  const entries: { path: string; text: string; mtime: number | null }[] = [];
  for (const name of await store.list(REQUEST_DIR)) {
    if (!name.endsWith(".md") || name === "索引.md" || name.startsWith(".")) continue;
    const path = `${REQUEST_DIR}/${name}`;
    const text = await store.read(path);
    if (text === null) continue;
    entries.push({ path, text, mtime: store.mtime?.(path) ?? null });
  }
  return findStaleRequests(entries, today, maxDays);
}

/** 手机上：把一件 AI 请求排进 整理/待 AI/，同名时加序号。返回文件路径 */
/** 手机、iPad 上点了 AI 动作：只排进 整理/待 AI/，电脑打开主页时顶部出现「手机排了 N 件 · 运行」，点了才跑（#172） */
export const PHONE_QUEUE_NOTE = "打开电脑主页，点顶部「运行」";

export async function writeRequest(store: Store, now: Date, action: string, param: string): Promise<string> {
  if (action === "批改并出下一轮") {
    const pending = (await listPending(store)).find(r => r.action === action && r.param === param);
    if (pending) return pending.path;
  }
  const base = requestPath(now, action);
  const text = requestText(action, param);
  for (let n = 1; ; n++) {
    const path = n === 1 ? base : base.replace(/\.md$/, `-${n}.md`);
    if (await store.update(path, cur => cur === null ? text : null)) return path;
  }
}

/** 电脑上：列出「状态: 待处理」的请求，按文件名（也就是时间）排 */
export async function listPending(store: Store): Promise<PendingRequest[]> {
  return (await allPending(store)).filter((r) => !RETIRED.has(r.action));
}

async function allPending(store: Store): Promise<PendingRequest[]> {
  const out: PendingRequest[] = [];
  for (const n of await store.list(REQUEST_DIR)) {
    if (!n.endsWith(".md")) continue;
    const path = `${REQUEST_DIR}/${n}`;
    const r = parseRequest((await store.read(path)) ?? "");
    if (r && r.status === "待处理") out.push({ path, action: r.action, param: r.param });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** 手机请求对应的队列任务：任务键（动作+参数）→ 请求文件 */
export const jobKey = (action: string, param: string) => `${action}\u0000${param}`;
type Enqueuer = { jobs: { action: string; param: string }[]; enqueue(action: string, param: string): unknown };

/** 电脑上：把待处理的手机请求逐条排进 AI 队列。队里已有同一件（含失败待重试的）就不再排。返回新排进几件 */
export async function enqueueRequests(store: Store, queue: Enqueuer, tracked: Map<string, string>): Promise<number> {
  let n = 0;
  for (const r of await allPending(store)) {
    if (RETIRED.has(r.action)) {
      await store.trash(r.path);
      continue;
    }
    const key = jobKey(r.action, r.param);
    if (tracked.has(key) || queue.jobs.some((j) => jobKey(j.action, j.param) === key)) continue;
    tracked.set(key, r.path);
    queue.enqueue(r.action, r.param);
    n++;
  }
  return n;
}

/** 队里一件事跑完：是手机请求且成功，就把请求标「已处理」移进 .trash；失败留着 */
export async function settleRequest(store: Store, tracked: Map<string, string>, job: { action: string; param: string }, ok: boolean) {
  const key = jobKey(job.action, job.param);
  if (!ok) return;
  const trackedPath = tracked.get(key);
  const paths = new Set(trackedPath ? [trackedPath] : []);
  if (job.action === "批改并出下一轮") {
    for (const r of await listPending(store)) if (jobKey(r.action, r.param) === key) paths.add(r.path);
  }
  tracked.delete(key);
  for (const path of paths) {
    await store.update(path, cur => cur === null ? null : setFrontmatter(cur, { 状态: "已处理" }));
    await store.trash(path);
  }
}
