// 设置页、主页都可能开在单独的窗口里：弹窗、通知、剪贴板跟着用户点的那个按钮走，不落到别的窗口。

/** Obsidian 把弹窗和通知开在 activeWindow：先把它对准这个元素所在的窗口（元素已经不在页面上就不动） */
export function useWindowOf(el: HTMLElement | null | undefined) {
  const win = el?.isConnected ? el.ownerDocument?.defaultView : null;
  if (!win || typeof activeWindow === "undefined" || win === activeWindow) return;
  activeWindow = win;
  activeDocument = win.document;
}

/** 按钮所在窗口的剪贴板：别的窗口这时没有焦点，读写都会被拒绝 */
const clipboardOf = (near: HTMLElement) => (near.ownerDocument?.defaultView ?? window).navigator.clipboard;
export const copyText = (near: HTMLElement, text: string): Promise<void> => clipboardOf(near).writeText(text);
export const pasteText = (near: HTMLElement): Promise<string> => clipboardOf(near).readText();

/** 让用户选一个文件。input 要建在按钮所在的窗口里，不然 Chromium 认为没人点过，不弹系统窗口也不报错 */
export function pickFile(near: HTMLElement, accept: string, picked: (f: File) => void) {
  const input = near.ownerDocument.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.onchange = () => { const f = input.files?.[0]; if (f) picked(f); };
  input.click();
}
