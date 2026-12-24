import { Notice } from "obsidian";
import { phoneQueueText } from "./ai/requests";
import type { PluginHost } from "./host";
import { debouncer } from "./ui/debounce";

/** 电脑：手机排进 整理/待 AI/ 的请求不自动跑（#172）。主页顶上显示「手机排了 N 件 · 运行」，点了才排进 AI 队列；
 *  打开主页时、iCloud 同步来新请求时、跑完一件时重画这条提示 */
export class PhoneQueueBar {
  private phoneLater = debouncer(() => void this.paintPhoneRequests());
  private phoneBox: HTMLElement | null = null;

  constructor(private ai: PluginHost["ai"], private inGuide: () => boolean) {}

  mount(topbar: HTMLElement | null) {
    this.phoneBox = topbar && this.ai.canRun && !this.inGuide() ? topbar.createDiv({ cls: "lh-phone-queue is-hidden" }) : null;
    void this.paintPhoneRequests();
  }

  showPhoneRequests(delay = 0) {
    if (!this.ai.canRun || this.inGuide()) return;
    this.phoneLater.run(delay);
  }

  private async paintPhoneRequests() {
    const box = this.phoneBox;
    if (!box) return;
    const hub = this.ai;
    const pending = await hub.pendingRequests().catch(() => []);
    if (this.phoneBox !== box) return;
    box.empty();
    // 已经排进队列、正在跑的不再算「等你点开始」
    const waiting = pending.filter((r) => !hub.isQueued(r.action, r.param)).length;
    box.toggleClass("is-hidden", !waiting);
    if (!waiting) return;
    box.createSpan({ cls: "lh-phone-queue-text", text: phoneQueueText(waiting) });
    const go = box.createEl("button", { cls: "ls-btn-primary", text: "运行", attr: { type: "button" } });
    go.onclick = async () => {
      go.disabled = true;
      try {
        await hub.processRequests();
      } catch (e) {
        new Notice("没能运行：" + (e as Error).message);
      } finally {
        void this.paintPhoneRequests();
      }
    };
  }

  destroy() {
    this.phoneLater.cancel();
  }
}
