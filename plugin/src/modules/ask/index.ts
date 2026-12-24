// 询问模块的主页卡片和答题面板（C 方案）：AI 事先出好一轮题，用户在这里逐题作答。
import { Notice, Platform, type App } from "obsidian";
import type { HomeModule } from "../../cards";
import { type Store } from "../../store";
import { AskModal } from "./askModal";
import { PendingList } from "./pendingList";
import { askRounds, queueOf, registerAskRuntime, resubmitAnswered, type QueueHub } from "./listing";

export { askCounts, resubmitAnswered, type QueueHub } from "./listing";

/** trigger：关掉后焦点回到哪个按钮（从待答列表进来时列表已关，传侧栏「待答」） */
export function openAsk(app: App, store: Store, path: string, onChange: () => void = () => {}, ai?: (action: string, param: string) => void | Promise<void>, trigger?: HTMLElement | null) {
  const hub = queueOf(store);
  new AskModal(app, store, path, onChange, ai ?? hub?.request.bind(hub), hub).open(trigger);
}

/** 打开待答：弹出待答列表（答了一部分的在最前）；onChange 在弹窗关掉时调，用来恢复页面状态 */
export async function openPending(app: App, store: Store, ai?: (action: string, param: string) => void | Promise<void>, hub?: QueueHub, onChange: () => void = () => {}, isCurrent = () => true, trigger?: HTMLElement | null) {
  const { pending: list, answered } = await askRounds(app);
  if (!list.length && !answered.length) return new Notice("还没有待答询问");
  if (!isCurrent()) return;
  new PendingList(app, list, answered, ai, (f) => {
    if (isCurrent()) openAsk(app, store, f.path, onChange, ai, trigger);
  }, hub, onChange, store).open(trigger);
}

export const ask: HomeModule = {
  id: "ask",
  onload(plugin, store) {
    const hub = plugin.ai;
    registerAskRuntime(store, hub, () => plugin.checkAutoReview?.(), () => plugin.refreshHomes(), () => plugin.refreshPending?.());
    if (Platform.isDesktopApp) plugin.app.workspace.onLayoutReady(() => {
      if (plugin.settings.resubmitAnswered) void resubmitAnswered(plugin.app, store);
    });
    plugin.addCommand({
      id: "ask-continue",
      name: "询问：继续答题",
      callback: () => openPending(plugin.app, store, (a, p) => hub.request(a, p), hub),
    });
  },
  cards: [],
};
