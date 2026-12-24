import { Notice, Platform } from "obsidian";
import { tooltip } from "./tooltip";

/** className 决定外观：一个操作区最想让人点的传 ls-btn-primary，其余传 ls-btn 或 ls-btn-text（docs/界面规则.md「按钮」）。
 *  不传就没有按钮外观；lh-ai-btn 只是给样式和测试用的钩子，不带颜色。 */

export interface AiButtonOptions { className?: string }

export function aiButton(parent: HTMLElement, label: string, hint: string, run: () => void | false | Promise<void | false>, opts: AiButtonOptions = {}): HTMLButtonElement {
  const button = parent.createEl("button", { cls: `lh-ai-btn${opts.className ? ` ${opts.className}` : ""}`, text: label });
  tooltip(button, hint);
  button.onclick = async () => {
    button.disabled = true;
    try {
      if (await run() === false) return;
      button.setText(Platform.isDesktopApp ? "已交给 AI" : "已排队");
      window.setTimeout(() => button.setText(label), 2500);
    } catch (err) {
      new Notice((err as Error).message);
    } finally {
      button.disabled = false;
    }
  };
  return button;
}
