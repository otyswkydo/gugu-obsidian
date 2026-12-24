// 日历图例：事件和时间块用黑白灰分层，不用图例解释；只在当天有固定时刻提醒线时显示「提醒」。
export const LEGEND = [{ key: "rem", label: "提醒" }] as const;

export function renderLegend(el: HTMLElement, showReminder = true) {
  const box = el.createDiv({ cls: "lh-cal-legend", attr: { "aria-label": "图例" } });
  if (showReminder) {
    for (const l of LEGEND) {
      const s = box.createSpan({ cls: `k-${l.key}` });
      s.createEl("i", { cls: "lh-cal-dot", attr: { "aria-hidden": "true" } });
      s.appendText(l.label);
    }
  }
  return box;
}
