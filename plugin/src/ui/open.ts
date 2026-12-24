import type { App, TFile } from "obsidian";

export function openFile(app: App, f: TFile, newLeaf = true): void {
  void app.workspace.getLeaf(newLeaf).openFile(f);
}

export function openPath(app: App, path: string, newLeaf = true): void {
  const file = app.vault.getFileByPath(path);
  if (file) openFile(app, file, newLeaf);
}

type GraphSearch = { inputEl: HTMLInputElement; changeCallback?: (v: string) => void };
type WithGraph = App & { commands?: { executeCommandById(id: string): boolean } };

/** 打开 Obsidian 自带的关系图谱，筛选框填成只看这个文件夹（图谱的内部接口，拿不到就只打开图谱）。
 *  筛选会留在图谱的设置里，用户在图谱的筛选框里清掉就回到全库 */
export function openGraph(app: App, folder: string): void {
  if (!(app as WithGraph).commands?.executeCommandById("graph:open")) return;
  window.setTimeout(() => {
    try {
      const view = app.workspace.getLeavesOfType("graph")[0]?.view as unknown as { dataEngine?: { filterOptions?: { search?: GraphSearch } } } | undefined;
      const search = view?.dataEngine?.filterOptions?.search;
      if (!search) return;
      search.inputEl.value = `path:"${folder}"`;
      search.changeCallback?.(search.inputEl.value);
    } catch (e) {
      console.warn("[咕咕] 图谱筛选没填上", e);
    }
  }, 300);
}
