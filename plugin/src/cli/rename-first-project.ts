// 一次性改名（v0.45.1 随 ADR-0007 八步开始弹窗引入，不属于 ADR-0002 的 v0 旧库迁移）：旧库里开始弹窗第 5 步叫「快速开始」，现在叫「第一个项目」。
// 插件和技能照样认旧写法，这条命令只是把库里存下的改成新名字：
//   现状.md「## 开始」清单那一行；项目.md 的 来源: 快速开始 → 来源: 开始；
//   整理/23 项目/询问/（含 归档/）里「… 快速开始[ 第N轮].md」改名、标题和原请求跟着改，库里指向它们的链接一起改。
// 改之前把要动的文件原样复制到 .lifesystem/backups/<时间>-rename-first-project/，改动一次做完，中途出错全部退回。
// 退役条件：下个库结构大版本升级（ADR-0006，CURRENT_SCHEMA > 1）或确认已无 v0.45.0 及更早库残留「快速开始」文件后，连同 LEGACY_FIRST 读取兼容一并删除。
import { copyFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { F, P } from "../paths";
import { BACKUP_DIR } from "../upgrade/version";
import { FIRST_PROJECT, FIRST_SOURCE, LEGACY_FIRST } from "../modules/projects/planAsk";
import { commandArgs } from "./io";
import { planLinkEdits } from "./moveLinks";
import { fileStat, mdFiles, relPath } from "./skillFiles";
import { applyMoves, type Edit, type Move } from "./skillMoves";

const USAGE = "rename-first-project [--dry-run] [--vault <库>]";
const ASK_NAME = /^(.* )快速开始((?: 第\d+轮)?(?:-\d+)?\.md)$/u;
const decode = (buf: Buffer) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);

/** 只改「## 开始」一节里写着「快速开始」的那一行 */
export function renameStartItem(text: string): string {
  return text.replace(/(^##[ \t]*开始[ \t]*\r?\n)((?:(?!^##[ \t])[^\n]*\n?)*)/mu, (_, head: string, body: string) =>
    head + body.replace(/^([ \t]*[-*][ \t]*(?:\[.\][ \t]*)?)快速开始/mu, `$1${FIRST_PROJECT}`));
}

/** frontmatter 里 来源: 快速开始 → 来源: 开始（只认整值，不碰别的来源） */
export function renameSource(text: string): string {
  const fm = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u.exec(text);
  if (!fm) return text;
  const next = fm[0].replace(/^(来源[ \t]*[:：][ \t]*)(["']?)快速开始\2([ \t]*)$/mu, `$1$2${FIRST_SOURCE}$2$3`);
  return next + text.slice(fm[0].length);
}

/** 询问文件：原请求里的「快速开始」、一级标题「# 快速开始」 */
export function renameAskText(text: string): string {
  return text
    .replace(/^(原请求[ \t]*[:：].*)$/mu, (line) => line.split(`「${LEGACY_FIRST}」`).join(`「${FIRST_PROJECT}」`))
    .replace(/^#[ \t]+快速开始[ \t]*$/mu, `# ${FIRST_PROJECT}`);
}

export function runRenameFirstProject(args: string[]): string {
  const { vault: root, values } = commandArgs(args, 0, { "dry-run": { type: "boolean" } }, USAGE);
  const vault = realpathSync(root);
  const notes = mdFiles(vault);
  const edits: (Edit & { count: number })[] = [];
  const edit = (path: string, fn: (text: string) => string) => {
    const hit = edits.find((e) => e.path === path);
    const original = hit?.original ?? readFileSync(path);
    const cur = hit?.text ?? decode(original);
    const next = fn(cur);
    if (next === cur) return;
    if (hit) { hit.text = next; hit.count++; } else edits.push({ path, original, text: next, count: 1 });
  };

  // 询问文件改名：首轮和后续轮、待答和归档
  const askDirs = [`${P.projects}/询问`, `${P.projects}/询问/归档`].map((d) => join(vault, d));
  const moves: Move[] = [];
  for (const path of notes) {
    if (!askDirs.includes(dirname(path))) continue;
    const m = ASK_NAME.exec(basename(path));
    if (!m) continue;
    const to = join(dirname(path), `${m[1]}${FIRST_PROJECT}${m[2]}`);
    if (fileStat(to, false)) throw new Error(`目标已存在：${relPath(vault, to)}`);
    moves.push([path, to]);
  }
  // 先改链接（基于原文件），再在同一份草稿上改正文
  for (const e of planLinkEdits(vault, moves, notes, "unique")) edits.push(e);

  const status = join(vault, F.status);
  if (fileStat(status, false)?.isFile()) edit(status, renameStartItem);
  for (const path of notes) {
    const rel = relPath(vault, path);
    if (!rel.startsWith(P.projects + "/")) continue;
    if (basename(path) === "项目.md") edit(path, renameSource);
    if (rel.includes("/询问/")) edit(path, renameAskText);
  }

  const out = [
    ...moves.map(([from, to]) => `改名：${relPath(vault, from)} → ${relPath(vault, to)}`),
    ...edits.map(({ path, count }) => `更新 ${count} 处：${relPath(vault, path)}`),
  ];
  if (!out.length) return "库里没有「快速开始」要改";
  if (values["dry-run"]) return [...out, "(dry-run，未做任何改动)"].join("\n");

  const backup = join(vault, BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}-rename-first-project`);
  for (const path of new Set([...edits.map((e) => e.path), ...moves.map(([from]) => from)])) {
    const dest = join(backup, relPath(vault, path));
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(path, dest);
  }
  applyMoves(moves, edits);
  return [...out, `备份：${relPath(vault, backup)}`, "完成"].join("\n");
}
