// 笔记习惯文件里的 `截图识别: 关|本机|AI`（note-organizer 读它决定要不要读识别文字）
import { P } from "../paths";

export const HABITS = `${P.portrait}/笔记习惯.md`;

/** 在属性里写入或更新 截图识别；没有属性块就在开头加一个 */
export function setOcrProp(text: string, value: string): string {
  const line = `截图识别: ${value}`;
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return `---\n${line}\n---\n${text}`;
  const body = /^截图识别:.*$/m.test(m[1]) ? m[1].replace(/^截图识别:.*$/m, line) : `${m[1]}\n${line}`;
  return `---\n${body}\n---${text.slice(m[0].length)}`;
}
