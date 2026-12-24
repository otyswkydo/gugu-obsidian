export const SKIP = new Set(["归档", "node_modules"]);

/** 桌面端注入 Node 模块；相对路径统一用 /，遍历只进普通目录。 */
export interface ScanIO {
  base: string;
  fs: typeof import("fs");
  path: typeof import("path");
  /** 写回索引文件前通知调用方（用于标记插件自写，避免重复触发监听） */
  onWrite?: (rel: string) => void;
}

export async function statEntry(io: ScanIO, rel: string) {
  try {
    return await io.fs.promises.lstat(io.path.join(io.base, rel), { bigint: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Python 按码点逐个比较，补充平面的字排在 BMP 字符之后。 */
export function codePointOrder(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length) {
    const x = a.codePointAt(i)!, y = b.codePointAt(i)!;
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

export const nameOrder = (a: { name: string }, b: { name: string }) => codePointOrder(a.name, b.name);

export async function entries(io: ScanIO, rel: string) {
  return (await io.fs.promises.readdir(io.path.join(io.base, rel), { withFileTypes: true })).sort(nameOrder);
}
