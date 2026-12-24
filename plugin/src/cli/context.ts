// context 子命令：导出脱敏后的上下文包，直接贴进库外 AI 对话。只读，不写任何文件。
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildContextPack, type ContextKind } from "../contextPack";
import { logicalToday } from "../day";
import { MINE, TIDY } from "../paths";
import { diskRead, type ReadFile } from "./io";
import { relPath, walkFiles } from "./skillFiles";
import { insideVault } from "./skillMoves";

const KINDS = new Set<ContextKind>(["me", "topic", "experience", "project"]);
const USAGE = "context <me|topic|experience|project> [名字] [--vault <库>] [--today YYYY-MM-DD]";

function collectVaultMarkdown(vault: string): string[] {
  const paths: string[] = [];
  for (const area of [MINE, TIDY]) {
    const dir = join(vault, area);
    for (const full of walkFiles(dir, (name) => name.startsWith(".") || name === "待 AI")) {
      if (!full.endsWith(".md") || !insideVault(vault, full)) continue;
      paths.push(relPath(vault, full));
    }
  }
  return paths;
}

export function runContext(args: string[], readFile: ReadFile = diskRead): string | { text: string; code: number } {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      today: { type: "string" },
      vault: { type: "string", default: process.cwd() },
    },
  });
  if (positionals.length < 1 || positionals.length > 2) throw new Error(`用法：${USAGE}`);
  const kind = positionals[0] as ContextKind;
  if (!KINDS.has(kind)) throw new Error(`未知上下文包种类「${positionals[0]}」。用法：${USAGE}`);
  const name = positionals[1];
  if (kind === "me" && name !== undefined) throw new Error(`me 不接受名字参数。用法：${USAGE}`);
  const today = values.today ?? logicalToday();
  const given = resolve(values.vault ?? process.cwd());
  let real = given;
  try { real = realpathSync(given); } catch { /* 保持给定路径 */ }
  const paths = collectVaultMarkdown(real);
  const read = (rel: string) => {
    const full = join(real, rel);
    if (readFile === diskRead && !insideVault(real, full)) return null;
    return readFile(full);
  };
  const result = buildContextPack(
    { paths, read },
    kind,
    name,
    { today, vaultRoots: [given, real] },
  );
  return result.ok ? result.text : { text: result.error, code: 1 };
}
