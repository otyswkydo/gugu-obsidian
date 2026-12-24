// 统一勾选圈（参考 Radix Primitives Checkbox data-state + React Aria Checkbox 键盘/状态，MIT / Apache-2.0）：
//   一行带勾的条目（例行、待办、项目下一步、日程、时间块、习惯共用状态契约）：点了先播完成动画，再写文件；写失败就退回去。
import { Notice } from "obsidian";
import { plainText } from "../today";
import { renderInline } from "./inline";

export type CheckState = boolean | "indeterminate";

/** 同步勾选圈的无障碍与样式状态（aria-checked + data-state="checked|unchecked|indeterminate"） */
export function checkboxState(el: HTMLElement, state: CheckState) {
  const checked = state === "indeterminate" ? "mixed" : String(state);
  const dataState = state === "indeterminate" ? "indeterminate" : state ? "checked" : "unchecked";
  if (typeof el.setAttribute === "function") {
    el.setAttribute("aria-checked", checked);
    el.setAttribute("data-state", dataState);
  } else {
    el.setAttr?.("aria-checked", checked);
    el.setAttr?.("data-state", dataState);
  }
}

/** 勾选圈内的描边勾与半选横杠 SVG（stroke-dashoffset 动效由 base.css 在 reduced-motion: no-preference 中控制） */
export function checkboxMark(parent: HTMLElement): SVGSVGElement | HTMLElement {
  const ns = "http://www.w3.org/2000/svg";
  const doc = parent.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.createElementNS !== "function") {
    return parent.createSpan({ cls: "ls-check-svg", attr: { "aria-hidden": "true" } });
  }
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("class", "ls-check-svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("aria-hidden", "true");
  const check = doc.createElementNS(ns, "path");
  check.setAttribute("class", "ls-check-path");
  check.setAttribute("d", "M2.5 6.2L5 8.7L9.5 3.5");
  const dash = doc.createElementNS(ns, "path");
  dash.setAttribute("class", "ls-check-dash");
  dash.setAttribute("d", "M3 6H9");
  svg.append(check, dash);
  parent.append(svg);
  return svg;
}

/** 一行带勾的例行；点了先播动画，再写文件，写失败就退回去 */
export function checkRow(parent: HTMLElement, label: string, done: boolean, onToggle: (done: boolean) => Promise<void>, extra?: string) {
  const row = parent.createDiv({ cls: "lh-item" + (done ? " is-done" : "") });
  const toggle = checkBox(row, label, done, onToggle);
  // 文字里的链接可以点（只打开链接，不勾选这一条）
  const text = row.createSpan({ cls: "lh-item-label" });
  renderInline(text.createSpan({ cls: "lh-item-text" }), label); // 右边 8px 间距留在文字这头：附注、日期标签换到下一行时和文字左边对齐
  if (extra) text.createSpan({ cls: "lh-item-extra", text: extra });
  row.onclick = () => void toggle();
  return row;
}

/** 行里的勾选圈：切换时 row 跟着加减 is-done 和勾上 / 取消的动画，保存失败退回。返回切换函数（整行可点时给 row 用） */
export function checkBox(row: HTMLElement, label: string, done: boolean, onToggle: (done: boolean) => Promise<void>) {
  const box = row.createEl("button", { cls: "ls-check lh-check", attr: { type: "button", role: "checkbox", "aria-label": plainText(label) } });
  checkboxMark(box);
  checkboxState(box, done);
  row.toggleClass("is-done", done);
  let state = done;
  const toggle = async () => {
    state = !state;
    row.toggleClass("is-done", state);
    checkboxState(box, state);
    row.removeClass("lh-just-done", "lh-just-undone");
    void row.offsetWidth;
    row.addClass(state ? "lh-just-done" : "lh-just-undone"); // 勾上、取消各有一下动画（取消是反着的）
    try {
      await onToggle(state);
    } catch (e) {
      state = !state;
      row.toggleClass("is-done", state);
      checkboxState(box, state);
      new Notice("保存失败：" + (e as Error).message);
    }
  };
  box.onclick = (e) => {
    e.stopPropagation();
    void toggle();
  };
  return toggle;
}

/** 勾完先让动画播完（约 0.6 秒），再重画卡片：不然一勾就重画，看不到动画、行也跳走了；减少动态效果时不空等 */
export const afterCheckAnimation = (fn: () => void) =>
  window.setTimeout(fn, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 650);
