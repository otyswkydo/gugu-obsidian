import { P } from "../../paths";
import { isIndex } from "../../files";
import { extOf, ocrPath } from "../../attachment/naming";

/** 收件箱第一层的原件，最近修改的在前。 */
export function inboxNotes<T extends { path: string; mtime?: number }>(files: T[]): T[] {
  const root = files.filter(({ path }) => {
    const name = path.slice(P.inbox.length + 1);
    return path.startsWith(P.inbox + "/") && !name.includes("/") && !name.startsWith(".") && !isIndex(path);
  });
  const sidecars = new Set(root.filter(f => !["txt", "md", "canvas", "base"].includes(extOf(f.path))).map(f => ocrPath(f.path)));
  return root.filter(f => extOf(f.path) !== "txt" || !sidecars.has(ocrPath(f.path)))
    .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0) || b.path.localeCompare(a.path));
}
