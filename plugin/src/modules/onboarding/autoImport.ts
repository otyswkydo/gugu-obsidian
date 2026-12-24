// 导入文件夹来了新文件时自动弹出导入弹窗（电脑上、插件开着时）：文件停止变化约 3 秒后弹一次，同一批不重复弹。
// 别的弹窗开着时等它关了再弹；开始弹窗还停在导入或之前时不弹（开始卡就是入口）；有一批正在导、没导完时不弹（导入卡在）；手机不弹
import { Platform } from "obsidian";
import type { PluginHost } from "../../host";
import type { ObsidianStore } from "../../obsidianStore";
import { openImportModal, type ImportDeps } from "../../import/importUi";
import { stepIndex } from "./copy";
import { nextStep } from "./wizard";

const QUIET_MS = 3000;

export function watchImports(plugin: PluginHost, store: ObsidianStore) {
  if (!Platform.isDesktopApp) return;
  const deps: ImportDeps = { app: plugin.app, plugin, store, ai: (a, p) => plugin.ai.request(a, p), refresh: () => plugin.refreshHomes() };
  /** 已经见过（弹过或插件启动时就在）的待导入文件 */
  let seen: Set<string> | null = null;
  let timer = 0;
  const arm = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void check().catch((e) => console.error("[咕咕] 自动弹出导入", e)), QUIET_MS);
  };
  const check = async () => {
    if (!seen || plugin.lock || plugin.store.readOnly) return;
    if (document.querySelector(".modal-container")) return arm();
    const s = await plugin.importer.status();
    const fresh = s.candidates.filter((p) => !seen!.has(p));
    if (!fresh.length) return;
    for (const p of s.candidates) seen.add(p);
    if (s.running || s.unfinished) return;
    const next = await nextStep(deps);
    if (next && stepIndex(next) <= stepIndex("import")) return;
    // 查状态这会儿开了别的弹窗：这一批留着，等它关了再弹
    if (document.querySelector(".modal-container")) {
      for (const p of fresh) seen.delete(p);
      return arm();
    }
    openImportModal(deps);
  };
  plugin.app.workspace.onLayoutReady(async () => {
    seen = new Set((await plugin.importer.status().catch(() => null))?.candidates ?? []);
    plugin.register(plugin.importer.onChange(arm));
  });
  plugin.register(() => window.clearTimeout(timer));
}
