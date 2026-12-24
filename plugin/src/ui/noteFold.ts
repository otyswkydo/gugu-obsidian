// 一行里的备注：默认收着，行尾一个图标，有备注的亮、没备注的暗；点开在这一行下面看和写，再点收起。
// 今天页的待办、今天的日程、编辑待办弹窗共用。
import { Notice, setIcon } from "obsidian";
import { debouncer } from "./debounce";
import { tooltip } from "./tooltip";

let seq = 0;
const SAVE_DELAY = 800;

export function noteFold(row: HTMLElement, o: {
  /** 这一行是什么事（读屏念「有备注：交作业」） */
  name: string;
  value: string;
  open?: boolean;
  onOpen?: (open: boolean) => void;
  /** 每次打字都叫（弹窗里先攒着） */
  onInput?: (text: string) => void;
  /** 停手一会儿、离开输入框或收起时写进文件 */
  save?: (text: string) => Promise<void>;
}) {
  let value = o.value, saved = o.value, open = !!o.open;
  const id = `ls-note-${++seq}`;
  const btn = row.createEl("button", { cls: "ls-btn-icon lh-note-btn", attr: { type: "button", "aria-controls": id } });
  const fold = row.createDiv({ cls: "lh-note-fold", attr: { id } });
  const box = fold.createDiv({ cls: "lh-note-inner" }).createEl("textarea", { cls: "lh-note-text", attr: { rows: "2", placeholder: "写备注", "aria-label": `备注：${o.name}` } });
  box.value = value;
  const paint = () => {
    const has = !!value.trim();
    btn.empty();
    setIcon(btn, "sticky-note");
    btn.toggleClass("has-note", has);
    btn.setAttribute("aria-label", has ? `有备注：${o.name}` : `没有备注：${o.name}`);
    tooltip(btn, open ? "收起备注" : has ? "看备注" : "加备注");
    btn.setAttribute("aria-expanded", String(open));
    fold.toggleClass("is-open", open);
    fold.inert = !open;
  };
  const later = debouncer(() => void write());
  const write = async () => {
    later.cancel();
    if (!o.save || value === saved) return;
    const next = value;
    try {
      await o.save(next);
      saved = next;
    } catch (e) {
      new Notice(`备注没存上：${(e as Error).message}`);
    }
  };
  box.addEventListener("input", () => {
    const had = !!value.trim();
    value = box.value;
    if (had !== !!value.trim()) paint();
    o.onInput?.(value);
    if (o.save) later.run(SAVE_DELAY);
  });
  box.addEventListener("blur", () => void write());
  // 整行点了是打勾：备注里的点击不算
  fold.addEventListener("click", (e) => e.stopPropagation());
  btn.onclick = (e) => {
    e.stopPropagation();
    open = !open;
    paint();
    o.onOpen?.(open);
    if (!open) return void write();
    box.focus({ preventScroll: true });
    // 展开完再滚：行在小窗最底下时，备注整个露出来
    window.setTimeout(() => open && fold.scrollIntoView?.({ block: "nearest", behavior: "smooth" }), 280);
  };
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.isComposing) return;
    e.stopPropagation(); // 弹窗里只收起备注，不关弹窗
    e.preventDefault();
    btn.click();
    btn.focus();
  });
  paint();
  return { btn, fold };
}
