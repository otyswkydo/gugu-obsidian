// 读写属性的通用工具（纯函数）。只改属性块里那几行，别的属性和正文原样。
export function parseFrontmatter(text: string): { fm: Record<string, string>; end: number } {
  const lines = text.split(/\r?\n/);
  const fm: Record<string, string> = {};
  if (lines[0]?.trim() !== "---") return { fm, end: 0 };
  let i = 1;
  for (; i < lines.length && lines[i].trim() !== "---"; i++) {
    const m = /^([^:：\s]+)\s*[:：]\s*(.*?)\s*(?:#.*)?$/.exec(lines[i]);
    if (m) fm[m[1]] = m[1] === "tags" && !m[2] ? blockTagsValue(lines, i) : m[2].trim();
  }
  return { fm, end: i + 1 };
}

/** 属性块原样读成键值（值去掉两头空白，不认 # 注释：「颜色: #ff0000」要读得到）；body = 正文从哪行开始，没有属性块是 0 */
export function readFrontmatter(lines: string[]): { fm: Record<string, string>; body: number } {
  const fm: Record<string, string> = {};
  if (lines[0]?.trim() !== "---") return { fm, body: 0 };
  let i = 1;
  for (; i < lines.length && lines[i].trim() !== "---"; i++) {
    const m = /^([^:：\s]+)\s*[:：]\s*(.*)$/.exec(lines[i]);
    if (m) fm[m[1]] = m[1] === "tags" && !m[2].trim() ? blockTagsValue(lines, i) : m[2].trim();
  }
  return { fm, body: i + 1 };
}

/** 读 tags: 下面的列表项，保留原来的引号。 */
export function readBlockTags(lines: string[], at: number): string[] {
  const items: string[] = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const item = /^\s*- (.+)$/u.exec(lines[i]);
    if (!item) break;
    items.push(item[1].trim());
  }
  return items;
}

function blockTagsValue(lines: string[], at: number): string {
  const tags = readBlockTags(lines, at);
  return tags.length ? `[${tags.join(", ")}]` : "";
}

/** 去掉首尾的单引号或双引号。 */
export const unquote = (s: string): string => s.replace(/^["']|["']$/g, "");

/** 属性里的链接取目标路径（不含别名、锚点）。 */
export const linkTarget = (raw: string): string =>
  unquote(raw.trim()).replace(/^\[\[|\]\]$/gu, "").split(/[|#]/u, 1)[0].trim();

/** 正文里的 wiki 链接显示别名，没有别名时显示文件名。 */
export const linkText = (md: string): string =>
  md.replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu, (_, target: string, alias?: string) =>
    alias ?? linkTarget(target).split("/").pop()!);

/** 改属性：已有的键就地改那一行，没有的加在属性块最后；值里的换行合成一行；null = 删掉这个键 */
export function setFrontmatter(text: string, changes: Record<string, string | null>): string {
  const lines = text.split("\n");
  if (lines[0]?.replace(/\r$/, "").trim() !== "---") throw new Error("这个文件没有属性块");
  let end = -1;
  for (let i = 1; i < lines.length; i++) if (lines[i].replace(/\r$/, "").trim() === "---") {
    end = i;
    break;
  }
  if (end < 0) throw new Error("属性块没有结束的 ---");
  const pending = new Map(Object.entries(changes));
  for (let i = 1; i < end; i++) {
    const m = /^([^:：\s]+)\s*[:：]/.exec(lines[i]);
    if (!m || !pending.has(m[1])) continue;
    const v = pending.get(m[1]);
    pending.delete(m[1]);
    if (v === null) {
      lines.splice(i, 1);
      i--;
      end--;
    } else lines[i] = `${m[1]}: ${v!.replace(/\s*\r?\n\s*/g, " ").trim()}`;
  }
  const add = [...pending].filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v!.replace(/\s*\r?\n\s*/g, " ").trim()}`);
  lines.splice(end, 0, ...add);
  return lines.join("\n");
}

/** 读属性块里的列表（支持 `[a, b]` 和 YAML 块列表 `- a`，也兼容单个值），去掉每项首尾引号 */
export function readFrontmatterList(text: string, key: string): string[] {
  const lines = text.split(/\r?\n/u);
  const { fm, body } = readFrontmatter(lines);
  if (!body || body > lines.length) return [];
  const end = body - 1;
  const at = lines.slice(1, end).findIndex((line) => {
    const m = /^([^:：\s]+)\s*[:：]\s*(.*)$/u.exec(line);
    return m?.[1] === key && !m[2].replace(/\s+#.*$/u, "").trim();
  });
  if (at >= 0) {
    return readBlockTags(lines, at + 1).map((s) => unquote(s.trim())).filter(Boolean);
  }
  const raw = (fm[key] ?? "").replace(/\s+#.*$/u, "").trim();
  if (!raw) return [];
  const inline = /^\[(.*?)\]/u.exec(raw);
  if (inline) {
    return inline[1].split(",").map((s) => unquote(s.trim())).filter(Boolean);
  }
  return [unquote(raw)].filter(Boolean);
}

/** 往属性列表里加一项（已有就不动）；块状列表（下一行起「  - 」）改写成行内 [a, b] */
export function addFrontmatterListItem(text: string, key: string, item: string): string {
  const items = readFrontmatterList(text, key);
  if (items.includes(item)) return text;
  const lines = text.split("\n");
  const at = lines.findIndex((line, i) => i > 0 && new RegExp(`^${key}\\s*[:：]\\s*$`, "u").test(line.replace(/\r$/, "")));
  if (at > 0) {
    let n = 0;
    while (at + 1 + n < lines.length && /^\s*- /u.test(lines[at + 1 + n])) n++;
    lines.splice(at + 1, n);
  }
  return setFrontmatter(lines.join("\n"), { [key]: `[${[...items, item].join(", ")}]` });
}

/** 流程卡的属性值去引号，保留链接锚点，空格后的 # 才是注释。 */
export function parseFm(text: string): Record<string, string> {
  const lines = text.split(/\r?\n/u);
  const { fm, body } = readFrontmatter(lines);
  if (body > lines.length) return {};
  return Object.fromEntries(Object.entries(fm).map(([key, value]) => [key, unquote(value.replace(/\s+#.*$/u, ""))]));
}
