// ocr：外部 AI 对话里给图片、PDF、文档生成同名 .txt，和插件「本机识别」同一套（Mac 的 Vision、textutil），长截图分段识别。
//   已有同名 .txt 的跳过（--again 重新识别并覆盖）；同一文件夹里同名不同格式的原件会抢同一个 .txt，跳过并列出来。
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { execFile } from "node:child_process";
import { commandArgs } from "./io";
import { fileStat, pathOrder, relPath, walkFiles } from "./skillFiles";
import { insideVault, vaultPath } from "./skillMoves";
import { extOf, isImage, isPdf, ocrPath, TEXTUTIL_EXT } from "../attachment/naming";
import { pdfToText } from "../attachment/pdf";
import { visionRunner } from "../attachment/vision";

const PARALLEL = 3;

const exec = (cmd: string, args: string[], timeout = 300000) => new Promise<string | null>((resolve) =>
  execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, out) => resolve(err ? null : out)));

export async function runOcr(args: string[]): Promise<string> {
  const { vault: base, positionals: [target], values } = commandArgs(args, 1, { again: { type: "boolean" } },
    "ocr <库内文件或文件夹> [--again]");
  if (process.platform !== "darwin") throw new Error("识别文字只能在 Mac 上用；其他系统照导入技能的 references/转文字.md 读原件");
  // 文件夹可能是指向库外的符号链接：真实位置也要在库内才写
  const vault = fs.realpathSync(base), root = vaultPath(base, vault, target), stat = fileStat(root);
  if (root === vault || !stat || !insideVault(vault, root)) throw new Error(`不是库里的文件或文件夹：${target}`);
  const all = stat.isDirectory() ? [...walkFiles(root)].sort(pathOrder) : [root];
  const readable = (p: string) => isImage(p) || isPdf(p) || TEXTUTIL_EXT.includes(extOf(p));
  const owners = new Map<string, string[]>();
  for (const p of all.filter(readable)) owners.set(ocrPath(p), [...(owners.get(ocrPath(p)) ?? []), p]);
  const clash: string[] = [], todo: string[] = [];
  let had = 0;
  for (const [txt, list] of owners) {
    if (list.length > 1) clash.push(...list);
    else if (values.again || !fs.existsSync(txt)) todo.push(list[0]);
    else had++;
  }
  const vision = visionRunner({ fs, os, path, crypto, exec });
  const convert = async (p: string): Promise<string | null> => {
    if (isImage(p)) return vision([p]);
    if (isPdf(p)) {
      const pdf = await pdfToText(async (file, limit) => {
        const out = await vision(["--pdf", String(limit), file]);
        return out === null ? null : JSON.parse(out);
      }, p);
      return pdf?.text ?? null;
    }
    return exec("/usr/bin/textutil", ["-convert", "txt", "-stdout", p]);
  };
  const done: string[] = [], empty: string[] = [], failed: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, todo.length) }, async () => {
    while (next < todo.length) {
      const p = todo[next++], text = (await convert(p))?.trim();
      if (text === undefined) { failed.push(p); continue; }
      fs.writeFileSync(ocrPath(p), text ? text + "\n" : "");
      (text ? done : empty).push(p);
    }
  }));
  const list = (title: string, files: string[]) => files.length ? [`${title}（${files.length}）：`, ...files.sort(pathOrder).map((p) => `- ${relPath(vault, p)}`)] : [];
  return [
    `识别了 ${done.length} 份${had ? `，${had} 份已有文字没重做（要重做加 --again）` : ""}`,
    ...list("没有文字", empty), ...list("识别失败（缺 Xcode 命令行工具时先跑 xcode-select --install）", failed),
    ...list("同名不同格式，会抢同一个 .txt，先改名再识别", clash),
  ].join("\n");
}
