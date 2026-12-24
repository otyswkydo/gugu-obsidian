import { OTHER, type Option } from "./askfile";

// 询问面板选项的状态（纯函数，界面照它画）。
/** 选中哪一项；有选中时其余变淡（has-sel）。chosen 不在选项里（旧答案）不算选中 */
export function optionView(keys: string[], chosen: string | null): { hasSel: boolean; on: boolean[] } {
  const on = keys.map((k) => k === chosen);
  return { hasSel: on.some(Boolean), on };
}

/** 展示给用户的选项：提议题不追加通用「其他」，其余题型没有时补一项「其他」（AUD-55） */
export function displayOptions(type: string, options: Option[]): Option[] {
  if (type === "提议题" || type === "提议") return options;
  return options.some((o) => o.key === OTHER) ? options : [...options, { key: OTHER, label: "其他" }];
}

/** 页脚右侧、下一题按钮不可点时的说明 */
export function optionBlockedHint(q: { hasOptions: boolean; other: boolean }): string {
  return q.hasOptions && !q.other ? "请先选一项" : "请先写下回答";
}
