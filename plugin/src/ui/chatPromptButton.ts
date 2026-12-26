// 次按钮「复制 AI 指令」（指令文本见 ai/chatPrompt.ts）：开始弹窗、导入弹窗、工作台「新项目」弹窗共用一处定义。
// 放在按钮排主按钮后面；说明压成悬停提示，不跟 ⓘ；手机不画。build 在点的那一刻拿库路径拼指令
import { Notice, Platform, type App } from "obsidian";
import { vaultBase } from "../desktopCommand";
import { copyText } from "./ownerWindow";
import { tooltip } from "./tooltip";

const LABEL = "复制 AI 指令";
const TIP = "在 AI 桌面应用打开库文件夹后粘贴";

export function chatPromptButton(parent: HTMLElement, app: App, build: (base: string) => string): HTMLButtonElement | null {
  if (!Platform.isDesktopApp) return null;
  const b = parent.createEl("button", { cls: "ls-btn lh-chat-prompt", text: LABEL, attr: { type: "button" } });
  tooltip(b, TIP);
  b.onclick = async () => {
    const base = vaultBase(app);
    if (!base) return void new Notice("找不到本地库路径");
    await copyText(b, build(base));
    new Notice("已复制，在 AI 应用打开库文件夹后粘贴发送", 6000);
  };
  return b;
}
