import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join, normalize, resolve, sep } from "node:path";
import { batchTextFiles } from "../import/plan";
import { batchRoot, inboxPrefix } from "../import/batch";
import { TextIndex } from "../import/textDup";
import { MINE } from "../paths";
import { commandArgs } from "./io";
import { insideVault, vaultPath } from "./skillMoves";
import { fileStat, pathOrder, readSkillText, relPath, splitLines, trimSpace, walkFiles } from "./skillFiles";

const BANK = "银行卡号";
const PATTERNS = [
  ["密码", /(密码|口令|password|passwd|pwd)[\p{White_Space}\x1c-\x1f]*[:：=]/iu],
  [BANK, /(?<!\p{Nd})(?:\p{Nd}[ -]?){15,18}\p{Nd}(?!\p{Nd})/u],
  ["身份证号", /(?<!\p{Nd})\p{Nd}{17}[\p{Nd}Xx](?!\p{Nd})/u],
  ["护照号", /(护照|passport)[\p{White_Space}\x1c-\x1f]*(号|no\.?|number)?[\p{White_Space}\x1c-\x1f]*[:：]?[\p{White_Space}\x1c-\x1f]*[A-Z]{1,2}\p{Nd}{6,8}/iu],
  ["密钥或令牌", /(sk-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|api[_-]?key[\p{White_Space}\x1c-\x1f]*[:：=])/iu],
  ["验证码或安全问题", /(安全问题|密保|security question|PIN[\p{White_Space}\x1c-\x1f]*[:：])/iu],
] as const;

function luhn(text: string): boolean {
  const digits = [...text.matchAll(/\p{Nd}/gu)].map(([c]) => {
    const code = c.codePointAt(0)!;
    let first = code;
    while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first--;
    return (code - first) % 10;
  }).reverse();
  return digits.reduce((sum, value, index) => sum + (index % 2 ? value * 2 - (value > 4 ? 9 : 0) : value), 0) % 10 === 0;
}

function* kinds(line: string) {
  for (const [kind, pattern] of PATTERNS) {
    const match = pattern.exec(line);
    if (match && (kind !== BANK || luhn(match[0]))) yield kind;
  }
}

export function runScanSecrets(args: string[]): string {
  const { vault, positionals: [dir] } = commandArgs(args, 1, {}, "scan-secrets <目录> [--vault <库>]");
  const root = resolve(vault, dir), out = [];
  for (const p of batchTextFiles([...walkFiles(root, () => false)].sort(pathOrder))) {
    let text: string;
    try { text = readSkillText(p, true); }
    catch { continue; }
    for (const [i, line] of splitLines(text).entries()) {
      for (const kind of kinds(line)) out.push(`${relPath(root, p)}:${i + 1}  疑似${kind}`);
    }
  }
  out.push(out.length ? `共 ${out.length} 处疑似敏感信息` : "没有发现疑似敏感信息");
  return out.join("\n");
}

const DATE = /^[\p{White_Space}\x1c-\x1f]*(\p{Nd}{4}[-/.年]\p{Nd}{1,2}[-/.月]\p{Nd}{1,2}日?)/u;
const HEAD = /^#{1,3}[\p{White_Space}\x1c-\x1f]+[^\p{White_Space}\x1c-\x1f]/u;
const RULE = /^[\p{White_Space}\x1c-\x1f]*(?:-{3,}|\*{3,})[\p{White_Space}\x1c-\x1f]*$/u;

function* blocks(text: string): Generator<[number, string[]]> {
  const source = splitLines(text);
  const end = source[0]?.trim() === "---" ? source.findIndex((line, i) => i > 0 && line.trim() === "---") : -1;
  let start = end + 1, lines: string[] = [], hasText = false;
  for (let i = start; i < source.length; i++) {
    const line = source[i];
    const rule = RULE.test(line);
    if ((DATE.test(line) || HEAD.test(line) || rule) && hasText) {
      yield [start + 1, lines];
      start = i;
      lines = [];
      hasText = false;
    }
    if (rule) { start = i + 1; lines = []; }
    else {
      lines.push(line);
      if (trimSpace(line)) hasText = true;
    }
  }
  if (hasText) yield [start + 1, lines];
}

/** 文字重合到这个比例就当成以前导入过，去处直接写跳过；到 LOOK 只在输出里提示 AI 对照 */
const SAME = 0.9, LOOK = 0.5;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;

/** 库里 我的/ 下已有的笔记和识别文字（不含这一批和导入收件箱），拿来按文字查重 */
function existingTexts(vault: string, batch: string): TextIndex {
  const index = new TextIndex(), inbox = join(vault, inboxPrefix);
  for (const p of walkFiles(join(vault, MINE))) {
    if (!/\.(md|txt)$/iu.test(p) || p.startsWith(batch + sep) || p.startsWith(inbox)) continue;
    if ((fileStat(p)?.size ?? 0) > MAX_INDEX_BYTES) continue;
    try { index.add(relPath(vault, p), readSkillText(p, true)); } catch { /* 读不了就不比 */ }
  }
  return index;
}

export function runSplitNotes(args: string[]): string {
  const { vault: base, positionals: [dir] } = commandArgs(args, 1, {}, "split-notes <目录> [--vault <库>]");
  const vault = realpathSync(base), root = vaultPath(base, vault, dir);
  if (!insideVault(vault, root)) throw new Error(`不是库里的文件夹：${dir}`);
  const out = join(root, "清单.md");
  const label = join(normalize(dir), "清单.md");
  const existsMessage = `已有 ${label}，不覆盖`;
  if (existsSync(out)) throw new Error(existsMessage);
  // 延续清单原有顺序：先列 Markdown 笔记，再按路径列其余文字。
  // 重复.md 是导入查重写的说明，不是材料
  const files = batchTextFiles([...walkFiles(root, () => false)].filter((p) => p !== join(root, "重复.md"))).sort((a, b) =>
    Number(/\.md$/iu.test(b)) - Number(/\.md$/iu.test(a)) || pathOrder(a, b));
  const rows: string[] = [], near: string[] = [];
  const index = existingTexts(vault, root);
  // 重合一样多时，指向笔记比指向以前批次里的原文好找
  const notRaw = (file: string) => !file.startsWith(batchRoot + "/");
  for (const path of files) {
    const text = readSkillText(path, true);
    for (const [start, lines] of blocks(text)) {
      const body = trimSpace(lines.join("\n"));
      if (!body) continue;
      const first = lines.find(trimSpace)!;
      const secret = lines.flatMap((line, i) => kinds(line).next().done ? [] : [start + i]);
      const preview = !secret.length ? [...trimSpace(first)].slice(0, 40).join("").replace(/\|/g, "｜") : "（含疑似敏感信息，已隐去）";
      const same = index.best(body, notRaw);
      const n = rows.length + 1, pct = same && Math.round(same.ratio * 100);
      if (same && same.ratio >= LOOK && same.ratio < SAME) near.push(`- 第 ${n} 块和 ${same.file} 重合 ${pct}%`);
      const note = [secret.length ? `敏感行 ${secret.join("、")} 不搬` : "",
        same && same.ratio >= SAME ? `跳过（AI 判断：以前导入过，文字和 ${same.file.replace(/\|/g, "｜")} 重合 ${pct}%）` : ""].filter(Boolean).join("；");
      rows.push(`| ${n} | \x60${relPath(root, path)}\x60:${start}–${start + lines.length - 1} | ${preview} | ${[...body].length} | ${note} |`);
    }
  }
  const head = "---\n类型: 导入清单\n摘要: 这一批导入材料拆成的每一块和它的去处\n---\n# 导入清单\n\n| 编号 | 出处 | 开头 | 字数 | 去处 |\n|---|---|---|---|---|\n";
  try { writeFileSync(out, head + rows.join("\n") + "\n", { flag: "wx" }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(existsMessage);
    throw error;
  }
  const skipped = rows.filter((r) => r.includes("跳过（AI 判断：以前导入过，")).length;
  return [`拆成 ${rows.length} 块，写入 ${label}`,
    ...(skipped ? [`其中 ${skipped} 块和库里已有的文字重合 90% 以上，去处已写「跳过」`] : []),
    ...(near.length ? ["下面这些块和库里已有的文字部分重合，定去处时先对照那一份：", ...near] : [])].join("\n");
}
