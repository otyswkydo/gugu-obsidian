// 外部 AI 用的命令行 .lifesystem/cli.mjs（只在电脑上写）。
// 构建时把 src/cli/stats.ts 打成的 cli.mjs 压缩后内嵌进 main.js（esbuild define __LIFESYSTEM_CLI__），
// 插件加载时和每次 AI 动作前对一遍：库里那份不一样（没有、AI 改过、旧版）就重写。插件自己从不执行它。
import { gunzipSync, strFromU8 } from "fflate";
import { CLI_PATH, LS_DIR, VERSION_PATH, parseVersion } from "../upgrade/version";

declare const __LIFESYSTEM_CLI__: string | undefined;

let cached: string | null | undefined;
/** main.js 里内嵌的 cli 全文；测试和没内嵌的构建是 null */
export function embeddedCli(): string | null {
  if (cached === undefined) {
    const gz = typeof __LIFESYSTEM_CLI__ === "string" ? __LIFESYSTEM_CLI__ : null;
    cached = gz ? strFromU8(gunzipSync(Uint8Array.from(atob(gz), (c) => c.charCodeAt(0)))) : null;
  }
  return cached;
}

type Fs = Pick<typeof import("fs"), "lstatSync" | "readFileSync" | "writeFileSync" | "mkdirSync" | "unlinkSync" | "renameSync">;

/** 库版本（.lifesystem/version.json）等于插件版本才写：回退后旧插件对旧版本照样写回，
 *  多台电脑插件版本不同时只有和库同版的那台写，不来回覆盖。没有版本记录的库（开发库）也写。
 *  .lifesystem 是符号链接就不写；cli.mjs 是符号链接先删链接。返回是否写了 */
export function writeCliIfStale(fs: Fs, path: typeof import("path"), base: string, cli: { text: string; version: string }): boolean {
  const dir = path.join(base, LS_DIR);
  const kind = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (kind && !kind.isDirectory()) return false;
  const read = (file: string) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };
  const vault = parseVersion(kind ? read(path.join(base, VERSION_PATH)) : null);
  if (vault && vault.version !== cli.version) return false;
  const file = path.join(base, CLI_PATH);
  const link = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  if (!link && read(file) === cli.text) return false;
  if (link) fs.unlinkSync(file);
  fs.mkdirSync(dir, { recursive: true });
  // 先写临时文件再改名：正在跑的 AI 不会读到写了一半的 cli。临时文件先删再独占新建（wx），预先放的符号链接不跟随
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.unlinkSync(tmp); } catch { /* 没有就算了 */ }
  fs.writeFileSync(tmp, cli.text, { encoding: "utf8", flag: "wx" });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 删不掉就留着，下次写之前还会先删 */ }
    throw e;
  }
  return true;
}

/** 插件加载时、每次 AI 动作前调用：有内嵌的 cli 就对一遍，出错只记日志 */
export function syncCli(node: { fs: Fs; path: typeof import("path") }, base: string, version: string): void {
  try {
    const text = embeddedCli();
    if (text && version) writeCliIfStale(node.fs, node.path, base, { text, version });
  } catch (e) {
    console.error("[咕咕] 写 .lifesystem/cli.mjs", e);
  }
}
