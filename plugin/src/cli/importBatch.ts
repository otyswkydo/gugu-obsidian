// import 第 1 步：把 我的/收件箱/导入/ 里的原件整批移进 我的/资料/导入/<日期 来源>/，列出哪些能读、哪些还没有文字。
// 主页 AI 不能跑 ls、mv，一批成百上千个文件也不能逐个 move-attachment，所以这一步由脚本做。
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { MINE, P } from "../paths";
import { commandArgs } from "./io";
import { fileStat, pathOrder, relPath, walkFiles } from "./skillFiles";
import { batchName, diskPath, ignoredMaterial, moveBatch } from "../import/batch";
import { classify } from "../import/plan";
import { moveWithoutDuplicates, streamSha256 } from "../import/dedupe";

const LIST_LIMIT = 30;

export async function runImportBatch(args: string[]): Promise<string> {
  const { vault: root, today, positionals: [source], values } = commandArgs(args, 1, {
    "dry-run": { type: "boolean" },
  }, "import-batch <来源> [--dry-run] [--vault <库>]");
  const batch = batchName(today, source);
  const vault = fs.realpathSync(root), disk = { fs, path, base: vault };
  const inbox = diskPath(disk, P.importDir), target = diskPath(disk, batch);
  if (fileStat(target, false)) throw new Error(`已有这一批：${relPath(vault, target)}，换一个来源名或接着处理那一批`);

  // 隐藏文件和文件夹（.obsidian、.DS_Store）、系统文件不是材料，留在原处；导入文件夹自己的索引不动
  const files = [...walkFiles(inbox)].filter((p) => !ignoredMaterial(relPath(inbox, p))).sort(pathOrder);
  if (!files.length) return `${P.importDir}/ 里没有要导入的文件`;
  const dry = values["dry-run"];
  // 内容和 我的/ 下已有的、或以前导入过的完全相同：不进批次，移进 .trash，批次里写 重复.md
  const existing = [...walkFiles(diskPath(disk, MINE))].map(p => relPath(vault, p)).filter(p => !p.startsWith(P.importDir + "/"));
  const { batch: moved, keep, dups, maybe } = await moveWithoutDuplicates(disk, streamSha256(fs, crypto), files.map(p => relPath(vault, p)), existing, batch,
    keep => moveBatch(disk, batch, keep, dry ? "dry-run" : "exact"), dry);
  const dupLines = [
    ...(dups.length ? [`${dry ? "将跳过" : "已跳过"} ${dups.length} 个和库里内容完全相同的原件${dry ? "" : "（移进 .trash，详见批次里的 重复.md）"}`, ...list(dups.map(d => `${relPath(inbox, path.join(vault, d.path))} = ${d.same}`))] : []),
    ...(maybe.length ? [`可能导入过（同名，见 重复.md）：${maybe.length} 个`] : []),
  ];
  if (!moved) return [`${P.importDir}/ 里的文件都和库里已有的重复，没有建新批次`, ...dupLines].join("\n");
  const { readable, withText, noText, stored } = classify(keep.map(p => relPath(inbox, path.join(vault, p))));
  return [
    `${dry ? "将移动" : "已移动"} ${keep.length} 个文件到 ${relPath(vault, target)}/（子文件夹照原样保留）`,
    `直接能读的文字（md、txt 等）：${readable.length} 个；有同名 .txt 的原件：${withText.length} 个`,
    ...(noText.length ? [`还没有文字、这一批先不读的原件：${noText.length} 个`, ...list(noText)] : []),
    ...(stored.length ? [`只存原件、不读的（音视频用户要求才转写）：${stored.length} 个`, ...list(stored)] : []),
    ...dupLines,
  ].join("\n");
}

function list(items: string[]) {
  return [...items.slice(0, LIST_LIMIT).map((p) => `  - ${p}`), ...(items.length > LIST_LIMIT ? [`  - 还有 ${items.length - LIST_LIMIT} 个`] : [])];
}
