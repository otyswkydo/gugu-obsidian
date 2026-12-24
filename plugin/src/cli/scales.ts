import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { commandArgs } from "./io";
import { makeScale, scoreScale } from "../scales";
import { insideVault } from "./skillMoves";

const MAKE = "node .lifesystem/cli.mjs scales make [--vault <库>] [--date YYYY-MM-DD] [--set 画像|季度]";
const SCORE = "node .lifesystem/cli.mjs scales score --file <询问文件>";

export function runScales([command, ...args]: string[]): string {
  const help = { type: "boolean", short: "h" } as const;
  if (command === "--help" || command === "-h") return `用法：\n  ${MAKE}\n  ${SCORE}`;
  if (command === "score") {
    const { vault, values } = commandArgs(args, 0, { file: { type: "string" }, help }, SCORE);
    if (values.help) return `用法：${SCORE}`;
    if (!values.file) throw new Error("缺少 --file");
    return scoreScale(readFileSync(resolve(vault, values.file), "utf8")).text;
  }
  if (command !== "make") throw new Error("scales 需要指定 make 或 score");
  const { vault: root, values, today } = commandArgs(args, 0, { date: { type: "string" }, set: { type: "string" }, help }, MAKE);
  if (values.help) return `用法：${MAKE}`;
  const date = values.date ?? today;
  const parsed = new Date(date + "T00:00:00.000Z");
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(date) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error("--date 请用有效的 YYYY-MM-DD");
  }
  const survey = makeScale(date, values.set);
  const vault = realpathSync(root);
  const file = join(vault, survey.file);
  // 询问文件夹可能是指向库外的符号链接：先确认真实位置在库内再建目录、写文件
  if (!insideVault(vault, file)) throw new Error(`问卷须写在库内：${survey.file}`);
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, survey.text, { flag: "wx" });
    return `已生成： ${survey.name}`;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return `已存在，跳过： ${survey.name}`;
  }
}
