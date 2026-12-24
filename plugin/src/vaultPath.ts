// 库内路径安全校验：纯依赖注入，不在顶层引入 node:fs / node:path，手机端加载 main.js 安全。
export interface VaultPathFs {
  realpathSync(path: string): string;
  statSync(path: string): { isFile(): boolean };
}

export interface VaultPathLib {
  join(...paths: string[]): string;
  relative(from: string, to: string): string;
  isAbsolute(path: string): boolean;
  sep: string;
}

/**
 * 确认 rel 指向库根目录 root 内的普通文件（realpath 解析符号链接后仍在 root 内且 stat.isFile() 为真）。
 * 通过返回真实绝对路径；越界、指向库外的符号链接或不是普通文件（如目录）返回 null。
 */
export function resolveVaultFile(
  root: string,
  rel: string,
  fs: VaultPathFs,
  path: VaultPathLib,
): string | null {
  const base = fs.realpathSync(root);
  const actual = fs.realpathSync(path.join(base, rel));
  const to = path.relative(base, actual);
  if (to === ".." || to.startsWith(`..${path.sep}`) || path.isAbsolute(to)) return null;
  return fs.statSync(actual).isFile() ? actual : null;
}
