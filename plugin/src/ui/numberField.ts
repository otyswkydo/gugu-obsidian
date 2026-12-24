// 数字步进器（参考 React Aria NumberField，Apache-2.0）：
//   role="spinbutton" + aria-valuenow/min/max；
//   键盘：↑/↓ 加减 1，PageUp/PageDown 加减 10，Home 到最小值，End 到最大值；
//   加减按钮 tabindex="-1"（Tab 直接落进输入框），原地更新数值不丢焦点。
import { setIcon } from "obsidian";

export interface NumberFieldOpts {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  prefix?: string;
  suffix?: string;
  groupLabel: string;
  inputLabel: string;
  decrementLabel?: string;
  incrementLabel?: string;
  /** 返回 false 表示外部拒绝修改，输入框恢复原值 */
  onChange: (value: number) => boolean | void;
}

export function numberField(parent: HTMLElement, opts: NumberFieldOpts) {
  const step = opts.step ?? 1;
  const min = opts.min;
  const max = opts.max;
  let cur = opts.value;

  const root = parent.createDiv({ cls: "ls-number-field lh-ed-step", attr: { role: "group", "aria-label": opts.groupLabel } });
  if (opts.prefix) root.createSpan({ cls: "ls-number-affix", text: opts.prefix });
  const box = root.createDiv({ cls: "ls-number-group" });
  const minus = box.createEl("button", {
    cls: "ls-btn-icon lh-ed-stepbtn ls-number-btn",
    attr: { type: "button", tabindex: "-1", "aria-label": opts.decrementLabel ?? "减少" },
  });
  setIcon(minus, "minus");
  const input = box.createEl("input", {
    cls: "lh-ed-n ls-number-input",
    attr: {
      type: "text",
      inputmode: "numeric",
      role: "spinbutton",
      "aria-label": opts.inputLabel,
      ...(min !== undefined ? { "aria-valuemin": String(min) } : {}),
      ...(max !== undefined ? { "aria-valuemax": String(max) } : {}),
    },
  });
  const plus = box.createEl("button", {
    cls: "ls-btn-icon lh-ed-stepbtn ls-number-btn",
    attr: { type: "button", tabindex: "-1", "aria-label": opts.incrementLabel ?? "增加" },
  });
  setIcon(plus, "plus");
  if (opts.suffix) root.createSpan({ cls: "ls-number-affix", text: opts.suffix });

  const sync = () => {
    input.value = String(cur);
    input.setAttribute("aria-valuenow", String(cur));
    minus.disabled = min !== undefined && cur <= min;
    plus.disabled = max !== undefined && cur >= max;
  };

  const commit = (raw: number) => {
    if (!Number.isFinite(raw)) { sync(); return; }
    let next = Math.round(raw);
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    if (next === cur) { sync(); return; }
    if (opts.onChange(next) !== false) cur = next;
    sync();
  };

  minus.onclick = () => commit(cur - step);
  plus.onclick = () => commit(cur + step);
  input.addEventListener("change", () => commit(Number(input.value)));
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowUp") { e.preventDefault(); commit(cur + step); }
    else if (e.key === "ArrowDown") { e.preventDefault(); commit(cur - step); }
    else if (e.key === "PageUp") { e.preventDefault(); commit(cur + step * 10); }
    else if (e.key === "PageDown") { e.preventDefault(); commit(cur - step * 10); }
    else if (e.key === "Home" && min !== undefined) { e.preventDefault(); commit(min); }
    else if (e.key === "End" && max !== undefined) { e.preventDefault(); commit(max); }
  });

  sync();
  return { root, input };
}
