// 记一笔的去向：按「心情、作品、流程台、项目」分组；选了项目就直接追加进项目的 日志.md，不经过收件箱。
import type { Store } from "../../store";
import { appendLog, logPath } from "../projects/logfile";

export interface Dest { id: string; label: string }
export interface DestGroup { label: string; items: Dest[] }

const plain = (names: string[]): Dest[] => names.map((n) => ({ id: n, label: n }));

/** projects 的 id 是项目文件路径（短名会重名）；其余去向 id 就是名字 */
export function destGroups(projects: Dest[], flows: string[]): DestGroup[] {
  return [
    { label: "日记和想法", items: plain(["开心", "困扰", "思考"]) },
    { label: "作品", items: plain(["作品"]) },
    { label: "流程台", items: plain(flows) },
    { label: "项目", items: projects },
  ].filter((g) => g.items.length);
}

/** 原话 + 附件嵌入追加成项目 日志.md 的一行；都是空白不写 */
export async function appendProjectLog(store: Store, projectPath: string, day: string, words: string, embeds: string[]): Promise<boolean> {
  const text = [words.trim(), ...embeds].filter(Boolean).join(" ");
  return store.update(logPath(projectPath), (cur) => appendLog(cur, day, text, projectPath));
}
