import { ATTACH_RULES } from "../attachment/naming";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { codePointOrder } from "../vault/scan";

export { codePointOrder };

export const slash = (path: string) => path.split(sep).join("/");
export const relPath = (vault: string, path: string) => slash(relative(vault, path));

/** Path.rglob 的排序逐层比较路径，不拿分隔符和文件名比较。 */
export function pathOrder(a: string, b: string): number {
  const left = a.split(sep), right = b.split(sep);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return codePointOrder(left[i], right[i]);
  }
  return left.length - right.length;
}

export const fileStat = (path: string, followLink = true) => {
  try { return (followLink ? statSync : lstatSync)(path, { throwIfNoEntry: false }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error; }
};

/** 先列本层文件，再进子目录。不跟随目录链接。 */
export function* walkFiles(root: string, skipDir: (name: string) => boolean = (name) => name.startsWith(".")): Generator<string> {
  if (!fileStat(root)?.isDirectory()) return;
  const files = readdirSync(root, { withFileTypes: true }).sort((a, b) => codePointOrder(a.name, b.name));
  for (const file of files) {
    const path = join(root, file.name);
    if (file.isFile() || (file.isSymbolicLink() && fileStat(path)?.isFile())) yield path;
  }
  for (const file of files) {
    if (file.isDirectory() && !skipDir(file.name)) yield* walkFiles(join(root, file.name), skipDir);
  }
}

export const mdFiles = (root: string) => [...walkFiles(root)].filter((p) => p.endsWith(".md"));

// Python 的通用换行和 errors="ignore"。用有效字节序列过滤，保留有效的 U+FFFD。
const validUtf8 = /[\x00-\x7f]|[\xc2-\xdf][\x80-\xbf]|(?:\xe0[\xa0-\xbf]|[\xe1-\xec\xee-\xef][\x80-\xbf]|\xed[\x80-\x9f])[\x80-\xbf]|(?:\xf0[\x90-\xbf]|[\xf1-\xf3][\x80-\xbf]|\xf4[\x80-\x8f])[\x80-\xbf]{2}/g;
export function readSkillText(path: string, ignoreInvalid = false): string {
  const bytes = readFileSync(path);
  let text = bytes.toString("utf8");
  if (text.includes("\uFFFD")) {
    if (ignoreInvalid) text = Buffer.from((bytes.toString("latin1").match(validUtf8) ?? []).join(""), "latin1").toString("utf8");
    else text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  }
  return text.replace(/\r\n?/g, "\n");
}

export const splitLines = (text: string) => text ? text.replace(/[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]$/, "").split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/) : [];
export const trimSpace = (text: string) => text.replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, "");

export function attachmentFiles(vault: string): string[] {
  return [...walkFiles(join(vault, ATTACH_RULES.folder), () => false)]
    .filter((path) => !basename(path).startsWith(".") && basename(path) !== "索引.md")
    .map((path) => relPath(vault, path))
    .sort(codePointOrder);
}
