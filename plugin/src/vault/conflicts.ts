// iCloud 冲突副本识别（待办、排队.md、.lifesystem/state.json 及询问文件共用）。
// 支持 macOS / iCloud 常见后缀：「名字 2.ext」「名字 (冲突).ext」「名字（冲突 2）.ext」「名字 (conflict).ext」「名字 冲突副本.ext」。
import { F } from "../paths";
import { LS_DIR } from "../upgrade/version";

const WATCHED_CONFLICT_FILES = [F.todo, F.queue, `${LS_DIR}/state.json`] as const;

export interface ConflictCopy {
  /** 正本路径（库内相对） */
  basePath: string;
  /** 冲突副本路径（库内相对） */
  copyPath: string;
  /** 冲突副本文件名 */
  name: string;
}

const PATTERNS: RegExp[] = [
  /^(.*) \d+(\.[^./]+)$/u,
  /^(.*?)\s*[（(](?:冲突|conflict)[^)）]*[)）](\.[^./]+)$/iu,
  /^(.*?)\s+冲突副本(?:\s*\d+)?(\.[^./]+)$/u,
];

/** 识别同文件夹里的冲突副本：匹配到后缀且同目录有正本时返回正本文件名，否则返回 null */
export function conflictCopyBase(name: string, names: readonly string[]): string | null {
  for (const re of PATTERNS) {
    const m = re.exec(name);
    if (!m) continue;
    const base = `${m[1]}${m[2]}`;
    if (base !== name && names.includes(base)) return base;
  }
  return null;
}

function splitDir(rel: string): [string, string] {
  const slash = rel.lastIndexOf("/");
  return slash < 0 ? ["", rel] : [rel.slice(0, slash), rel.slice(slash + 1)];
}

function matchCopies(dir: string, baseName: string, entries: readonly string[]): ConflictCopy[] {
  const names = entries.includes(baseName) ? entries : [baseName, ...entries];
  const basePath = dir ? `${dir}/${baseName}` : baseName;
  const out: ConflictCopy[] = [];
  for (const entry of entries) {
    if (entry === baseName) continue;
    if (conflictCopyBase(entry, names) === baseName) {
      out.push({ basePath, copyPath: dir ? `${dir}/${entry}` : entry, name: entry });
    }
  }
  return out.sort((a, b) => a.copyPath.localeCompare(b.copyPath));
}

/** 异步扫描关键文件（待办、排队.md、.lifesystem/state.json）的 iCloud 冲突副本 */
export async function findWatchedConflicts(
  listDir: (dir: string) => Promise<string[]>,
): Promise<ConflictCopy[]> {
  const out: ConflictCopy[] = [];
  for (const target of WATCHED_CONFLICT_FILES) {
    const [dir, baseName] = splitDir(target);
    const entries = await listDir(dir).catch(() => []);
    out.push(...matchCopies(dir, baseName, entries));
  }
  return out;
}

/** 同步扫描关键文件的 iCloud 冲突副本（供 CLI lint 使用） */
export function findWatchedConflictsSync(listDir: (dir: string) => string[]): ConflictCopy[] {
  const out: ConflictCopy[] = [];
  for (const target of WATCHED_CONFLICT_FILES) {
    const [dir, baseName] = splitDir(target);
    let entries: string[] = [];
    try { entries = listDir(dir); } catch { entries = []; }
    out.push(...matchCopies(dir, baseName, entries));
  }
  return out;
}
