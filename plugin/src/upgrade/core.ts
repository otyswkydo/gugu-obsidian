import { unzipSync } from "fflate";
import { BACKUP_DIR, BASELINE_PATH, CLI_PATH, CONFLICT_DIR, LS_DIR, VERSION_PATH, cmpVersion, parseVersion, sha256Hex, type Baseline, type VersionInfo } from "./version";
import { mergeLines } from "./merge";

export type Bytes = Uint8Array;
export class UpgradeError extends Error {}
export interface UpgradeIO {
  read(path: string): Promise<Bytes | null>;
  write(path: string, data: Bytes): Promise<void>;
  remove(path: string): Promise<void>;
  list(dir: string): Promise<string[]>;
  chmodExec?(path: string): Promise<void>;
}
export interface Package { info: VersionInfo; baseline: Baseline; files: Map<string, Bytes> }
type Outcome = "update" | "add" | "merge" | "delete" | "restore" | "placeholder" | "keep";
type KeepReason = "conflict" | "binary" | "same-name" | "no-baseline" | "deleted-modified";
interface Entry { path: string; outcome: Outcome; reason?: KeepReason }
export interface Plan { from: VersionInfo | null; to: VersionInfo; entries: Entry[]; plugin: string[] }
export interface UpgradeOpts { pluginDir: string }
export interface ApplyResult { plan: Plan; kept: string[]; backup: string }
export interface BackupInfo { path: string; from: string | null; to: string; created: string; hasHashes: boolean }
export interface UndoResult extends BackupInfo { kept: string[] }

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const bytes = (s: string) => encoder.encode(s);
const json = (v: unknown) => bytes(JSON.stringify(v));
const decode = (b: Bytes) => decoder.decode(b);
const pluginNames = ["main.js", "manifest.json", "styles.css"];
const validVersion = (v: string) => /^\d+\.\d+\.\d+$/.test(v);
function safe(path: string) {
  return !/[\\:\x00-\x1f]/.test(path) && path.split("/").every(s => s && s !== "." && s !== "..");
}
export const ignored = (p: string) => p.split("/").some(s => s === "__pycache__" || s === ".DS_Store" || s.endsWith(".pyc"));
const personal = (p: string) => /^(我的|整理)\//.test(p);
const index = (p: string) => personal(p) && p.endsWith("/索引.md") && p !== "整理/索引.md";
export function inScope(p: string): boolean {
  return safe(p) && !ignored(p) && (["AGENTS.md", "CLAUDE.md", "GEMINI.md", "README.md"].includes(p) || p.startsWith("系统/") || index(p));
}
const placeholder = (p: string) => safe(p) && personal(p) && !ignored(p) && !inScope(p) && p !== "整理/索引.md";

function version(raw: Bytes): VersionInfo {
  const v = parseVersion(decode(raw));
  if (!v || !validVersion(v.version)) throw new UpgradeError("版本记录无效");
  return v;
}
function baseline(raw: Bytes): Baseline {
  const b = JSON.parse(decode(raw));
  if (!b?.files || typeof b.files !== "object" || Array.isArray(b.files) || !Array.isArray(b.exec)
      || !Object.values(b.files).every(x => typeof x === "string") || !b.exec.every((x: unknown) => typeof x === "string"))
    throw new UpgradeError("快照格式无效");
  return { files: Object.fromEntries(Object.entries<string>(b.files).filter(([p]) => inScope(p))), exec: b.exec.filter(inScope) };
}
function pluginSource(pkg: Package): string {
  const manifests = [...pkg.files.keys()].filter(p => /^\.obsidian\/plugins\/[^/]+\/manifest\.json$/.test(p));
  if (manifests.length !== 1) throw new UpgradeError("包里的插件清单缺失或不唯一");
  const manifest = JSON.parse(decode(pkg.files.get(manifests[0])!));
  const dir = manifests[0].slice(0, -"/manifest.json".length);
  if (dir !== ".obsidian/plugins/" + manifest.id || manifest.version !== pkg.info.version)
    throw new UpgradeError("插件清单与更新包的版本或 ID 不一致");
  if (pluginNames.some(name => !pkg.files.has(dir + "/" + name))) throw new UpgradeError("插件三件套不完整");
  return dir;
}
export function readPackage(zip: Bytes): Package {
  try {
    const files = new Map<string, Bytes>();
    let root: string | undefined;
    for (const [name, data] of Object.entries(unzipSync(zip))) {
      if (name.endsWith("/")) continue;
      const slash = name.indexOf("/");
      if (!safe(name) || slash < 1 || (root && root !== name.slice(0, slash))) throw new UpgradeError("包内路径无效");
      root = name.slice(0, slash);
      files.set(name.slice(slash + 1), data);
    }
    const v = files.get(VERSION_PATH), b = files.get(BASELINE_PATH);
    if (!v || !b) throw new UpgradeError("包里缺少 version.json 或 baseline.json");
    const pkg = { files, info: version(v), baseline: baseline(b) };
    pluginSource(pkg);
    for (const [p, s] of Object.entries(pkg.baseline.files)) {
      if (!files.has(p) || decode(files.get(p)!) !== s) throw new UpgradeError("包内文件和快照不符：" + p);
    }
    return pkg;
  } catch (e) { throw e instanceof UpgradeError ? e : new UpgradeError("无法读取更新包：" + e); }
}
export function scopePaths(pkg: Package, old: Baseline | null, includePlaceholders = true): string[] {
  return [...new Set([...Object.keys(old?.files ?? {}).filter(inScope), ...Object.keys(pkg.baseline.files).filter(inScope),
    ...(includePlaceholders ? [...pkg.files.keys()].filter(placeholder) : [])])].sort();
}
export function conflictPath(v: string, p: string): string {
  if (!validVersion(v) || !inScope(p)) throw new UpgradeError("冲突路径无效");
  return CONFLICT_DIR + "/v" + v + "/" + p;
}
function parts(p: string, text: string) {
  const marker = index(p) ? /^<!-- 以下由脚本生成，不要手改 -->\r?$/m.exec(text) : null;
  return marker ? { head: text.slice(0, marker.index), tail: text.slice(marker.index) } : { head: text, tail: "" };
}
interface Decision { outcome: Outcome; reason?: KeepReason; data?: Bytes }
function compare(p: string, cur: Bytes | null, old: Baseline | null, incoming: string | undefined): Decision | undefined {
  const prev = old?.files[p];
  if (!cur) {
    if (incoming === undefined || (prev !== undefined && !index(p))) return;
    return { outcome: prev === undefined ? "add" : "restore", data: bytes(incoming) };
  }
  const before = prev === undefined ? undefined : parts(p, prev).head;
  const next = incoming === undefined ? undefined : parts(p, incoming);
  let local;
  try { local = parts(p, decode(cur)); } catch { /* 本地可能含非 UTF-8 字节，不能按行合并。 */ }
  if (next === undefined) return local && local.head === before ? { outcome: "delete" } : { outcome: "keep", reason: "deleted-modified" };
  if (local?.head === next.head || before === next.head) return;
  if (before === undefined) return { outcome: "keep", reason: old ? "same-name" : "no-baseline" };
  const tail = local?.tail || next.tail;
  if (local?.head === before) return { outcome: "update", data: bytes(next.head + tail) };
  if (!local || !p.endsWith(".md")) return { outcome: "keep", reason: "binary" };
  const merged = mergeLines(before, local.head, next.head);
  return merged === null ? { outcome: "keep", reason: "conflict" } : { outcome: "merge", data: bytes(merged + tail) };
}

async function inspect(io: UpgradeIO, pkg: Package, o: UpgradeOpts) {
  if (!safe(o.pluginDir)) throw new UpgradeError("插件目录必须是库内路径");
  const v = await io.read(VERSION_PATH), from = v ? version(v) : null;
  if (from && from.schema !== pkg.info.schema) throw new UpgradeError("库结构代号 schema 不匹配");
  if (from && cmpVersion(pkg.info.version, from.version) <= 0) throw new UpgradeError("已经是 " + pkg.info.version + " 或更新");
  const b = await io.read(BASELINE_PATH), old = b ? baseline(b) : null;
  const entries: Entry[] = [], changes = new Map<string, Bytes | null>();
  const plugin = pluginNames.map(n => o.pluginDir + "/" + n);
  // 已有版本记录（非首次安装）时，不再从模板补回用户删掉的占位文件
  for (const path of scopePaths(pkg, old, !from)) {
    const cur = await io.read(path);
    const decision = placeholder(path)
      ? cur ? undefined : { outcome: "placeholder" as const, data: pkg.files.get(path) }
      : compare(path, cur, old, pkg.baseline.files[path]);
    if (!decision) continue;
    const { data, ...entry } = decision;
    entries.push({ path, ...entry });
    if (entry.outcome !== "keep") changes.set(path, data ?? null);
  }
  const source = pluginSource(pkg);
  // Obsidian 按清单里的 ID 认插件：ID 不同还写进原来的文件夹，会显示更新成功、主页却没了
  if (source.split("/").pop() !== o.pluginDir.split("/").pop()) throw new UpgradeError("这个包的插件 ID 和装着的不一样，不能直接更新，要先搬家");
  pluginNames.forEach((n, i) => changes.set(plugin[i], pkg.files.get(source + "/" + n)!));
  // 外部 AI 用的命令行跟插件一起换（命令行升级时插件不加载，靠这里更新）；旧包没有就不动
  const cli = pkg.files.get(CLI_PATH);
  if (cli) changes.set(CLI_PATH, cli);
  return { plan: { from, to: pkg.info, entries, plugin }, changes, old };
}
export async function plan(io: UpgradeIO, pkg: Package, o: UpgradeOpts): Promise<Plan> {
  return (await inspect(io, pkg, o)).plan;
}

// list 只枚举直接子文件。清单记录冲突路径，并区分上游删除与新版为空文件。
const conflictIndex = CONFLICT_DIR + "/index.json";
interface Conflicts { version: string; deleted: Record<string, boolean> }
async function conflicts(io: UpgradeIO): Promise<Conflicts | null> {
  const raw = await io.read(conflictIndex);
  return raw ? JSON.parse(decode(raw)) : null;
}
interface Journal {
  from: string | null;
  to: string;
  created: string;
  originals: Record<string, string | null>;
  /** 更新写入后每个用户可见文件的内容哈希（删除记为 null）；旧备份没有此字段 */
  after?: Record<string, string | null>;
  exec: string[];
}
const base64 = (b: Bytes) => {
  const chunks: string[] = [];
  for (let i = 0; i < b.length; i += 8192) chunks.push(String.fromCharCode(...b.subarray(i, i + 8192)));
  return btoa(chunks.join(""));
};
const sha256 = sha256Hex;
const hasAfterHashes = (j: Journal): j is Journal & { after: Record<string, string | null> } =>
  j.after !== null && typeof j.after === "object" && !Array.isArray(j.after);
async function restore(io: UpgradeIO, j: Journal, preserveModified = false): Promise<string[]> {
  const kept: string[] = [];
  const after = preserveModified && hasAfterHashes(j) ? j.after : undefined;
  for (const [p, value] of Object.entries(j.originals)) {
    if (!safe(p)) throw new UpgradeError("备份路径无效");
    if (after && Object.prototype.hasOwnProperty.call(after, p)) {
      const cur = await io.read(p);
      const curHash = cur ? await sha256(cur) : null;
      if (curHash !== after[p]) {
        kept.push(p);
        continue;
      }
    }
    if (value === null) await io.remove(p);
    else await io.write(p, Uint8Array.from(atob(value), c => c.charCodeAt(0)));
  }
  const keptSet = new Set(kept);
  for (const p of j.exec) if (inScope(p) && j.originals[p] != null && !keptSet.has(p)) await io.chmodExec?.(p);
  return kept.sort();
}
async function backups(io: UpgradeIO) {
  return (await io.list(BACKUP_DIR)).filter(n => /^\d{4}-\d{2}-\d{2}T[\d.-]+Z-(?:unknown|\d+\.\d+\.\d+)-to-\d+\.\d+\.\d+\.json$/.test(n)).sort().reverse().map(n => BACKUP_DIR + "/" + n);
}
export async function apply(io: UpgradeIO, pkg: Package, o: UpgradeOpts & { now?: Date }): Promise<ApplyResult> {
  const { plan, changes, old } = await inspect(io, pkg, o);
  const next: Baseline = { files: { ...pkg.baseline.files }, exec: [...pkg.baseline.exec] };
  const previous = await conflicts(io);
  if (previous) for (const p of Object.keys(previous.deleted)) changes.set(conflictPath(previous.version, p), null);
  const record: Conflicts = { version: pkg.info.version, deleted: {} };
  for (const e of plan.entries.filter(e => e.outcome === "keep")) {
    const p = e.path, incoming = next.files[p], prior = old?.files[p];
    record.deleted[p] = incoming === undefined;
    changes.set(conflictPath(record.version, p), bytes(incoming ?? ""));
    if (prior === undefined) delete next.files[p]; else next.files[p] = prior;
  }
  const kept = Object.keys(record.deleted);
  if (kept.length || previous) changes.set(conflictIndex, kept.length ? json(record) : null);
  changes.set(BASELINE_PATH, json(next));
  changes.set(VERSION_PATH, json(pkg.info));
  // 时间相同或系统时钟回拨时，最新写入的备份仍须排在最前面。
  const [latest] = await backups(io);
  const stamp = latest?.slice(BACKUP_DIR.length + 1, BACKUP_DIR.length + 25).replace(/T(\d+)-(\d+)-(\d+)/, "T$1:$2:$3");
  const created = new Date(Math.max((o.now ?? new Date()).getTime(), stamp ? Date.parse(stamp) + 1 : 0)).toISOString();
  const from = plan.from?.version ?? null;
  const backup = BACKUP_DIR + "/" + created.replace(/:/g, "-") + "-" + (from ?? "unknown") + "-to-" + pkg.info.version + ".json";
  const originals: Journal["originals"] = {};
  const after: Record<string, string | null> = {};
  const pluginSet = new Set(plan.plugin);
  const isInternal = (p: string) => p.startsWith(LS_DIR + "/") || pluginSet.has(p);
  for (const [p, nextData] of changes) {
    const data = await io.read(p);
    originals[p] = data ? base64(data) : null;
    if (!isInternal(p)) after[p] = nextData ? await sha256(nextData) : null;
  }
  const journal: Journal = { originals, after, from, to: pkg.info.version, created, exec: old?.exec ?? [] };
  if (await io.read(backup)) throw new UpgradeError("备份文件已存在");
  try { await io.write(backup, json(journal)); }
  catch (e) { await io.remove(backup); throw e; }
  try {
    for (const [p, data] of changes) {
      if (data === null) await io.remove(p); else await io.write(p, data);
    }
    for (const p of next.exec) if (changes.get(p)) await io.chmodExec?.(p);
    for (const p of (await backups(io)).slice(3)) await io.remove(p);
  } catch (e) {
    await restore(io, journal);
    await io.remove(backup);
    throw e;
  }
  return { plan, kept, backup };
}
async function recent(io: UpgradeIO) {
  const [path] = await backups(io);
  if (!path) return null;
  const raw = await io.read(path);
  if (!raw) throw new UpgradeError("备份不存在");
  const journal: Journal = JSON.parse(decode(raw));
  const { from, to, created } = journal;
  return { info: { path, from, to, created, hasHashes: hasAfterHashes(journal) }, journal };
}
export async function lastBackup(io: UpgradeIO): Promise<BackupInfo | null> { return (await recent(io))?.info ?? null; }
export async function undoLast(io: UpgradeIO): Promise<UndoResult> {
  const b = await recent(io);
  if (!b) throw new UpgradeError("没有可撤销的备份");
  const kept = await restore(io, b.journal, true);
  // 回退只撤销最近一次：更早的备份一起删掉，设置页不再提供继续往回退
  for (const p of await backups(io)) await io.remove(p);
  return { ...b.info, kept };
}
async function currentConflicts(io: UpgradeIO) {
  const raw = await io.read(VERSION_PATH), b = await io.read(BASELINE_PATH), c = await conflicts(io);
  return raw && b && c && version(raw).version === c.version ? { c, b: baseline(b) } : null;
}
export async function pendingConflicts(io: UpgradeIO): Promise<string[]> {
  const state = await currentConflicts(io), pending: string[] = [];
  if (!state) return pending;
  for (const [p, deleted] of Object.entries(state.c.deleted)) {
    const data = await io.read(conflictPath(state.c.version, p));
    if (data && state.b.files[p] !== (deleted ? undefined : decode(data))) pending.push(p);
  }
  return pending.sort();
}
async function resolveConflict(io: UpgradeIO, p: string, adopt: boolean, expectedVersion?: string) {
  const state = await currentConflicts(io);
  if (!state || (expectedVersion && state.c.version !== expectedVersion) || !Object.prototype.hasOwnProperty.call(state.c.deleted, p)) throw new UpgradeError("找不到当前版本的冲突：" + p);
  const copy = conflictPath(state.c.version, p), data = await io.read(copy);
  if (!data) throw new UpgradeError("冲突文件不存在：" + p);
  if (state.c.deleted[p]) {
    if (adopt) await io.remove(p);
    delete state.b.files[p];
  } else {
    const incoming = decode(data);
    if (adopt) {
      let tail = "";
      if (index(p)) {
        const cur = await io.read(p);
        if (cur) {
          try { tail = parts(p, decode(cur)).tail; }
          catch { /* 本地不是文本，采用新版完整索引。 */ }
        }
      }
      const next = parts(p, incoming);
      await io.write(p, bytes(next.head + (tail || next.tail)));
      if (state.b.exec.includes(p)) await io.chmodExec?.(p);
    }
    state.b.files[p] = incoming;
  }
  await io.write(BASELINE_PATH, json(state.b));
  if (adopt) await io.remove(copy);
}
export function adoptNew(io: UpgradeIO, path: string): Promise<void> { return resolveConflict(io, path, true); }
export function markMergedByAi(io: UpgradeIO, path: string, version: string): Promise<void> { return resolveConflict(io, path, false, version); }
