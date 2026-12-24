export interface AiChange { path: string; kind: "新建" | "修改" | "删除" | "改名"; from?: string }
export type AiChangeEvent = AiChange;

/** 合并运行期间的 Vault 事件；只保留每个目标路径的最终有意义变化。 */
export function mergeChange(list: AiChange[], ev: AiChangeEvent): AiChange[] {
  if (ev.path.split("/").some((p) => p === ".obsidian" || p === ".trash") || ev.from?.split("/").some((p) => p === ".obsidian" || p === ".trash")) return list;
  if (ev.kind === "改名" && ev.from) list = list.filter((x) => x.path !== ev.from);
  const old = list.find((x) => x.path === ev.path);
  if (!old) return [...list, ev];
  if ((old.kind === "新建" || old.kind === "改名") && ev.kind === "修改") return list;
  if (old.kind === "新建" && ev.kind === "删除") return list.filter((x) => x !== old);
  return list.map((x) => x === old ? { ...ev, from: ev.kind === "改名" ? ev.from : old.from } : x);
}

/** 运行期间库里的一个文件事件 → 合并进改动列表。挪进废纸篓（.trash）的改名算删除原文件。 */
export function recordVaultEvent(list: AiChange[], path: string, kind: AiChange["kind"], from?: string): AiChange[] {
  if (kind === "改名" && from && path.split("/").includes(".trash")) return mergeChange(list, { path: from, kind: "删除" });
  return mergeChange(list, { path, kind, ...(from ? { from } : {}) });
}
