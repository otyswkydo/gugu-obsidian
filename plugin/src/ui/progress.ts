// 进度条（参考 Radix Primitives Progress，MIT）：
//   标准 role="progressbar"、aria-valuemin / aria-valuemax / aria-valuenow，
//   data-state="loading | complete | indeterminate"，指示条用 transform: translateX 过渡避免触发布局。

export interface ProgressOpts {
  max?: number;
  cls?: string;
  indicatorCls?: string;
  label?: string;
  decorative?: boolean;
}

/** 同步进度条的 ARIA 属性、data-state 与指示条位置 */
export function setProgress(root: HTMLElement, value: number | null, max = 100) {
  const safeMax = max > 0 ? max : 100;
  root.setAttribute("aria-valuemax", String(safeMax));
  root.setAttribute("data-max", String(safeMax));
  const indicator = root.querySelector<HTMLElement>(".ls-progress-indicator");
  if (value === null || Number.isNaN(value)) {
    root.removeAttribute("aria-valuenow");
    root.removeAttribute("data-value");
    root.setAttribute("data-state", "indeterminate");
    if (indicator) indicator.style.transform = "translateX(-100%)";
    return;
  }
  const clamped = Math.max(0, Math.min(safeMax, value));
  const pct = Math.round((clamped / safeMax) * 100);
  root.setAttribute("aria-valuenow", String(clamped));
  root.setAttribute("data-value", String(clamped));
  root.setAttribute("data-state", clamped >= safeMax ? "complete" : "loading");
  if (indicator) indicator.style.transform = `translateX(-${100 - pct}%)`;
}

/** 创建统一进度条；decorative=true 时仅作视觉展示（旁边已有文字百分比时避免读屏重复） */
export function progressBar(parent: HTMLElement, value: number | null, opts: ProgressOpts = {}): HTMLElement {
  const max = opts.max ?? 100;
  const attr: Record<string, string> = opts.decorative
    ? { "aria-hidden": "true" }
    : { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(max), ...(opts.label ? { "aria-label": opts.label } : {}) };
  const root = parent.createDiv({ cls: `ls-progress${opts.cls ? " " + opts.cls : ""}`, attr });
  root.createDiv({ cls: `ls-progress-indicator${opts.indicatorCls ? " " + opts.indicatorCls : ""}` });
  setProgress(root, value, max);
  return root;
}
