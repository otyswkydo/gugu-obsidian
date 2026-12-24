import { P, re } from "../../paths";

export interface RenamedProjectFolder {
  from: string;
  to: string;
}

/** 判断 rename 是否是项目文件夹本身改名（子文件事件不匹配）。 */
export function renamedProjectFolder(oldPath: string, newPath: string): RenamedProjectFolder | null {
  const folder = new RegExp(`^${re(P.projects)}/([^/]+)$`);
  const oldMatch = folder.exec(oldPath);
  const newMatch = folder.exec(newPath);
  return oldMatch && newMatch && oldMatch[1] !== newMatch[1] ? { from: oldMatch[1], to: newMatch[1] } : null;
}
