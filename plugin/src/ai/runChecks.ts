// 每次 AI 动作前后的检查（只在电脑上，由 AiHub.run 调用）：
//   跑之前：给 我的/ 拍快照（原话守护，ADR-0001）。
//   跑之后：守护对比 → 移走的收件箱笔记每句搬到了哪（lostText.ts）→ 检查这次写过的 整理/ Markdown → 按改动刷新索引、主题页。
// 每一步出错只记日志，不挡 AI 动作收尾。Node 的 fs、child_process 等由调用方传进来，测试里直接用真的。
import { MINE, P, TIDY, under } from "../paths";
import { resolveVaultFile } from "../vaultPath";
import { checkFiles } from "../cli/validate";
import { buildIndexes } from "../vault/indexBuilder";
import { refreshTopics } from "../vault/topicsBuilder";
import { lostText } from "./lostText";
import { compareMine, snapshot, type Flagged, type GuardResult } from "./guard";

export interface RunCheckIO {
  /** 库的绝对路径（也是脚本的工作目录） */
  base: string;
  env: NodeJS.ProcessEnv;
  fs: typeof import("fs");
  cp: typeof import("child_process");
  path: typeof import("path");
  os: typeof import("os");
}

/** 这次 AI 动作新增、修改、删除了哪些文件（相对库的路径） */
interface RunChanges { added: string[]; changed: string[]; removed: string[] }

/** 写进 AI 日志的检查结果；没做的检查不出现对应的键 */
export interface RunCheckResult {
  /** 我的/ 里正文改动超出允许范围的文件；null = 检查出错 */
  guard?: Flagged[] | null;
  added?: { path: string; kind: GuardResult["added"][number]["kind"] }[];
  /** 收件箱笔记移进废纸篓后，这几句原话没找到搬去了哪（可能只是改写得多）；都找到了就没有这个键 */
  lost?: { path: string; texts: string[] }[];
  /** 格式有问题的文件；null = 检查没跑成 */
  validation?: { path: string; reason: string }[] | null;
  /** 插件当场改好的格式问题（类型、周、季度，答案只由路径决定） */
  fixed?: { path: string; reason: string }[];
}

/** 收尾里某一步出错：打日志，这一步当作没跑成（null），不影响后面的步骤 */
const logged = (what: string) => (e: unknown) => (console.error(`[咕咕] ${what}`, e), null);

const removeDir = (fs: typeof import("fs"), dir: string) => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // 清理临时目录失败不挡收尾
  }
};

/** 快照只在本次动作的收尾检查里使用。 */
export async function beforeRun(io: RunCheckIO) {
  const before = await snapshot(io).catch(logged("我的/ 快照"));
  return async ({ added, changed, removed }: RunChanges): Promise<RunCheckResult> => {
    const guard = before ? await compareMine(io, before).catch(logged("我的/ 检查")) : null;
    const out: RunCheckResult = { guard: guard?.flagged ?? null };
    if (guard) out.added = guard.added.map(({ path, kind }) => ({ path, kind }));
    const written = [...added, ...changed];
    const touched = [...written, ...removed];
    if (guard?.binned) {
      try {
        const lost = findLost(io, guard.binned, written);
        if (lost.length) out.lost = lost;
      } catch (e) {
        logged("查没搬走的原话")(e);
      }
    }
    const files = written.filter((file) => (under(file, TIDY) || under(file, P.works)) && !under(file, P.topics) && file.endsWith(".md"));
    if (files.length) {
      try {
        const checked = validate(io, files);
        out.validation = checked.issues;
        if (checked.fixed.length) out.fixed = checked.fixed;
      } catch (e) {
        out.validation = logged("检查文件格式")(e);
      }
    }
    if (touched.some((file) => under(file, TIDY))) {
      // 失败或取消也可能已经写了文件。索引在原话守护检查之后更新。
      try {
        await buildIndexes(io);
      } catch (e) {
        logged("刷新索引")(e);
      }
    }
    if (touched.some((file) => under(file, P.ideas) || under(file, P.cards))) {
      try {
        await refreshTopics(io.base, io.fs, io.path);
      } catch (e) {
        logged("刷新主题页")(e);
      }
    }
    return out;
  };
}

/** 插件加载时清掉超过 1 天的守护快照：旧版遗留的 tmpdir()/lifesystem-guard/*-before.json，和中途被关掉没删的 lifesystem-guard-* 目录 */
export function cleanOldGuardSnapshots(
  io: Pick<RunCheckIO, "fs" | "os" | "path">,
  nowMs = Date.now(),
  maxAgeMs = 86_400_000,
): number {
  const tmp = io.os.tmpdir();
  let removed = 0;
  // 旧版运行中途关闭时会留下独立快照目录。
  for (const entry of io.fs.readdirSync(tmp, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("lifesystem-guard-")) continue;
    const full = io.path.join(tmp, entry.name);
    try {
      if (nowMs - io.fs.statSync(full).mtimeMs > maxAgeMs) {
        removeDir(io.fs, full);
        removed++;
      }
    } catch {
      // 跳过已删或不可访问的目录
    }
  }
  const dir = io.path.join(tmp, "lifesystem-guard");
  if (!io.fs.existsSync(dir)) return removed;
  for (const entry of io.fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith("-before.json")) continue;
    const full = io.path.join(dir, entry.name);
    try {
      if (nowMs - io.fs.statSync(full).mtimeMs > maxAgeMs) {
        io.fs.unlinkSync(full);
        removed++;
      }
    } catch {
      // 跳过已删或不可访问的文件
    }
  }
  return removed;
}

/** 索引、日志是脚本和插件写的，询问里只是引一句给用户看：都不算搬到了 */
const isTarget = (path: string) => path.endsWith(".md") && !path.endsWith("/索引.md") && !under(path, P.journalDir) && !path.includes("/询问/");

function findLost(io: RunCheckIO, binned: { path: string; text: string }[], written: string[]) {
  const read = (rel: string) => { try { return io.fs.readFileSync(io.path.join(io.base, rel), "utf8"); } catch { return ""; } };
  const targets = new Map(written.filter(isTarget).map((rel) => [rel, read(rel)]));
  let others: string[] | undefined; // 要用到才读
  const rest = () => (others ??= io.fs.readdirSync(io.path.join(io.base, MINE), { recursive: true, encoding: "utf8" }).map((f) => `${MINE}/${f}`).filter((rel) => isTarget(rel) && !targets.has(rel)).map(read));
  return binned.map(({ path, text }) => ({ path, texts: lostText(text, targets, rest) })).filter((x) => x.texts.length);
}

type Found = NonNullable<RunCheckResult["fixed"]>;

/** 只查这次写过的整理区 Markdown，先改好答案只由路径决定的项；有格式问题时仍正常完成 AI 动作。 */
function validate(io: RunCheckIO, files: string[]): { issues: Found; fixed: Found } {
  const base = io.fs.realpathSync(io.base);
  return checkFiles(files, {
    // 只认实际位于库内的普通文件，穿过指向库外的符号链接的不读不写
    locate: (rel) => { try { return resolveVaultFile(base, rel, io.fs, io.path); } catch { return null; } },
    read: (at) => { try { return io.fs.readFileSync(at, "utf8"); } catch { return null; } },
    write: (at, text) => io.fs.writeFileSync(at, text, "utf8"),
  }, true);
}
