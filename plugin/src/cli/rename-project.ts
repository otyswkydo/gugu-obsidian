import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { renameCaptureDestination } from "../modules/capture/capture";
import { renameInQueue } from "../modules/projects/queuefile";
import { renameProjectInTable } from "../modules/routines/table";
import { F, P, re } from "../paths";
import { commandArgs } from "./io";
import { planLinkEdits } from "./moveLinks";
import { moveTree, projectTree } from "./projectTree";
import { codePointOrder, fileStat, mdFiles, relPath } from "./skillFiles";
import { insideVault, vaultPath, type Edit } from "./skillMoves";

const INVALID_NAME = /[*"\\/<>:|?#^\[\]\x00-\x1f]/u;
const RESERVED_NAMES = new Set(["归档", "询问"]);
const FM_PATH_FIELD = /^(关于|来源|原请求)(\s*[:：])(.*)$/u;

type CountedEdit = Edit & { count: number };

function decodeUtf8(buf: Buffer): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
}

function updateEdit(
  edits: CountedEdit[],
  path: string,
  transform: (text: string) => [next: string, count: number],
): void {
  const existing = edits.find((e) => e.path === path);
  const original = existing?.original ?? readFileSync(path);
  const current = existing?.text ?? decodeUtf8(original);
  const [next, added] = transform(current);
  if (next === current) return;
  const delta = added || 1;
  if (existing) {
    existing.text = next;
    existing.count += delta;
  } else {
    edits.push({ path, original, text: next, count: delta });
  }
}

/** 替换 frontmatter 中 关于 / 来源 / 原请求 里的项目路径前缀（不碰同前缀的别的项目）。 */
function rewriteFrontmatterPaths(text: string, oldPrefix: string, newPrefix: string): [string, number] {
  const lines = text.split("\n");
  if (lines[0]?.replace(/\r$/, "").trim() !== "---") return [text, 0];
  const end = lines.findIndex((line, i) => i > 0 && line.replace(/\r$/, "").trim() === "---");
  if (end < 0) return [text, 0];
  const prefixRe = new RegExp(`${re(oldPrefix)}(?=/|(?=$|[\\s"'\\])）}】|,，。；;]))`, "gu");
  let count = 0;
  let inField = false;
  const replaceIn = (s: string) => s.replace(prefixRe, () => {
    count++;
    return newPrefix;
  });
  for (let i = 1; i < end; i++) {
    const cr = lines[i].endsWith("\r") ? "\r" : "";
    const body = cr ? lines[i].slice(0, -1) : lines[i];
    const field = FM_PATH_FIELD.exec(body);
    if (field) {
      inField = true;
      lines[i] = field[1] + field[2] + replaceIn(field[3]) + cr;
    } else if (inField && /^\s+/u.test(body)) {
      lines[i] = replaceIn(body) + cr;
    } else {
      inField = false;
    }
  }
  return count ? [lines.join("\n"), count] : [text, 0];
}

/** 项目.md 的第一个一级标题若正好等于旧名，则改成新名。 */
function renameProjectHeading(text: string, oldName: string, newName: string): [string, number] {
  const lines = text.split("\n");
  let start = 0;
  if (lines[0]?.replace(/\r$/, "").trim() === "---") {
    const end = lines.findIndex((line, i) => i > 0 && line.replace(/\r$/, "").trim() === "---");
    if (end > 0) start = end + 1;
  }
  for (let i = start; i < lines.length; i++) {
    const cr = lines[i].endsWith("\r") ? "\r" : "";
    const body = cr ? lines[i].slice(0, -1) : lines[i];
    const heading = /^(#[ \t]+)(.+?)([ \t]*)$/u.exec(body);
    if (!heading) continue;
    if (heading[2].trim() !== oldName) return [text, 0];
    lines[i] = `${heading[1]}${newName}${heading[3]}${cr}`;
    return [lines.join("\n"), 1];
  }
  return [text, 0];
}

function countDiffLines(before: string, after: string): number {
  const a = before.split("\n"), b = after.split("\n");
  let diff = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) diff++;
  }
  return diff;
}

export function runRenameProject(args: string[]): string {
  const { vault: root, positionals: [oldArg, newArg], values } = commandArgs(
    args, 2, { "dry-run": { type: "boolean" } },
    "rename-project <旧名> <新名> [--dry-run] [--vault <库>]",
  );

  const newName = newArg.trim();
  if (!newName || INVALID_NAME.test(newName) || newName.startsWith(".") || RESERVED_NAMES.has(newName)) {
    throw new Error(`新项目名含有 Obsidian 不允许的字符或不合法：${newArg}`);
  }

  const rawOld = oldArg.replace(/\/+$/u, "");
  const stripped = rawOld.startsWith(P.projects + "/") ? rawOld.slice(P.projects.length + 1) : rawOld;
  if (stripped === "归档" || stripped.startsWith("归档/")) {
    throw new Error(`项目已在归档里，不能改名：${oldArg}`);
  }
  if (!stripped || stripped.startsWith(".") || /[\\/:]/u.test(stripped) || stripped === "询问") {
    throw new Error(`找不到库内项目：${oldArg}`);
  }
  const oldName = stripped;

  const vault = realpathSync(root);
  const src = `${P.projects}/${oldName}`;
  const dest = `${P.projects}/${newName}`;
  const from = vaultPath(root, vault, src);
  const to = vaultPath(root, vault, dest);

  const fromStat = fileStat(from, false);
  if (!fromStat) {
    const archived = vaultPath(root, vault, `${P.projects}/归档/${oldName}`);
    if (insideVault(vault, archived) && fileStat(archived, false)?.isDirectory()) {
      throw new Error(`项目已在归档里，不能改名：${P.projects}/归档/${oldName}`);
    }
    throw new Error(`找不到库内项目：${src}`);
  }
  if (!insideVault(vault, from) || !fromStat.isDirectory() || realpathSync(from) !== from) {
    throw new Error(`找不到库内项目：${src}`);
  }
  if (oldName === newName) {
    throw new Error("新旧项目名相同，无需改动");
  }
  if (!insideVault(vault, to) || fileStat(dirname(to), false)?.isSymbolicLink()) {
    throw new Error(`目标须在库内：${dest}`);
  }
  if (fileStat(to, false)) {
    throw new Error(`目标已存在：${dest}`);
  }

  const tree = projectTree(from, to);
  const notes = new Set(mdFiles(vault));
  for (const [path] of tree.files) if (path.endsWith(".md")) notes.add(path);

  const edits: CountedEdit[] = planLinkEdits(vault, tree.files, [...notes]);

  for (const notePath of notes) {
    if (!fileStat(notePath, false)?.isFile()) continue;
    updateEdit(edits, notePath, (text) => rewriteFrontmatterPaths(text, src, dest));
  }

  const projectNote = join(from, "项目.md");
  if (fileStat(projectNote, false)?.isFile()) {
    updateEdit(edits, projectNote, (text) => renameProjectHeading(text, oldName, newName));
  }

  const queuePath = join(vault, F.queue);
  if (fileStat(queuePath, false)) {
    if (!insideVault(vault, queuePath) || !fileStat(queuePath, false)?.isFile()) {
      throw new Error(`排队表须为库内普通文件：${F.queue}`);
    }
    updateEdit(edits, queuePath, (text) => {
      const next = renameInQueue(text, oldName, newName);
      return [next, countDiffLines(text, next)];
    });
  }

  const inboxDir = join(vault, P.inbox);
  if (fileStat(inboxDir, false)?.isDirectory() && insideVault(vault, inboxDir)) {
    const entries = readdirSync(inboxDir, { withFileTypes: true }).sort((a, b) => codePointOrder(a.name, b.name));
    for (const entry of entries) {
      if (!entry.name.endsWith(".md") || entry.name.startsWith(".") || !entry.isFile()) continue;
      const notePath = join(inboxDir, entry.name);
      if (!insideVault(vault, notePath)) continue;
      updateEdit(edits, notePath, (text) => {
        const next = renameCaptureDestination(text, oldName, newName);
        return [next, next === text ? 0 : 1];
      });
    }
  }

  const routinePath = join(vault, F.routineTable);
  if (fileStat(routinePath, false)) {
    if (!insideVault(vault, routinePath) || !fileStat(routinePath, false)?.isFile()) {
      throw new Error(`例行表须为库内普通文件：${F.routineTable}`);
    }
    updateEdit(edits, routinePath, (text) => {
      const next = renameProjectInTable(text, oldName, newName);
      return [next, countDiffLines(text, next)];
    });
  }

  edits.sort((a, b) => codePointOrder(relPath(vault, a.path), relPath(vault, b.path)));

  const out = [
    `项目：${src}/ → ${dest}/`,
    ...edits.map(({ path, count }) => `更新 ${count} 处：${relPath(vault, path)}`),
  ];
  if (values["dry-run"]) {
    out.push("(dry-run，未做任何改动)");
  } else {
    moveTree(tree, edits);
    out.push("完成");
  }
  return out.join("\n");
}
