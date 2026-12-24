// 文件名工具（纯函数）和 vault 单页解析缓存（只用 obsidian 类型，CLI 也能引）
import type { App, TFile } from "obsidian";
/** 脚本每天生成的模块索引（类型: 索引），主页扫描文件时都跳过 */
export const isIndex = (path: string) => path === "索引.md" || path.endsWith("/索引.md");
/** 文件名里不能用的字符换成 -；空名字叫「附件」 */
const cleanName = (name: string) => name.replace(/[\\/:*?"<>|#^[\]]/g, "-").trim() || "附件";

/** dir/name；已经有了就加 -2、-3（不覆盖原件） */
export function uniquePath(dir: string, name: string, exists: (p: string) => boolean): string {
  const clean = cleanName(name);
  const dot = clean.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ""];
  let p = `${dir}/${clean}`;
  for (let n = 2; exists(p); n++) p = `${dir}/${stem}-${n}${ext}`;
  return p;
}

export interface MdLinkParts {
  decoded: string;
  angle: boolean;
  fragment: string;
  encoded: boolean;
}

/** 解析 Markdown 链接目标（去掉尖括号、拆分 # 锚点、解码 URL 转义）；外部链接或非法编码返回 null */
export function parseMdLinkTarget(raw: string): MdLinkParts | null {
  const angle = raw.startsWith("<") && raw.endsWith(">");
  const link = angle ? raw.slice(1, -1) : raw;
  const hash = link.indexOf("#");
  const rawPath = hash < 0 ? link : link.slice(0, hash);
  if (!rawPath || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(rawPath)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath.replace(/\\([()])/gu, "$1"));
  } catch {
    return null;
  }
  return {
    decoded,
    angle,
    fragment: hash < 0 ? "" : link.slice(hash),
    encoded: /%[\da-f]{2}/i.test(rawPath),
  };
}

/** 按原链接风格（尖括号、URL 编码、锚点）拼回改写后的 Markdown 链接目标 */
export function renderMdLinkTarget(nextPath: string, parts: Pick<MdLinkParts, "angle" | "fragment" | "encoded">): string {
  if (parts.angle) return `<${nextPath}${parts.fragment}>`;
  const renderPart = (part: string) =>
    parts.encoded
      ? encodeURIComponent(part).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"))
      : part.replace(/ /g, "%20").replace(/[()]/g, "\\$&");
  return nextPath.split("/").map(renderPart).join("/") + parts.fragment;
}

/** 按 (路径, mtime, size) 缓存 vault 内单页解析结果，文件删掉时自动清掉旧条目 */
export function createVaultFileCache<T>(parse: (path: string, text: string) => T) {
  const caches = new WeakMap<object, Map<string, { mtime: number; size: number; value: T }>>();
  return async (app: App, files: TFile[]): Promise<T[]> => {
    if (!files.length) return [];
    let cache = caches.get(app.vault);
    if (!cache) caches.set(app.vault, (cache = new Map()));
    const alive = new Set(files.map((f) => f.path));
    for (const p of cache.keys()) if (!alive.has(p)) cache.delete(p);
    return Promise.all(files.map(async (f) => {
      const { mtime, size } = f.stat;
      const hit = cache!.get(f.path);
      if (hit && hit.mtime === mtime && hit.size === size) return hit.value;
      const value = parse(f.path, await app.vault.cachedRead(f));
      cache!.set(f.path, { mtime, size, value });
      return value;
    }));
  };
}
