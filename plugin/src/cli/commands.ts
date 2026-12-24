// .lifesystem/cli.mjs 的子命令登记表。加子命令：写好 run 函数，在下面加一行（用法也写在这里），stats.ts 不用动。
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";
import { resolveVaultFile } from "../vaultPath";
import { commandArgs, diskRead, type ReadFile, type WriteFile } from "./io";
import { checkFiles } from "./validate";
import { knowledgeBatchOutput, lintOutput } from "./lint";
import { portraitOutput } from "./portrait";
import { routinesOutput, flowOutput, cardFlowOutput, loadOutput, reviewOutput } from "./review";
import { runArchiveProject } from "./archive-project";
import { runAudit } from "./audit";
import { runScanSecrets, runSplitNotes } from "./importTools";
import { runIndex, runTopics } from "./index";
import { runLinkSkills } from "./link-skills";
import { runMoveAttachment } from "./move-attachment";
import { runImportBatch } from "./importBatch";
import { runTexts } from "./texts";
import { runOcr } from "./ocr";
import { runImportCleanup } from "./import-cleanup";
import { runImportDelete } from "./import-delete";
import { runRelated, runSearch } from "./related";
import { runRenameNote } from "./rename-note";
import { runTrash } from "./trash";
import { runRenameProject } from "./rename-project";
import { runRenameFirstProject } from "./rename-first-project";
import { runScales } from "./scales";
import { runContext } from "./context";

/** 输出文字；要带退出码的（如 index --check 有过期时是 1）给 { text, code } */
export type Output = string | { text: string; code: number };

interface Command {
  run: (args: string[], readFile: ReadFile, writeFile: WriteFile) => Output | Promise<Output>;
  usage: string;
  /** 自己处理 --help（否则带 --help 时打总用法） */
  ownHelp?: true;
  /** 结果为空时什么都不打（related 没有候选） */
  quietEmpty?: true;
}

const nodeFs = { realpathSync, statSync };
const nodePath = { join, relative, isAbsolute, sep };

/** 库内路径的真实位置：只认实际位于库内的普通文件，穿过指向库外的符号链接的是 null。 */
function validationPath(root: string, readFile: ReadFile): (rel: string) => string | null {
  if (readFile !== diskRead) return (rel) => join(root, rel);
  const base = realpathSync(root);
  return (rel) => {
    try {
      return resolveVaultFile(base, rel, nodeFs, nodePath);
    } catch {
      return null;
    }
  };
}

function runValidate(args: string[], readFile: ReadFile, writeFile: WriteFile): string {
  const { vault, values: { fix, json }, tokens } = commandArgs(args, 0, {
    file: { type: "string", multiple: true }, files: { type: "string", multiple: true },
    fix: { type: "boolean" }, json: { type: "boolean" },
  }, "validate --file <路径>");
  const files = tokens.flatMap((token) => {
    if (token.kind !== "option" || !token.value) return [];
    if (token.name === "file") return [token.value];
    return token.name === "files" ? token.value.split(",").map((p) => p.trim()).filter(Boolean) : [];
  });
  if (!files.length) throw new Error("请用 --files 或 --file 指定要检查的文件");
  const { issues, fixed, notes } = checkFiles(files, { locate: validationPath(vault, readFile), read: readFile, write: writeFile }, !!fix);
  return json ? JSON.stringify({ issues, ...(fix && { fixed }), ...(notes.length && { notes }) }) :
    [...fixed.map(({ path, reason }) => `- 已改好 ${path}：${reason}`), ...notes.map(({ path, reason }) => `- 提示 ${path}：${reason}`), ...issues.map(({ path, reason }) => `- ${path}：${reason}`)].join("\n") || "没发现格式问题";
}

/** 统计命令按库内相对路径读取文件。 */
function reportCommand<T extends ParseArgsOptionsConfig>(
  usage: string, options: T,
  output: (root: string, read: ReadFile, today: string, values: ReturnType<typeof commandArgs<T>>["values"]) => string,
): Command {
  return { usage, run(args, readFile) {
    const { vault, today, values } = commandArgs(args, 0, options, usage);
    return output(vault, (rel) => readFile(join(vault, rel)), today, values);
  } };
}

export const COMMANDS: Record<string, Command> = {
  routines: reportCommand("routines [--days N]", { days: { type: "string" } },
    (root, read, today, opts) => routinesOutput(root, read, today, Number(opts.days ?? "7"))),
  flow: reportCommand("flow", {}, (root, read, today) => flowOutput(root, read, today) || "没有带步骤的流程"),
  "card-flow": reportCommand("card-flow --flow <流程名> --card <题目>", { flow: { type: "string" }, card: { type: "string" } },
    (_, read, today, opts) => {
      if (!opts.flow || !opts.card) throw new Error("card-flow 需要 --flow 和 --card");
      return cardFlowOutput(read, opts.flow, opts.card, today);
    }),
  lint: reportCommand("lint", {}, lintOutput),
  "knowledge-batch": reportCommand("knowledge-batch --folder <文件夹>", { folder: { type: "string" } },
    (root, read, _today, opts) => knowledgeBatchOutput(root, read, opts.folder ?? "")),
  load: reportCommand("load", {}, loadOutput),
  portrait: reportCommand("portrait [--topic <词>]", { topic: { type: "string" } },
    (_root, read, _today, opts) => portraitOutput(read, opts.topic)),
  review: reportCommand("review [--today YYYY-MM-DD] [--quarter YYYY-Qn] [--week YYYY-Www]", { quarter: { type: "string" }, week: { type: "string" } },
    (root, read, today, opts) => reviewOutput(root, read, today, opts.quarter, opts.week)),
  validate: { run: runValidate, usage: "validate --file <路径> 或 --files <a.md,b.md> [--fix] [--json]" },
  index: { run: runIndex, usage: "index [--vault <库>] [--check]", ownHelp: true },
  topics: { run: runTopics, usage: "topics [--vault <库>]", ownHelp: true },
  scales: { run: runScales, usage: "scales make|score（用 --help 查看参数）", ownHelp: true },
  "move-attachment": { run: runMoveAttachment, usage: "move-attachment <原件> <目标> [--dry-run]" },
  "archive-project": { run: runArchiveProject, usage: "archive-project <项目> [--dry-run] [--vault <库>]" },
  "rename-project": { run: runRenameProject, usage: "rename-project <旧名> <新名> [--dry-run]" },
  "rename-first-project": { run: runRenameFirstProject, usage: "rename-first-project [--dry-run]（旧库：把「快速开始」改成「第一个项目」，先备份）" },
  "rename-note": { run: runRenameNote, usage: "rename-note <笔记> <新名> [--to <目录>] [--dry-run]" },
  trash: { run: runTrash, usage: "trash <笔记> [更多笔记…]（收件箱里的笔记、想法卡、空笔记移进 .trash/）" },
  related: { run: runRelated, usage: "related <笔记> [--top N]", quietEmpty: true },
  search: { run: runSearch, usage: "search \"<关键词 …>\" [--dir <库内目录>] [--archived] [--top N]", quietEmpty: true },
  audit: { run: runAudit, usage: "audit [--scope <目录>] [--limit N] [--changed <路径>] [--all] [--links]" },
  "import-batch": { run: runImportBatch, usage: "import-batch <来源> [--dry-run]" },
  "import-cleanup": { run: runImportCleanup, usage: "import-cleanup <批次> [--dry-run | --keep]" },
  "import-delete": { run: runImportDelete, usage: "import-delete <批次> [没拆出块的原件…] [--dry-run]（导入题里选了删除的原件移进 .trash/）" },
  "scan-secrets": { run: runScanSecrets, usage: "scan-secrets <目录>" },
  "split-notes": { run: runSplitNotes, usage: "split-notes <目录>" },
  ocr: { run: runOcr, usage: "ocr <库内文件或文件夹> [--again]（只在 Mac 上）" },
  texts: { run: runTexts, usage: "texts <库内文件夹> [--max 字数] [--from 第几份]" },
  "link-skills": { run: runLinkSkills, usage: "link-skills" },
  context: { run: runContext, usage: "context <me|topic|experience|project> [名字]" },
};
