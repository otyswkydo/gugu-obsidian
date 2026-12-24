import { extOf, NOT_ORIGINAL, ocrPath } from "../attachment/naming";
import { P, SYS, TIDY } from "../paths";
import { SKIP, entries, nameOrder, statEntry, type ScanIO } from "./scan";

const INDEX = "索引.md";
const MARK = "<!-- 以下由脚本生成，不要手改 -->";
/** 单模块索引最多保留的普通条目数；超出时按修改时间保留最新的 */
export const MAX_MODULE_ITEMS = 200;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const trim = (s: string) => s.replace(/^[\p{White_Space}\u001c-\u001f]+|[\p{White_Space}\u001c-\u001f]+$/gu, "");
const decodeUtf8 = (bytes: Uint8Array) =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes).replace(/\r\n?/g, "\n");

/** 索引里一行的说明：摘要；经历前面加 时间（文件名只有开始月份，AI 要靠它看出哪段还在做） */
function description(text: string, withTime = false) {
  const lines = text.split("\n", 61);
  if (trim(lines[0]) !== "---") return "";
  const fm = new Map<string, string>();
  for (const line of lines.slice(1)) {
    if (trim(line) === "---") break;
    const match = /^([^\p{White_Space}\u001c-\u001f:#][^:]*):(.*)$/su.exec(line);
    if (match) fm.set(trim(match[1]), trim(match[2]).replace(/^"+|"+$/g, ""));
  }
  const desc = fm.get("摘要") || [fm.get("类型"), fm.get("状态")].filter(Boolean).join(" · ");
  return withTime && fm.get("时间") ? [fm.get("时间"), desc].filter(Boolean).join(" · ") : desc;
}

function indexHead(name: string, old: string | null) {
  if (old !== null) {
    const lines = old.split("\n");
    let fence = false;
    for (let i = 0; i < lines.length; i++) {
      const line = trim(lines[i]);
      if (line.startsWith("```")) fence = !fence;
      else if (!fence && line === MARK) return lines.slice(0, i).join("\n").replace(/\n+$/, "") + "\n";
    }
    if (trim(old)) return old.replace(/\n+$/, "") + "\n";
  }
  return `---\n类型: 索引\n---\n# ${name} · 索引\n\n（用途、文件格式写在这里，脚本会保留这一段。）\n`;
}

const daily = /^\p{Nd}{4}-\p{Nd}{2}-\p{Nd}{2}\.md$/u;
const weekly = /^\p{Nd}{4}-W\p{Nd}{2}\.md$/u;
const monthly = /^\p{Nd}{4}-\p{Nd}{2}\.md$/u;

function timeRule(module: string, dir: string, name: string): [string, number] | null {
  if (module === nameOf(P.diary) && daily.test(name)) return ["", 14];
  if (module === nameOf(P.schedule) && !dir && weekly.test(name)) return ["", 2];
  if (module === nameOf(P.review) && dir === "周报" && weekly.test(name)) return [dir, 4];
  if (module === nameOf(P.review) && dir === nameOf(P.journalDir) && monthly.test(name)) return [dir, 2];
  if (module === nameOf(P.routines) && [nameOf(P.routineRecords), nameOf(P.checkin)].includes(dir) && monthly.test(name)) return [dir, 2];
  if (module === nameOf(P.checkin) && !dir && monthly.test(name)) return ["", 2];
  return null;
}

type Note = { name: string; rel?: string; line: string; mtime: bigint; count?: number };
interface Folder {
  path: string;
  notes: Note[];
  other: number;
  children: Folder[];
  skipped: { path: string; count: number }[];
  markdown: number;
}

const IMPORT_DIR = "导入";
const EXTRA_DIRS = [
  P.inbox, P.importDir, P.diary, P.ideas, P.ideas + "/摘抄", P.notes, P.works, P.qa,
  P.qaCards, P.qaOpenq, P.materials, P.attachments, P.checkin, P.topics, SYS,
];

type DirEntry = { name: string; isDirectory(): boolean; isFile(): boolean };

/** 过滤资料目录里的条目：跳过隐藏文件、索引和已有同名原件的识别稿 .txt */
function filterMaterialItems<T extends DirEntry>(rawItems: T[]): T[] {
  const items = rawItems.filter((e) => !e.name.startsWith("."));
  const paired = new Set(items.filter((e) => e.isFile() && !NOT_ORIGINAL.includes(extOf(e.name))).map((e) => ocrPath(e.name)));
  return items.filter((e) => e.isDirectory() || (e.isFile() && e.name !== INDEX && (extOf(e.name) !== "txt" || !paired.has(ocrPath(e.name)))));
}

const isModuleDir = (entry: DirEntry, modern: boolean) =>
  entry.isDirectory() && (/^\p{Nd}{2} /u.test(entry.name) || (modern && entry.name === nameOf(P.aiRequests)));

const isTopLevelTidy = (dir: string) => dir.startsWith(TIDY + "/") && !dir.slice(TIDY.length + 1).includes("/");

function materialDirNote(path: string, name: string, rel: string, count: number, files: string[]): Note {
  const names = files.slice(0, 8).join("、");
  return {
    name, rel, count, mtime: 0n,
    line: `- [${path}/](<${path}/>)：${count} 个文件` + (names ? "，" + names + (count > 8 ? ` 等 ${count} 个` : "") : ""),
  };
}

function shouldSkipFlowFile(module: string, dir: string, name: string): boolean {
  if (module !== P.flows || !dir) return false;
  const [, folder, ...nested] = dir.split("/");
  return folder !== "参考" && (nested.length > 0 || name !== (folder ? `${folder}.md` : "流程.md"));
}

function mdNoteEntry(module: string, path: string, name: string, rel: string, desc: string, mtime: bigint): Note {
  const label = module === P.materials && dirHasParent(path) ? `[[${rel}|${path}]]` : "`" + path + "`";
  return { name, rel, mtime, line: "- " + label + (desc ? " — " + desc : "") };
}
const dirHasParent = (path: string) => path.includes("/");

async function countSkipped(io: ScanIO, dir: string): Promise<{ count: number; markdown: number }> {
  let count = 0, markdown = 0;
  for (const entry of await entries(io, dir)) {
    if (entry.isDirectory()) {
      const sub = await countSkipped(io, dir + "/" + entry.name);
      count += sub.count;
      if (!entry.name.startsWith(".")) markdown += sub.markdown;
    } else if (entry.isFile() && !entry.name.startsWith(".")) {
      count++;
      if (entry.name.endsWith(".md") && entry.name !== INDEX) markdown++;
    }
  }
  return { count, markdown };
}

/** 每个目录里，识别稿随同名原件计一次；独立文本也算一份资料。 */
async function materialEntries(io: ScanIO, dir: string) {
  return filterMaterialItems(await entries(io, P.materials + (dir ? "/" + dir : "")));
}

async function materialFiles(io: ScanIO, dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const item of await materialEntries(io, dir)) {
    if (item.isDirectory()) files.push(...await materialFiles(io, dir + "/" + item.name));
    else files.push(item.name);
  }
  return files;
}

const compactRecent = (name: string) => [nameOf(P.cards), nameOf(P.experience)].includes(name);

async function scanFolder(io: ScanIO, module: string, dir: string): Promise<Folder> {
  const at = dir ? module + "/" + dir : module;
  const result: Folder = { path: dir, notes: [], other: 0, children: [], skipped: [], markdown: 0 };
  for (const item of module === P.materials ? await materialEntries(io, dir) : await entries(io, at)) {
    const name = item.name, path = dir ? dir + "/" + name : name;
    if (name.startsWith(".")) continue;
    const rel = module + "/" + path;
    if (item.isDirectory()) {
      if (module === P.materials && dir && dir !== IMPORT_DIR) {
        const inquiry = dir === "询问附件";
        const files = inquiry ? [] : await materialFiles(io, path);
        const count = inquiry ? (await countSkipped(io, rel)).count : files.length;
        result.notes.push(materialDirNote(path, name, rel, count, files));
      } else if (SKIP.has(name) || (module === P.materials && dir === IMPORT_DIR)) {
        const counts = await countSkipped(io, rel);
        result.skipped.push({ path, ...counts });
        result.markdown += counts.markdown;
      } else {
        const sub = await scanFolder(io, module, path);
        result.children.push(sub);
        result.markdown += sub.markdown;
      }
    } else if (item.isFile() && (name !== INDEX || (module === P.flows && dir))) {
      if (!name.endsWith(".md")) {
        if (module === P.materials) result.notes.push({ name, rel, mtime: 0n, line: `- [[${rel}|${path}]]` });
        else result.other++;
        continue;
      }
      result.markdown++;
      if (shouldSkipFlowFile(module, dir, name)) continue;
      const absolute = io.path.join(io.base, rel);
      let desc = "";
      try {
        desc = description(decodeUtf8(await io.fs.promises.readFile(absolute)), module === P.experience);
      } catch { /* 和旧索引一样，读不出属性时只列文件名。 */ }
      const mtime = compactRecent(nameOf(module)) ? (await io.fs.promises.stat(absolute, { bigint: true })).mtimeNs : 0n;
      result.notes.push(mdNoteEntry(module, path, name, rel, desc, mtime));
    }
  }
  return result;
}

const newestFirst = (a: Note, b: Note) => (a.mtime === b.mtime ? nameOrder(b, a) : a.mtime > b.mtime ? -1 : 1);

function collectNotes(tree: Folder): Note[] {
  const out: Note[] = [...tree.notes];
  for (const sub of tree.children) out.push(...collectNotes(sub));
  return out;
}

async function ensureMtimes(io: ScanIO, tree: Folder, limit: number) {
  const all = collectNotes(tree);
  if (all.length <= limit) return;
  for (const note of all) {
    if (note.mtime !== 0n || !note.rel) continue;
    try {
      note.mtime = (await io.fs.promises.stat(io.path.join(io.base, note.rel), { bigint: true })).mtimeNs;
    } catch { /* 读不到 mtime 时按文件名回退 */ }
  }
}

function listing(tree: Folder, module: string, compact: boolean, maxItems = MAX_MODULE_ITEMS) {
  const summaryLines: string[] = [];
  const regularNotes: Note[] = [];
  const lines: string[] = [], recent: Note[] = [];
  const timed = new Map<string, { limit: number; notes: Note[] }>();
  let count = 0, other = 0;
  function walk(dir: Folder) {
    const summaries = dir.skipped.filter(item => item.count).map(item => ({
      name: nameOf(item.path), line: item.path.startsWith(IMPORT_DIR + "/")
        ? `- \`${item.path}/\`：导入原件 ${item.count} 个文件，默认不读；每份去了哪见 \`${item.path}/清单.md\``
        : `- \`${item.path}/\`：${item.count} 个文件，默认不读`,
    }));
    const children = dir.children.filter(sub => {
      if (!compact || !["主题", "询问"].includes(nameOf(sub.path))) return true;
      count += sub.markdown;
      if (sub.markdown) summaries.push({ name: nameOf(sub.path), line: `- \`${sub.path}/\`：${sub.markdown} 篇` });
      return false;
    });
    for (const item of summaries.sort(nameOrder)) {
      lines.push(item.line);
      summaryLines.push(item.line);
    }
    other += dir.other;
    count += dir.notes.reduce((sum, note) => sum + (note.count ?? 1), 0);
    if (module === nameOf(P.materials)) count += dir.skipped.reduce((sum, group) => sum + group.count, 0);
    // 经历最新的在前（文件名以开始年月开头）
    const notes = module === nameOf(P.experience) ? [...dir.notes].sort((a, b) => nameOrder(b, a)) : dir.notes;
    for (const note of notes) {
      const rule = timeRule(module, dir.path, note.name);
      if (rule) {
        const [key, limit] = rule;
        if (!timed.has(key)) timed.set(key, { limit, notes: [] });
        timed.get(key)!.notes.push(note);
      } else if (compact && compactRecent(module)) recent.push(note);
      else {
        lines.push(note.line);
        regularNotes.push(note);
      }
    }
    for (const sub of children) walk(sub);
  }
  walk(tree);
  const out = regularNotes.length > maxItems
    ? [
        ...summaryLines,
        ...[...regularNotes].sort(newestFirst).slice(0, maxItems).map(n => n.line),
        `- 更早的 ${regularNotes.length - maxItems} 条见文件夹`,
      ]
    : lines;
  recent.sort(newestFirst);
  for (const note of recent.slice(0, 5)) out.push(note.line);
  if (recent.length > 5) out.push(`- 另有 ${recent.length - 5} 篇，详见 \`${INDEX}\``);
  for (const [dir, { limit, notes }] of timed) {
    notes.sort((a, b) => nameOrder(b, a));
    for (const note of notes.slice(0, limit)) out.push(note.line);
    if (notes.length > limit) out.push(`- ${dir ? "\`" + dir + "/\` " : ""}更早 ${notes.length - limit} 份，按日期命名`);
  }
  if (other) out.push(`- 另有 ${other} 个非 md 文件（图片、PDF 等），默认不读`);
  return { count, lines: out };
}

function renderModule(dir: string, name: string, old: string | null, tree: Folder, maxItems: number) {
  const full = listing(tree, name, false, maxItems);
  return `${indexHead(name, old)}\n${MARK}\n共 ${full.count} ${dir === P.materials ? "个文件" : "篇"}。\n\n${full.lines.join("\n") || "（还没有文件）"}\n`;
}

function renderCombinedSection(name: string, tree: Folder, maxItems: number): string[] {
  const { count, lines } = listing(tree, name, true, maxItems);
  const body = name === nameOf(P.knowledge) && count ? `逐页列表在 \`${name}/${INDEX}\`。` :
    lines.map(line => line.replace("- `", () => "- `" + name + "/").replace("详见 `", () => "详见 `" + name + "/")).join("\n");
  return ["## " + name, `共 ${count} 篇。`, "", body || "（还没有文件）", ""];
}

const COMBINED_HEAD = [
  "---", "类型: 索引", "摘要: 给 AI 的总目录：整理/ 每个模块一节，每个文件一行摘要；脚本生成", "---",
  "# 总索引", "", "先看这里再开文件。格式说明在各模块自己的 `索引.md` 开头；人的原件在 `我的/`，按主题看 `整理/31 想法卡/主题/`。", "",
];

async function readIndex(io: ScanIO, rel: string) {
  const stat = await statEntry(io, rel);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`索引须为库内普通文件：${rel}`);
  return decodeUtf8(await io.fs.promises.readFile(io.path.join(io.base, rel)));
}

export async function buildIndexes(io: ScanIO, check = false, maxItems = MAX_MODULE_ITEMS): Promise<string[]> {
  if (!(await statEntry(io, "AGENTS.md"))?.isFile()) throw new Error(`不像人生库：${io.base}`);
  const modern = !!(await statEntry(io, TIDY))?.isDirectory();
  const modules = (await entries(io, modern ? TIDY : ""))
    .filter((d) => isModuleDir(d, modern))
    .map((d) => (modern ? TIDY + "/" + d.name : d.name));
  if (modern) {
    for (const dir of EXTRA_DIRS) {
      // 固定的多层路径也要逐层看，避免穿过指向库外的目录链接。
      let parent = "";
      for (const part of dir.split("/")) {
        parent = parent ? parent + "/" + part : part;
        if (!(await statEntry(io, parent))?.isDirectory()) break;
        if (parent === dir && (await statEntry(io, dir + "/" + INDEX))?.isFile()) modules.push(dir);
      }
    }
  }
  const combined = [...COMBINED_HEAD];
  const changed: string[] = [];
  async function update(rel: string, name: string, old: string | null, content: string) {
    if (content === old) return;
    changed.push(name);
    if (!check) {
      io.onWrite?.(rel);
      await io.fs.promises.writeFile(io.path.join(io.base, rel), content);
    }
  }
  for (const dir of modules) {
    const file = dir + "/" + INDEX, name = nameOf(dir);
    const old = await readIndex(io, file), tree = await scanFolder(io, dir, "");
    await ensureMtimes(io, tree, maxItems);
    await update(file, name, old, renderModule(dir, name, old, tree, maxItems));
    if (isTopLevelTidy(dir)) combined.push(...renderCombinedSection(name, tree, maxItems));
  }
  if (modern) {
    const rel = TIDY + "/" + INDEX;
    await update(rel, TIDY + "/索引", await readIndex(io, rel), combined.join("\n") + "\n");
  }
  return changed;
}

/** 同步只读检查哪些索引已过期（供同步 lint 子命令使用，与 buildIndexes(io, true) 口径一致）。不是完整库（缺 AGENTS.md）返回空数组。 */
export function checkIndexesSync(io: Pick<ScanIO, "base" | "fs" | "path">, maxItems = MAX_MODULE_ITEMS): string[] {
  const statSync = (rel: string) => {
    try { return io.fs.lstatSync(io.path.join(io.base, rel), { bigint: true }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  };
  if (!statSync("AGENTS.md")?.isFile()) return [];
  const entriesSync = (rel: string) =>
    io.fs.readdirSync(io.path.join(io.base, rel), { withFileTypes: true }).sort(nameOrder);
  const countSkippedSync = (dir: string): { count: number; markdown: number } => {
    let count = 0, markdown = 0;
    for (const entry of entriesSync(dir)) {
      if (entry.isDirectory()) {
        const sub = countSkippedSync(dir + "/" + entry.name);
        count += sub.count;
        if (!entry.name.startsWith(".")) markdown += sub.markdown;
      } else if (entry.isFile() && !entry.name.startsWith(".")) {
        count++;
        if (entry.name.endsWith(".md") && entry.name !== INDEX) markdown++;
      }
    }
    return { count, markdown };
  };
  const materialEntriesSync = (dir: string) => filterMaterialItems(entriesSync(P.materials + (dir ? "/" + dir : "")));
  const materialFilesSync = (dir: string): string[] => {
    const files: string[] = [];
    for (const item of materialEntriesSync(dir)) {
      if (item.isDirectory()) files.push(...materialFilesSync(dir + "/" + item.name));
      else files.push(item.name);
    }
    return files;
  };
  const scanFolderSync = (module: string, dir: string): Folder => {
    const at = dir ? module + "/" + dir : module;
    const result: Folder = { path: dir, notes: [], other: 0, children: [], skipped: [], markdown: 0 };
    for (const item of module === P.materials ? materialEntriesSync(dir) : entriesSync(at)) {
      const name = item.name, path = dir ? dir + "/" + name : name;
      if (name.startsWith(".")) continue;
      const rel = module + "/" + path;
      if (item.isDirectory()) {
        if (module === P.materials && dir && dir !== IMPORT_DIR) {
          const inquiry = dir === "询问附件";
          const files = inquiry ? [] : materialFilesSync(path);
          const count = inquiry ? countSkippedSync(rel).count : files.length;
          result.notes.push(materialDirNote(path, name, rel, count, files));
        } else if (SKIP.has(name) || (module === P.materials && dir === IMPORT_DIR)) {
          const counts = countSkippedSync(rel);
          result.skipped.push({ path, ...counts });
          result.markdown += counts.markdown;
        } else {
          const sub = scanFolderSync(module, path);
          result.children.push(sub);
          result.markdown += sub.markdown;
        }
      } else if (item.isFile() && (name !== INDEX || (module === P.flows && dir))) {
        if (!name.endsWith(".md")) {
          if (module === P.materials) result.notes.push({ name, rel, mtime: 0n, line: `- [[${rel}|${path}]]` });
          else result.other++;
          continue;
        }
        result.markdown++;
        if (shouldSkipFlowFile(module, dir, name)) continue;
        const absolute = io.path.join(io.base, rel);
        let desc = "";
        try { desc = description(decodeUtf8(io.fs.readFileSync(absolute)), module === P.experience); }
        catch { /* ignore */ }
        const mtime = compactRecent(nameOf(module)) ? io.fs.statSync(absolute, { bigint: true }).mtimeNs : 0n;
        result.notes.push(mdNoteEntry(module, path, name, rel, desc, mtime));
      }
    }
    return result;
  };
  const readIndexSync = (rel: string) => {
    const st = statSync(rel);
    return st && st.isFile() ? decodeUtf8(io.fs.readFileSync(io.path.join(io.base, rel))) : null;
  };

  const modern = !!statSync(TIDY)?.isDirectory();
  const modules = entriesSync(modern ? TIDY : "")
    .filter((d) => isModuleDir(d, modern))
    .map((d) => (modern ? TIDY + "/" + d.name : d.name));
  if (modern) {
    for (const dir of EXTRA_DIRS) {
      let parent = "";
      for (const part of dir.split("/")) {
        parent = parent ? parent + "/" + part : part;
        if (!statSync(parent)?.isDirectory()) break;
        if (parent === dir && statSync(dir + "/" + INDEX)?.isFile()) modules.push(dir);
      }
    }
  }
  const combined = [...COMBINED_HEAD];
  const stale: string[] = [];
  for (const dir of modules) {
    const file = dir + "/" + INDEX, name = nameOf(dir);
    const old = readIndexSync(file), tree = scanFolderSync(dir, "");
    const all = collectNotes(tree);
    if (all.length > maxItems) {
      for (const note of all) {
        if (note.mtime !== 0n || !note.rel) continue;
        try { note.mtime = io.fs.statSync(io.path.join(io.base, note.rel), { bigint: true }).mtimeNs; } catch {}
      }
    }
    if (renderModule(dir, name, old, tree, maxItems) !== old) stale.push(file);
    if (isTopLevelTidy(dir)) combined.push(...renderCombinedSection(name, tree, maxItems));
  }
  if (modern) {
    const rel = TIDY + "/" + INDEX;
    if (combined.join("\n") + "\n" !== readIndexSync(rel)) stale.push(rel);
  }
  return stale;
}
