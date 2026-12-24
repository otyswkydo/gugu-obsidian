import { P } from "../../paths";
import { linkText, setFrontmatter } from "../../frontmatter";

/** 只改属性区里完全等于旧项目名的去向，正文原样保留。 */
export function renameCaptureDestination(text: string, from: string, to: string): string {
  if (!from || from === to) return text;
  const lines = text.split("\n");
  if (lines[0]?.replace(/\r$/, "").trim() !== "---") return text;
  const end = lines.findIndex((line, i) => i > 0 && line.replace(/\r$/, "").trim() === "---");
  if (end < 0) return text;
  const match = /^去向\s*[:：]\s*(.*?)\s*\r?$/.exec(lines.slice(1, end).find((line) => /^去向\s*[:：]/.test(line)) ?? "");
  if (!match || match[1] !== from) return text;
  return setFrontmatter(text, { 去向: to });
}
/** 每条记录独立成文档；选了去向才写属性。 */
export function composeCapture(text: string, embeds: string[], dest: string | null = null): string {
  const body = [text.trim(), ...embeds].filter(Boolean).join("\n");
  return `---\n来源: 记一笔\n${dest ? `去向: ${dest}\n` : ""}---\n${body}\n`;
}

/** 列表预览：优先正文，其次标题，最后用文件名兜底。 */
export function capturePreview(raw: string, fileName: string): string {
  const body = raw.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/, "");
  const lines = body.split(/\r?\n/).map((value) => value.trim());
  const clean = (line: string) => linkText(line)
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<https?:\/\/[^>]+>/g, "")
    .trim();
  const content = lines.find((line) => line && !/^\s*#/.test(line) && !/^!\[\[[^\]]+\]\]$/.test(line) && !/^去向\s*[:：]/.test(line));
  if (content) return clean(content);
  const heading = lines.find((line) => /^#+\s+/.test(line));
  if (heading) return clean(heading.replace(/^#+\s*/, ""));
  return fileName.replace(/\.md$/i, "").replace(/^\d{4}-\d{2}-\d{2} \d{4} /, "").trim() || "（空）";
}

/** 收件箱一行：记一笔的文件名就是正文前 12 个字（capturePath），正文已经包含它时只显示正文一次 */
export function inboxLine(basename: string, summary: string): { title: string; summary: string } {
  const m = /^\d{4}-\d{2}-\d{2} \d{4} (.+?)(?:-\d+)?$/.exec(basename); // 只认记一笔起的名字，手动改过名的不动
  if (m && summary.startsWith(m[1].trim())) return { title: summary, summary: "" };
  return { title: basename, summary };
}

export function capturePath(day: string, time: string, text: string, exists: (path: string) => boolean): string {
  const title = Array.from(text.trim().replace(/^#+\s+/, "")).slice(0, 12).join("").replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, "").trim() || "随手记";
  const stem = `${day} ${time} ${title}`;
  let path = `${P.inbox}/${stem}.md`;
  for (let n = 2; exists(path); n++) path = `${P.inbox}/${stem}-${n}.md`;
  return path;
}
