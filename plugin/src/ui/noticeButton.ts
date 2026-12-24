/** 通知里的按钮（撤销、开工、写经历）：通知是 Obsidian 的，不在我们的界面里；套一层 ls-surface，样子才和别处的次按钮一样 */
export function noticeButton(message: DocumentFragment, text: string): HTMLButtonElement {
  return message.createSpan({ cls: "ls-surface lh-notice-act" }).createEl("button", { cls: "ls-btn", text, attr: { type: "button" } });
}
