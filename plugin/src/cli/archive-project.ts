import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseFrontmatter, unquote } from "../frontmatter";
import { setQueueDoing } from "../modules/projects/queuefile";
import { F, P } from "../paths";
import { commandArgs } from "./io";
import { planLinkEdits } from "./moveLinks";
import { moveTree, projectTree } from "./projectTree";
import { fileStat, mdFiles } from "./skillFiles";
import { insideVault, vaultPath } from "./skillMoves";

export function runArchiveProject(args: string[]): string {
  const { vault: root, positionals: [project], values } = commandArgs(args, 1, { "dry-run": { type: "boolean" } },
    "archive-project <项目> [--dry-run] [--vault <库>]");
  const input = project.replace(/\/+$/u, "");
  const name = input.startsWith(P.projects + "/") ? input.slice(P.projects.length + 1) : input;
  if (!name || name.startsWith(".") || /[\\/:]/u.test(name) || ["归档", "询问"].includes(name)) throw new Error(`不是可归档的项目：${project}`);
  const vault = realpathSync(root);
  const src = `${P.projects}/${name}`, dest = `${P.projects}/归档/${name}`;
  const from = vaultPath(root, vault, src), to = vaultPath(root, vault, dest);
  if (!insideVault(vault, from) || !fileStat(from, false)?.isDirectory() || realpathSync(from) !== from) throw new Error(`找不到库内项目：${src}`);
  if (!insideVault(vault, to) || fileStat(dirname(to), false)?.isSymbolicLink()) throw new Error(`归档目录须在库内：${dest}`);
  if (fileStat(to, false)) throw new Error(`目标已存在：${dest}`);
  const projectNote = join(from, "项目.md");
  if (!fileStat(projectNote, false)?.isFile()) throw new Error(`找不到项目文件：${src}/项目.md`);
  const projectText = readFileSync(projectNote, "utf8");
  const status = unquote(parseFrontmatter(projectText).fm["状态"] ?? "");
  if (status !== "完成" && status !== "放弃") throw new Error(`${name} 的状态是 ${status || "未填写"}，先改成 完成 或 放弃 再归档`);

  const tree = projectTree(from, to);
  const notes = new Set(mdFiles(vault));
  for (const [path] of tree.files) if (path.endsWith(".md")) notes.add(path);
  const edits = planLinkEdits(vault, tree.files, [...notes]);
  const queue = join(vault, F.queue);
  if (fileStat(queue, false)) {
    if (!fileStat(queue, false)?.isFile()) throw new Error(`排队表须为库内普通文件：${F.queue}`);
    const edit = edits.find((e) => e.path === queue);
    const original = edit?.original ?? readFileSync(queue);
    const text = edit?.text ?? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(original);
    const next = setQueueDoing(text, name, "归档");
    if (edit) edit.text = next;
    else if (next !== text) edits.push({ path: queue, original, text: next, count: 0 });
  }
  if (!values["dry-run"]) {
    if (readFileSync(projectNote, "utf8") !== projectText) throw new Error(`笔记已变动：${src}/项目.md`);
    moveTree(tree, edits);
  }
  return `${values["dry-run"] ? "将归档" : "已归档"} ${src}/ → ${dest}/，改了 ${edits.reduce((n, e) => n + e.count, 0)} 处链接`;
}
