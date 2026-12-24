// 手机键盘和底部弹层：Obsidian 手机版在键盘弹起、收起时发 keyboardWillShow / keyboardDidShow / keyboardWillHide，
// 并把键盘高度写进 --keyboard-height（样式见 styles/shell.css「手机键盘」）。这里只补两件样式做不到的事：
//   1. 键盘弹起后把弹层里正在输入的框滚到看得见的地方；
//   2. 点弹层里的空白处（不是输入框、按钮、链接）收起键盘——iOS 没有收键盘的按钮，原来只能点弹层外面。

const SHEETS = ".modal-container .modal, .lh-popup.is-sheet";
const TYPING = "input, textarea, select, [contenteditable=''], [contenteditable='true']";
const ACTIVE = `${TYPING}, button, a, label, summary, [role='button'], [role='option'], [role='radio'], [role='checkbox'], [tabindex]:not([tabindex='-1'])`;

export function watchKeyboard(win: Window): () => void {
  const doc = win.document;
  let scrollTimer: number | undefined;
  let press: { id: number; x: number; y: number } | null = null;
  const typingIn = () => {
    const el = doc.activeElement as HTMLElement | null;
    return el?.matches(TYPING) && el.closest(SHEETS) ? el : null;
  };
  const reveal = (delay: number) => {
    win.clearTimeout(scrollTimer);
    scrollTimer = win.setTimeout(() => typingIn()?.scrollIntoView({ block: "nearest" }), delay);
  };
  const willShow = () => doc.body.addClass("ls-kb-open");
  const shown = () => {
    doc.body.addClass("ls-kb-open");
    // 弹层底边要等 --keyboard-height 生效、跟着键盘抬起的动画（.3s，styles/shell.css）走完才定下来
    reveal(320);
  };
  const hidden = () => {
    win.clearTimeout(scrollTimer);
    doc.body.removeClass("ls-kb-open");
  };
  const focused = () => {
    if (doc.body.hasClass("ls-kb-open") && typingIn()) reveal(60);
  };
  const down = (e: PointerEvent) => {
    const t = e.target as HTMLElement | null;
    if (!e.isPrimary || !typingIn() || !t?.closest(SHEETS) || t.closest(ACTIVE)) {
      press = null;
      return;
    }
    press = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const up = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return;
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    press = null;
    if (moved < 8) typingIn()?.blur();
  };
  const cancel = () => { press = null; };
  win.addEventListener("keyboardWillShow", willShow);
  win.addEventListener("keyboardDidShow", shown);
  win.addEventListener("keyboardWillHide", hidden);
  doc.addEventListener("focusin", focused);
  doc.addEventListener("pointerdown", down, true);
  doc.addEventListener("pointerup", up, true);
  doc.addEventListener("pointercancel", cancel, true);
  return () => {
    win.removeEventListener("keyboardWillShow", willShow);
    win.removeEventListener("keyboardDidShow", shown);
    win.removeEventListener("keyboardWillHide", hidden);
    doc.removeEventListener("focusin", focused);
    doc.removeEventListener("pointerdown", down, true);
    doc.removeEventListener("pointerup", up, true);
    doc.removeEventListener("pointercancel", cancel, true);
    hidden();
  };
}
