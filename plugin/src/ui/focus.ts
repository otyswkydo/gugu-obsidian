// 浮层焦点锁定（参考 Radix Primitives FocusScope，MIT）与复合控件漫游焦点（参考 W3C ARIA APG / React Aria，Apache-2.0）：
//   1. 打开浮层时把焦点移进第一个可操作元素；Tab / Shift+Tab 在浮层内循环不跑出去；
//      多层浮层嵌套时只由最顶层响应 Esc 和 Tab；关闭时把焦点还给触发按钮（重画后也能找回）。
//   2. 分段条、单选列表、1–5 量表、格式工具栏、星级评分等共用 rovingGroup：
//      整组只占一个 Tab 停靠点，方向键和 Home / End 在组内移动焦点（跳过禁用与隐藏项）。

const FOCUSABLE = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled):not([type='hidden'])",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

const isVisible = (el: HTMLElement): boolean => {
  if ((el as HTMLElement & { inert?: boolean }).inert) return false;
  if (el.hasAttribute("hidden") || el.closest("[hidden], .is-hidden, [inert]")) return false;
  if (el.style.display === "none" || el.style.visibility === "hidden") return false;
  if (typeof getComputedStyle === "function") {
    try {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
    } catch { /* 非真实窗口环境忽略 */ }
  }
  return true;
};

// 最近一次操作是鼠标/触摸还是键盘：鼠标点开浮层时不把焦点放到按钮上（否则 Chromium 会给按钮画焦点框）
let pointerLast = false;
if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", () => { pointerLast = true; }, true);
  document.addEventListener("keydown", () => { pointerLast = false; }, true);
}
const typable = (el: HTMLElement) => el.matches("input, textarea, select, [contenteditable='true']");

/** 返回容器内按 DOM 顺序排列、可见且未禁用的可 Tab 元素（参考 Radix FocusScope getTabbableCandidates） */
export function getTabbables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => isVisible(el) && !(el as HTMLButtonElement).disabled);
}

/** 打开时先落在能操作的东西上：标题、说明旁边的 ⓘ 排在前面也跳过，没有别的才用它 */
function firstAction(root: HTMLElement): HTMLElement | undefined {
  const all = getTabbables(root);
  return all.find((el) => !el.matches(".lh-info")) ?? all[0];
}

/** 把焦点放进浮层的第一个可操作元素（优先用 preferred）；找不到可操作元素时聚焦浮层自身。
 *  鼠标点开时只聚焦输入框，按钮之类改为聚焦浮层自身，Tab 一下仍能到第一个按钮 */
export function focusFirst(root: HTMLElement, preferred?: HTMLElement | null): HTMLElement {
  const pick = preferred && root.contains(preferred) && isVisible(preferred) && !(preferred as HTMLButtonElement).disabled
    ? preferred
    : firstAction(root);
  const target = pick && (!pointerLast || typable(pick)) ? pick : root;
  if (target === root && root.getAttribute("tabindex") === null) root.tabIndex = -1;
  target.focus?.({ preventScroll: true });
  return target;
}

/** 每个窗口的活跃焦点域栈（参考 Radix focusScopesStack）：只有栈顶浮层接管 Tab 锁定与 Esc */
const scopeStacks = new WeakMap<Document, HTMLElement[]>();
const stackOf = (doc: Document): HTMLElement[] => {
  let stack = scopeStacks.get(doc);
  if (!stack) scopeStacks.set(doc, stack = []);
  return stack;
};
const isTopScope = (doc: Document, el: HTMLElement): boolean => {
  const stack = scopeStacks.get(doc);
  return !!stack && stack[stack.length - 1] === el;
};

export interface OverlayFocusOpts {
  /** 触发按钮（Esc 关闭或显式关闭时把焦点还给它；不传则记下打开时的 activeElement） */
  trigger?: HTMLElement | null;
  /** 优先聚焦的元素（不传则自动找第一个可操作元素） */
  initialFocus?: HTMLElement | null;
  /** 不在打开时主动移动焦点（例如仅靠异步渲染后再聚焦） */
  skipInitialFocus?: boolean;
  /** 是否在浮层内锁定 Tab / Shift+Tab（默认 true，参考 Radix FocusScope trapped + loop） */
  trap?: boolean;
  /** Esc 关闭回调（若提供，则在 document capture 阶段由栈顶浮层监听 Escape） */
  onEscape?: () => void;
  /** 点外面关闭回调（若提供，则在 document capture 阶段监听 pointerdown） */
  onOutside?: (e: PointerEvent) => void;
  /** 点外面时忽略这些元素（例如触发按钮本身） */
  ignoreOutside?: (HTMLElement | null | undefined)[];
}

/** 统一接管浮层的打开聚焦、Tab 焦点锁定、栈顶 Esc、点外面关闭与焦点归还 */
export function setupOverlayFocus(el: HTMLElement, opts: OverlayFocusOpts = {}): (restoreFocus?: boolean) => void {
  const doc = el.ownerDocument ?? document;
  const trigger = opts.trigger ?? (doc.activeElement as HTMLElement | null);
  const findTrigger = rememberTrigger(trigger);
  const trap = opts.trap !== false;
  const stack = stackOf(doc);
  const existing = stack.indexOf(el);
  if (existing >= 0) stack.splice(existing, 1);
  stack.push(el);

  if (!opts.skipInitialFocus) {
    const active = doc.activeElement as HTMLElement | null;
    if (opts.initialFocus || !active || !el.contains(active)) focusFirst(el, opts.initialFocus);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing || !isTopScope(doc, el)) return;
    if (e.key === "Escape" && opts.onEscape) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation?.();
      opts.onEscape();
      return;
    }
    if (e.key === "Tab" && trap && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const list = getTabbables(el);
      if (!list.length) {
        e.preventDefault();
        if (el.getAttribute("tabindex") === null) el.tabIndex = -1;
        el.focus?.({ preventScroll: true });
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = doc.activeElement as HTMLElement | null;
      if (!active || !el.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus?.({ preventScroll: true });
        return;
      }
      if (e.shiftKey && (active === first || active === el)) {
        e.preventDefault();
        last.focus?.({ preventScroll: true });
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus?.({ preventScroll: true });
      }
    }
  };

  const onPointer = (e: PointerEvent) => {
    if (!isTopScope(doc, el)) return;
    const target = e.target as Node | null;
    if (!target || el.contains(target)) return;
    if (opts.ignoreOutside?.some((ig) => ig && ig.contains(target))) return;
    opts.onOutside?.(e);
  };

  const listenKey = !!opts.onEscape || trap;
  if (listenKey) doc.addEventListener?.("keydown", onKey, true);
  if (opts.onOutside) doc.addEventListener?.("pointerdown", onPointer, true);

  let cleaned = false;
  return (restoreFocus = false) => {
    if (cleaned) return;
    cleaned = true;
    const idx = stack.lastIndexOf(el);
    if (idx >= 0) stack.splice(idx, 1);
    if (listenKey) doc.removeEventListener?.("keydown", onKey, true);
    if (opts.onOutside) doc.removeEventListener?.("pointerdown", onPointer, true);
    if (restoreFocus) {
      const target = findTrigger();
      if (target?.isConnected) target.focus?.({ preventScroll: true });
    }
  };
}

/** 记住触发按钮；它被重画掉（isConnected 为 false）时，按同样的标签名 + aria-label（没有就用文字）在页面里找回新的那个（AUD-40 回归 N2） */
export function rememberTrigger(el: HTMLElement | null): () => HTMLElement | null {
  if (!el) return () => null;
  const doc = el.ownerDocument;
  const tag = el.tagName;
  const label = typeof el.getAttribute === "function" ? el.getAttribute("aria-label") : null;
  const text = el.textContent?.trim() ?? "";
  return () => {
    if (el.isConnected) return el;
    if (typeof doc?.querySelectorAll !== "function") return null;
    const same = Array.from(doc.querySelectorAll<HTMLElement>(tag)).filter((x) => (label ? x.getAttribute("aria-label") === label : (x.textContent?.trim() ?? "") === text));
    return same.length === 1 ? same[0] : null;
  };
}

export interface RovingOpts {
  /** 组内可漫游的子元素选择器（默认 button 与带 role 的交互元素） */
  selector?: string;
  /** 方向键方向：horizontal（←/→）、vertical（↑/↓）、both（四向） */
  orientation?: "horizontal" | "vertical" | "both";
  /** 首尾循环（默认 true） */
  loop?: boolean;
  /** 方向键移动后是否自动触发选中（W3C APG RadioGroup 为 true，Toolbar / 手动 Tabs 为 false） */
  activateOnFocus?: boolean;
  /** 自定义激活回调（提供时替代 item.click()） */
  onActivate?: (item: HTMLElement) => void;
  /** 判断当前选中项（默认检查 aria-checked/aria-selected/aria-pressed="true" 或 .is-on） */
  isActive?: (item: HTMLElement) => boolean;
}

const defaultIsActive = (el: HTMLElement) =>
  el.getAttribute("aria-checked") === "true"
  || el.getAttribute("aria-selected") === "true"
  || el.getAttribute("aria-pressed") === "true"
  || el.classList?.contains("is-on")
  || el.dataset?.state === "on";

const isEnabledItem = (el: HTMLElement) =>
  isVisible(el) && !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true";

/** 复合控件的漫游 tabindex（W3C ARIA APG / React Aria）：
 *  同组只保留一个 tabindex="0"，方向键 + Home / End 在可用项间移动焦点。返回 sync() 供外部状态变更后重算。 */
export function rovingGroup(root: HTMLElement, opts: RovingOpts = {}): { sync: (preferred?: HTMLElement | null) => void; destroy: () => void } {
  const selector = opts.selector ?? "button, [role='radio'], [role='tab'], [role='menuitem']";
  const orientation = opts.orientation ?? "horizontal";
  const loop = opts.loop !== false;
  const isActive = opts.isActive ?? defaultIsActive;

  const allItems = () => (typeof root.querySelectorAll === "function" ? Array.from(root.querySelectorAll<HTMLElement>(selector)) : []);
  const items = () => allItems().filter(isEnabledItem);

  const setTabStop = (target: HTMLElement | null) => {
    for (const el of allItems()) {
      el.setAttribute?.("tabindex", el === target ? "0" : "-1");
    }
  };

  const sync = (preferred?: HTMLElement | null) => {
    const enabled = items();
    if (!enabled.length) return;
    const pick = (preferred && enabled.includes(preferred) ? preferred : null)
      ?? enabled.find(isActive)
      ?? enabled.find((el) => el.getAttribute("tabindex") === "0")
      ?? enabled[0];
    setTabStop(pick);
  };

  const onFocusIn = (e: FocusEvent) => {
    const t = e.target as HTMLElement | null;
    if (!t) return;
    const enabled = items();
    const item = enabled.find((el) => el === t || el.contains(t));
    if (item) setTabStop(item);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const enabled = items();
    if (!enabled.length) return;
    const active = (root.ownerDocument ?? document).activeElement as HTMLElement | null;
    const cur = enabled.findIndex((el) => el === active || (active && el.contains(active)));
    if (cur < 0) return;

    const allowH = orientation === "horizontal" || orientation === "both";
    const allowV = orientation === "vertical" || orientation === "both";
    let next = -1;
    if ((allowH && e.key === "ArrowRight") || (allowV && e.key === "ArrowDown")) {
      next = cur + 1 < enabled.length ? cur + 1 : (loop ? 0 : cur);
    } else if ((allowH && e.key === "ArrowLeft") || (allowV && e.key === "ArrowUp")) {
      next = cur - 1 >= 0 ? cur - 1 : (loop ? enabled.length - 1 : cur);
    } else if (e.key === "Home") {
      next = 0;
    } else if (e.key === "End") {
      next = enabled.length - 1;
    } else {
      return;
    }

    e.preventDefault();
    const target = enabled[next];
    if (!target) return;
    setTabStop(target);
    target.focus?.({ preventScroll: true });
    if (opts.activateOnFocus) {
      if (opts.onActivate) opts.onActivate(target);
      else target.click?.();
    }
  };

  root.addEventListener?.("focusin", onFocusIn);
  root.addEventListener?.("keydown", onKeyDown);
  sync();

  return {
    sync,
    destroy() {
      root.removeEventListener?.("focusin", onFocusIn);
      root.removeEventListener?.("keydown", onKeyDown);
    },
  };
}
