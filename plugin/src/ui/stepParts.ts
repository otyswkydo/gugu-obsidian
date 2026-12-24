// 「开始」弹窗每一步和导入弹窗共用的小元素（界面规则「今天」开始弹窗一段）：
// 主句一行 → 最多一行小灰字（只放状态）→ 选项/列表区（同一种行）→ 一排按钮（最多一个主按钮 + 一个次按钮）。
import { Notice, setIcon } from "obsidian";
import { infoTip } from "./info";
import { tooltip } from "./tooltip";

/** 主句：要做的事 todo；状态 state；做完 done（前面一个勾）；出错 warn（原话收进 ⓘ「详情」） */
export type LeadKind = "todo" | "state" | "done" | "warn";

export function stepLead(parent: HTMLElement, text: string, kind: LeadKind = "todo", detail?: string) {
  const line = parent.createDiv({ cls: `lh-wizard-line${kind === "todo" ? "" : " lh-wizard-lead"}${kind === "warn" ? " lh-wizard-warn" : ""}` });
  if (kind === "done") setIcon(line.createSpan({ cls: "lh-wizard-ok" }), "check");
  const span = line.createSpan({ text });
  if (detail && kind === "warn") infoTip(line, detail, "详情");
  return span;
}

/** 主句下最多一行小灰字：账号、件数、模型这类状态 */
export function stepMeta(parent: HTMLElement, text: string) {
  return parent.createDiv({ cls: "lh-wizard-line lh-meta", text });
}

/** 一排按钮 */
export function stepActions(parent: HTMLElement) {
  return parent.createDiv({ cls: "lh-wizard-buttons" });
}

/** 主按钮（这一步要做的事）或次按钮；列表行尾用 text。点了先锁住，出错弹提示 */
export function stepButton(parent: HTMLElement, text: string, run: () => unknown, kind: "primary" | "secondary" | "text" = "secondary") {
  const b = parent.createEl("button", { cls: { primary: "ls-btn-primary", secondary: "ls-btn", text: "ls-btn-text" }[kind], text, attr: { type: "button" } });
  b.onclick = async () => {
    b.disabled = true;
    try { await run(); }
    catch (e) { new Notice((e as Error).message); }
    finally { b.disabled = false; }
  };
  return b;
}

/** 列表区：里面放 stepRow，行间细线、最后一行不画线 */
export function stepRows(parent: HTMLElement) {
  return parent.createDiv({ cls: "lh-step-rows" });
}

export type RowRadio = { group: string; checked: boolean; disabled?: boolean; onChange: () => void };

/** 同一种行：左边名字（可带单选圈）、中间小灰字状态、行尾最多一个文字按钮（往 end 里放） */
export function stepRow(parent: HTMLElement, name: string, o: { meta?: string; tip?: string; radio?: RowRadio; onName?: () => void; nameLabel?: string } = {}) {
  const row = parent.createDiv({ cls: "lh-step-row" });
  let nameEl: HTMLElement;
  if (o.radio) {
    nameEl = row.createEl("label", { cls: "lh-step-row-name" });
    const r = nameEl.createEl("input", { attr: { type: "radio", name: o.radio.group } });
    r.checked = o.radio.checked;
    r.disabled = !!o.radio.disabled;
    r.onchange = o.radio.onChange;
    nameEl.appendText(name);
  } else if (o.onName) {
    nameEl = row.createEl("button", { cls: "lh-step-row-name lh-step-row-link", text: name, attr: { type: "button", ...(o.nameLabel ? { "aria-label": o.nameLabel } : {}) } });
    nameEl.onclick = o.onName;
  } else nameEl = row.createSpan({ cls: "lh-step-row-name", text: name });
  const meta = row.createSpan({ cls: "lh-meta lh-step-row-meta", text: o.meta ?? "" });
  if (o.tip) tooltip(meta.textContent ? meta : nameEl, o.tip);
  const end = row.createDiv({ cls: "lh-step-row-end" });
  return { row, meta, end };
}
