import { setIcon } from "obsidian";
import { tooltip } from "./tooltip";

export interface SummaryRow {
  name: string;
  /** 行尾一句：几条、结果是什么 */
  text: string;
}

/** 一节一行：左边名字、右边一句；点了在原地展开这一节（open 拿到被点的行，浮层贴着它） */
export function summaryRows(el: HTMLElement, rows: SummaryRow[], open: (name: string, row: HTMLElement) => void): void {
  const list = el.createDiv({ cls: "lh-summary-list" });
  for (const row of rows) {
    const line = list.createEl("button", { cls: "lh-summary-row lh-link", attr: { type: "button", "aria-haspopup": "dialog", "aria-expanded": "false" } });
    line.createSpan({ cls: "lh-summary-name", text: row.name });
    tooltip(line.createSpan({ cls: "lh-meta lh-summary-text", text: row.text }), row.text);
    setIcon(line.createSpan({ cls: "ls-go-ic", attr: { "aria-hidden": "true" } }), "chevron-right");
    line.onclick = () => open(row.name, line);
  }
}
