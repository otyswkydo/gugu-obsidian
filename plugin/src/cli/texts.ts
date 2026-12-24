// texts：把一组素材的文字拼成一份给 AI 读（归纳偏好、找共性时用）。图片、PDF、文档读同名识别文字 .txt，md、txt 直接读；
//   音视频这类没文字的跳过。超过字数上限就停在整份边上，末尾写下次从第几份接着读（--from）。
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { commandArgs, intOption } from "./io";
import { fileStat, pathOrder, readSkillText, relPath, walkFiles } from "./skillFiles";
import { ocrPath, wantsText } from "../attachment/naming";

const DEFAULT_MAX = 30000;

export function runTexts(args: string[]): string {
  const { vault, positionals: [dir], values } = commandArgs(args, 1, {
    max: { type: "string" }, from: { type: "string" },
  }, "texts <库内文件夹> [--max 字数] [--from 第几份]");
  const root = resolve(vault, dir);
  if (!root.startsWith(resolve(vault) + "/") || !fileStat(root)?.isDirectory()) throw new Error(`不是库里的文件夹：${dir}`);
  const max = values.max ? intOption(values.max, "--max") : DEFAULT_MAX;
  const from = values.from ? intOption(values.from, "--from") : 1;
  const all = [...walkFiles(root)].sort(pathOrder);
  const have = new Set(all);
  // 原件有同名 .txt 的，.txt 算原件的文字，不单独列
  const owned = new Set(all.filter(wantsText).map(ocrPath).filter((t) => have.has(t)));
  const items: { name: string; text: string }[] = [];
  for (const p of all) {
    if (owned.has(p) || /(^|\/)(清单|重复|索引)\.md$/u.test(relPath(root, p))) continue;
    const textFile = wantsText(p) ? ocrPath(p) : /\.(md|txt)$/iu.test(p) ? p : null;
    if (!textFile || !existsSync(textFile)) continue;
    const text = readSkillText(textFile, true).trim();
    if (text) items.push({ name: relPath(vault, p), text });
  }
  if (!items.length) return `${dir} 里没有读得到文字的素材`;
  const out: string[] = [];
  let used = 0, n = from - 1;
  for (; n < items.length; n++) {
    const block = `## ${n + 1}. ${items[n].name}\n${items[n].text}\n`;
    if (out.length && used + block.length > max) break;
    out.push(block);
    used += block.length;
  }
  const head = `共 ${items.length} 份有文字的素材，这里是第 ${from}–${n} 份`;
  const tail = n < items.length ? [`（还有 ${items.length - n} 份，下次加 --from ${n + 1}）`] : [];
  return [head, "", ...out, ...tail].join("\n");
}
