import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COMMANDS, type Output } from "./commands";
import { diskRead, diskWrite, type ReadFile, type WriteFile } from "./io";

const USAGE = [
  "用法：node .lifesystem/cli.mjs <子命令> [--vault <库>] [--today YYYY-MM-DD]",
  "默认当前目录是库，日期默认逻辑日。",
  ...Object.values(COMMANDS).map((c) => c.usage),
].join("\n");

const wantsHelp = (command: string, args: string[]) => ["--help", "-h"].includes(command) || args.includes("--help") || args.includes("-h");
const registered = (command: string) => (Object.prototype.hasOwnProperty.call(COMMANDS, command) ? COMMANDS[command] : undefined);

/** 分发：登记表里的子命令（commands.ts）。命令行入口和 run 共用 */
export function dispatch(argv: string[], readFile: ReadFile = diskRead, writeFile: WriteFile = diskWrite): Output | Promise<Output> {
  const [command, ...args] = argv;
  const sub = registered(command);
  if (sub && (sub.ownHelp || !wantsHelp(command, args))) return sub.run(args, readFile, writeFile);
  if (wantsHelp(command, args)) return USAGE;
  throw new Error(USAGE);
}

/** 同步跑一个子命令（测试和插件内用）；index、topics 这种异步的只能从命令行跑 */
export function run(argv: string[], readFile: ReadFile = diskRead, writeFile: WriteFile = diskWrite): string {
  const out = dispatch(argv, readFile, writeFile);
  if (out instanceof Promise) throw new Error(`${argv[0]} 只能从命令行跑`);
  return typeof out === "string" ? out : out.text;
}

export function isMain(argv1: string | undefined, metaUrl: string): boolean {
  if (!argv1) return false;
  try { return realpathSync(argv1) === realpathSync(fileURLToPath(metaUrl)); }
  catch { return false; }
}

if (isMain(process.argv[1], import.meta.url)) {
  const argv = process.argv.slice(2);
  try {
    const out = await dispatch(argv);
    const text = typeof out === "string" ? out : out.text;
    if (typeof out !== "string") process.exitCode = out.code;
    if (text || !registered(argv[0])?.quietEmpty) process.stdout.write(text + "\n");
  }
  catch (e) { process.stderr.write(`${e instanceof Error ? e.message : e}\n`); process.exitCode = 2; }
}
