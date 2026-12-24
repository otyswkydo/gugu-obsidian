import { extOf, NOT_ORIGINAL, ocrPath, pairIssues, wantsText } from "./naming";
import { P, under } from "../paths";
import { icloudPlaceholder, unmaskIcloud } from "../store";

function sameOriginal(path: string, txt: string): boolean {
  if (NOT_ORIGINAL.includes(extOf(path))) return false;
  const paired = ocrPath(path);
  return paired === path ? path === txt.slice(0, -4) : paired === txt;
}

/** 删掉原件后，判断同名识别文字能否一起进废纸篓。dirNames 含磁盘上的占位符。 */
export function txtToTrashAfterDelete(deleted: string, paths: string[], dirNames: string[]): string | null {
  if (!wantsText(deleted) || under(deleted, P.materials)) return null;
  if (!under(deleted, P.attachments) && !deleted.includes("/素材/")) return null;
  const txt = ocrPath(deleted);
  if (!paths.includes(txt) || paths.some(path => sameOriginal(path, txt))) return null;
  const name = deleted.slice(deleted.lastIndexOf("/") + 1);
  return dirNames.includes(icloudPlaceholder(name)) ? null : txt;
}

const ONE_DAY = 24 * 60 * 60 * 1000;

/** 给同步留一天；磁盘上还有同名原件的占位符就先不问。 */
export function staleOrphans(paths: string[], mtime: (p: string) => number, dirNames: (dir: string) => string[], now: number): string[] {
  const placeholders = new Map<string, string[]>();
  return pairIssues(paths, false).orphans.filter(path => {
    if (mtime(path) >= now - ONE_DAY) return false;
    const slash = path.lastIndexOf("/"), dir = path.slice(0, slash);
    let names = placeholders.get(dir);
    if (!names) {
      names = dirNames(dir).flatMap(name => {
        const original = unmaskIcloud(name);
        return original === name ? [] : [original];
      });
      placeholders.set(dir, names);
    }
    const txt = ocrPath(path.slice(slash + 1));
    return !names.some(name => sameOriginal(name, txt));
  });
}
