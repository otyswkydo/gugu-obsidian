// 库的版本记录和库结构代号（ADR-0006）。插件、命令行、打包共用这一份，不依赖 node:fs。

/** 这一版插件认的库结构代号。只在大版本、改了库结构时加 1（迁移另写 ADR）。 */
export const CURRENT_SCHEMA = 1;

/** 都相对库根。 */
export const LS_DIR = ".lifesystem";
export const VERSION_PATH = `${LS_DIR}/version.json`;
export const BASELINE_PATH = `${LS_DIR}/baseline.json`;
export const BACKUP_DIR = `${LS_DIR}/backups`;
export const CONFLICT_DIR = `${LS_DIR}/conflicts`;
/** 外部 AI 用的命令行：插件写（src/ai/cliCopy.ts），发布包也带一份 */
export const CLI_PATH = `${LS_DIR}/cli.mjs`;

export interface VersionInfo { version: string; schema: number; lang: string }

/** 升级范围内文件的原样快照（文本），和要恢复可执行权限的文件。 */
export interface Baseline { files: Record<string, string>; exec: string[] }

/** 读 version.json；没有或写坏了返回 null。 */
export function parseVersion(text: string | null): VersionInfo | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<VersionInfo>;
    if (typeof v.version !== "string" || typeof v.schema !== "number") return null;
    return { version: v.version, schema: v.schema, lang: typeof v.lang === "string" ? v.lang : "zh" };
  } catch {
    return null;
  }
}

/** X.Y.Z 比大小：a<b 为负，相等 0，a>b 为正。前面的 v 和后缀忽略。 */
export function cmpVersion(a: string, b: string): number {
  const n = (s: string) => s.replace(/^v/, "").split(/[.-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
  const x = n(a), y = n(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** 库结构和插件不一致：插件只读、不跑每日任务。没有版本记录的库（v1 之前的开发库）不拦。 */
export type SchemaLock = "newer" | "older";
export function schemaMismatch(v: VersionInfo | null): SchemaLock | null {
  if (!v) return null;
  return v.schema > CURRENT_SCHEMA ? "newer" : v.schema < CURRENT_SCHEMA ? "older" : null;
}

/** 计算字节数组的 SHA-256 十六进制摘要（浏览器与 Node 通用） */
export async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", data.slice());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
