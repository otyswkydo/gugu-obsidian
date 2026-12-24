// 附件上传组件（采集和询问共用）：📎 多选、拖进来、粘贴，缩略图预览，× 去掉。
// 组件只管界面；文件存哪、什么时候存，由用它的地方决定。
import { setIcon } from "obsidian";

interface Thumb {
  name: string;
  /** 图片的地址；不是图片时为 null，显示文件图标 */
  url: string | null;
  onRemove(): void;
}

export interface AttachZone {
  /** 📎 按钮（放进调用方自己的按钮行） */
  clip: HTMLButtonElement;
  /** 缩略图那一排 */
  tray: HTMLElement;
  draw(items: Thumb[]): void;
}

/**
 * dropTarget：拖文件进来的区域。传 null 表示调用方自己处理拖放（比如询问面板：整个弹窗只挂一个拖放监听，
 * 交给当前显示的那一题；每题都挂一个的话，旧题的监听不会消失，文件会被传给前面每一道题）。
 * pickerParent：放隐藏的文件选择框的地方，要和这一题一起被清掉。
 */
export function attachZone(
  dropTarget: HTMLElement | null,
  pasteTarget: HTMLElement | null,
  onFiles: (files: File[]) => void,
  pickerParent: HTMLElement | null = dropTarget,
): AttachZone {
  const tray = createDiv({ cls: "lh-tray is-hidden" });
  const picker = (pickerParent ?? tray).createEl("input", { attr: { type: "file", multiple: "", hidden: "" } });
  const clip = createEl("button", { cls: "lh-clip", attr: { "aria-label": "添加附件" } });
  setIcon(clip, "paperclip");
  clip.createSpan({ text: "附件" });
  clip.onclick = () => picker.click();
  picker.addEventListener("change", () => {
    if (picker.files?.length) onFiles(Array.from(picker.files));
    picker.value = "";
  });
  if (dropTarget) handleDrop(dropTarget, () => onFiles);
  pasteTarget?.addEventListener("paste", (e) => {
    if (!e.clipboardData?.files.length) return;
    e.preventDefault();
    onFiles(Array.from(e.clipboardData.files));
  });
  const draw = (items: Thumb[]) => {
    tray.empty();
    tray.toggleClass("is-hidden", !items.length);
    for (const it of items) {
      const t = tray.createDiv({ cls: "lh-thumb", attr: { "aria-label": it.name } });
      if (it.url) t.createEl("img", { attr: { src: it.url, alt: it.name } });
      else {
        setIcon(t.createDiv({ cls: "lh-thumb-icon" }), "file");
        t.createDiv({ cls: "lh-thumb-name", text: it.name });
      }
      const x = t.createEl("button", { cls: "lh-thumb-x", attr: { "aria-label": `移除 ${it.name}` } });
      setIcon(x, "x");
      // 先缩小淡出再去掉（CSS .is-leaving）；不播动画（减少动态效果）就直接去掉
      x.onclick = () => {
        if (t.hasClass("is-leaving")) return;
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return it.onRemove();
        t.addClass("is-leaving");
        let gone = false;
        const leave = () => { if (!gone) { gone = true; it.onRemove(); } };
        t.addEventListener("animationend", leave, { once: true });
        window.setTimeout(leave, 250);
      };
    }
  };
  return { clip, tray, draw };
}

/** 在 target 上处理拖文件进来；current() 返回此刻该交给谁（返回 null 就不收） */
export function handleDrop(target: HTMLElement, current: () => ((files: File[]) => void) | null) {
  target.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes("Files") || !current()) return;
    e.preventDefault();
    target.addClass("is-drop");
  });
  target.addEventListener("dragleave", () => target.removeClass("is-drop"));
  target.addEventListener("drop", (e) => {
    target.removeClass("is-drop");
    const to = current();
    if (!to || !e.dataTransfer?.files.length) return;
    e.preventDefault();
    to(Array.from(e.dataTransfer.files));
  });
}

export const isImage = (name: string) => /\.(png|jpe?g|gif|webp|heic|bmp|svg)$/i.test(name);
