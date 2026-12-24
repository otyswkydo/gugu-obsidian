import { readFrontmatter, readBlockTags } from "../frontmatter";
import { MINE, P, TIDY } from "../paths";
import { SKIP, codePointOrder } from "./scan";

const MARK = "<!-- 以下由脚本生成，不要手改 -->";
const GROUPS = [
  ["想法", P.ideas], ["想法", P.cards], ["作品", P.works],
  ["笔记", P.notes], ["资料", P.materials], ["知识", P.knowledge], ["项目和经历", P.projects], ["项目和经历", P.experience],
];

const normalize = (text: string) => text.replace(/\r\n?/gu, "\n");
const stem = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1, rel.length - 3);
const inDir = (rel: string, dir: string) => rel.startsWith(dir + "/");
const unquote = (value: string) => value.trim().replace(/^"+|"+$/gu, "");

/** 一篇笔记的 tag（属性 tags 的列表或 [a, b] 写法，加正文里的 #tag，去掉引号）：主题页和知识星图都用它，两边认的 tag 一致 */
export function noteTags(text: string): string[] {
  return [...noteFields(normalize(text)).tags];
}

function noteFields(text: string): { tags: Set<string>; summary: string } {
  const lines = text.split("\n");
  const parsed = readFrontmatter(lines);
  const end = parsed.body <= lines.length ? parsed.body : 0;
  const fm = end ? parsed.fm : {};
  const tags = new Set<string>();
  const list = lines.slice(1, end).findIndex((line) => /^tags:\s*$/u.test(line));
  if (list >= 0) {
    for (const tag of readBlockTags(lines, list + 1)) tags.add(unquote(tag));
  } else {
    const inline = /^\[(.*?)\]/u.exec(fm.tags ?? "");
    if (inline) for (const tag of inline[1].split(",")) tags.add(unquote(tag));
  }
  const body = lines.slice(end).join("\n");
  for (const match of body.matchAll(/(?<![\p{L}\p{N}_/#])#([\p{L}\p{N}_/-]+)/gu)) tags.add(match[1]);
  tags.delete("");
  return { tags, summary: unquote(fm["摘要"] ?? "") };
}

type Note = { rel: string; summary: string };

function render(topic: string, notes: Note[], old: string | null): string {
  const at = old?.indexOf(MARK) ?? -1;
  // 没有生成标记的已有页（手写的）整篇当上半部分留着，不覆盖（旧版 Python 会整篇换成模板）
  const head = old !== null && old.trim() ? (at >= 0 ? old.slice(0, at) : old).replace(/\n+$/u, "") + "\n" :
    `---\n类型: 主题\n摘要: ${topic}：相关的想法、笔记、资料、项目和经历\n---\n# ${topic}\n`;
  const body: string[] = [];
  for (const [name, folder] of GROUPS) {
    const items = notes.filter(({ rel }) => inDir(rel, folder)).sort((a, b) => codePointOrder(b.rel, a.rel));
    if (!items.length) continue;
    const heading = "## " + name;
    if (!body.includes(heading)) body.push("", heading);
    for (const { rel, summary } of items) {
      body.push(`- [[${rel.slice(0, -3)}|${stem(rel)}]]${summary ? " — " + summary : ""}`);
    }
  }
  return head + "\n" + MARK + (body.length ? body.join("\n") : "\n（还没有）") + "\n";
}

type TopicsIO = {
  notes: AsyncIterable<{ rel: string; text: string }>;
  existing: string[];
  readPage: (name: string) => Promise<string | null>;
  writePage: (name: string, text: string, create: boolean) => Promise<unknown>;
};

async function buildTopics({ notes, existing, readPage, writePage }: TopicsIO): Promise<string> {
  const byTag = new Map<string, Note[]>();
  for await (const { rel, text } of notes) {
    const { tags, summary } = noteFields(normalize(text));
    for (const tag of tags) {
      const rows = byTag.get(tag) ?? [];
      rows.push({ rel, summary });
      byTag.set(tag, rows);
    }
  }
  const topics = new Set(existing.map(stem));
  for (const [tag, rows] of byTag) {
    if (rows.filter(({ rel }) => inDir(rel, P.ideas) || inDir(rel, P.cards)).length >= 3) topics.add(tag);
  }
  const changed: string[] = [];
  for (const topic of [...topics].sort(codePointOrder)) {
    const name = topic.replace(/\//gu, "-") + ".md";
    const raw = await readPage(name);
    const old = raw === null ? null : normalize(raw);
    const page = render(topic, byTag.get(topic) ?? [], old);
    if (page === old) continue;
    await writePage(name, page, old === null);
    changed.push(topic);
  }
  return `主题 ${topics.size} 个；更新：${changed.join("、") || "无"}`;
}

const markdown = (name: string) => name.endsWith(".md") && name !== "索引.md";

/** 只扫两个数据区，路径不穿过符号链接。插件和 CLI 共用同一套读写。 */
export async function refreshTopics(
  base: string,
  fs: Pick<typeof import("fs"), "promises">,
  path: Pick<typeof import("path"), "join" | "basename">,
  onWrite?: (rel: string) => void,
): Promise<string> {
  const disk = fs.promises;
  const stat = async (file: string) => {
    try { return await disk.lstat(file); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  };
  if (!(await stat(path.join(base, MINE)))?.isDirectory()) throw new Error("这个库不是新结构（缺少 我的/），请新建空白库后用导入技能重新导入");
  let dir = base;
  for (const part of P.topics.split("/")) {
    dir = path.join(dir, part);
    try { await disk.mkdir(dir); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    if (!(await stat(dir))?.isDirectory()) throw new Error("主题页须位于库内");
  }
  const existing = (await disk.readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && markdown(entry.name)).map((entry) => entry.name);
  async function* walk(rel: string): AsyncGenerator<{ rel: string; text: string }> {
    for (const entry of await disk.readdir(path.join(base, rel), { withFileTypes: true })) {
      const sub = rel + "/" + entry.name;
      if (sub === P.materials + "/导入") continue;
      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "主题" && !SKIP.has(entry.name)) yield* walk(sub);
      if (entry.isFile() && markdown(entry.name)) yield { rel: sub, text: await disk.readFile(path.join(base, sub), "utf8") };
    }
  }
  async function* notes() {
    yield* walk(MINE);
    yield* walk(TIDY);
  }
  const pagePath = (name: string) => {
    if (path.basename(name) !== name) throw new Error("主题页须位于库内");
    return path.join(dir, name);
  };
  return buildTopics({
    notes: notes(), existing,
    readPage: async (name) => {
      const file = pagePath(name);
      const info = await stat(file);
      if (!info) return null;
      if (!info.isFile()) throw new Error("主题页须是库内的普通文件");
      return disk.readFile(file, "utf8");
    },
    writePage: (name, text, create) => {
      onWrite?.(`${P.topics}/${name}`);
      return disk.writeFile(pagePath(name), text, { flag: create ? "wx" : "w" });
    },
  });
}
