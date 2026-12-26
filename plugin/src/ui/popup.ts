import { setupOverlayFocus } from "./focus";
import { trackOverlay } from "./overlays";
import { hideTooltips, tooltipScope } from "./tooltip";
// 点一下弹出的小层（日历的「换到哪天」「加一件事」、日期选择、说明气泡等）。
// 动效与定位参考 Radix Primitives Popover（--radix-popover-content-transform-origin / data-side / data-state，MIT）
// 与 shadcn/ui Popover（fade-out + zoom-out-95 退场，MIT）。
// 有 popover 就用（最上层、点别处自动关，iOS 18.3 起）；没有就用一个固定定位的层，自己处理点别处关闭。
// 手机或窄窗口（<700px，和窄档容器查询、syncCompact 同口径）时，浮层改成从底部升起的弹层
export const isSheet = () => document.body.classList.contains("ls-compact") || window.innerWidth < 700;

/** body 上的 ls-compact：手机，或 iPad 窄分屏（窗口 < 700）。手机版式（底部弹层、44px 触控区）的 CSS 都挂在它上面；iPad 宽屏走桌面版式 */
export function syncCompact() {
  const b = document.body;
  b.toggleClass("ls-compact", b.hasClass("is-phone") || (b.hasClass("is-mobile") && window.innerWidth < 700));
}

const reduceMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const EXIT_FALLBACK_MS = 160;

/** 根据触发元素与浮层坐标计算朝向和展开原点（参考 Radix --radix-popover-content-transform-origin） */
export function computePopOrigin(
  anchor: { left: number; right: number; top: number; bottom: number },
  pop: { left: number; top: number; width: number; height: number },
): { side: "top" | "bottom" | "left" | "right"; origin: string } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));
  const ax = (anchor.left + anchor.right) / 2;
  const ay = (anchor.top + anchor.bottom) / 2;
  let side: "top" | "bottom" | "left" | "right";
  if (pop.top >= anchor.bottom - 2) side = "bottom";
  else if (pop.top + pop.height <= anchor.top + 2) side = "top";
  else if (pop.left >= anchor.right - 2) side = "right";
  else if (pop.left + pop.width <= anchor.left + 2) side = "left";
  else side = pop.top + pop.height / 2 >= ay ? "bottom" : "top";

  const ox = side === "right" ? 0 : side === "left" ? pop.width : clamp(ax - pop.left, 0, pop.width);
  const oy = side === "bottom" ? 0 : side === "top" ? pop.height : clamp(ay - pop.top, 0, pop.height);
  return { side, origin: `${ox}px ${oy}px` };
}

let open: { el: HTMLElement | null; close: (refocus?: boolean, immediate?: boolean) => void } | null = null;

export function closePopup() {
  open?.close(false, true);
}

/** 若指定容器（如 .modal-container）内存在当前打开的二级浮层，关闭它并归还焦点给触发按钮；用于拦截 Obsidian Modal 的 Esc 穿透 */
export function closeNestedPopup(container: HTMLElement | null): boolean {
  if (!container || !open?.el || !container.contains(open.el)) return false;
  open.close(true, false);
  return true;
}

/** 供同级浮层（如 openDropdown）共享互斥槽位：开一个时自动关闭前一个 */
export function claimActivePopup(close: (refocus?: boolean, immediate?: boolean) => void, el: HTMLElement | null = null): () => void {
  open?.close(false, true);
  const entry = { el, close };
  open = entry;
  return () => {
    if (open === entry) open = null;
  };
}

/** 浮层挂载点：若触发元素位于 Obsidian Modal 内，挂在 .modal-container 内，避免被 Modal 焦点陷阱抢回焦点 */
export function popupHost(anchor: HTMLElement): HTMLElement {
  const doc = anchor.ownerDocument ?? document;
  return (typeof anchor.closest === "function" ? anchor.closest<HTMLElement>(".modal-container") : null) ?? doc.body;
}

export interface PopupOpts {
  side?: boolean;
  alignEnd?: boolean;
  sheet?: boolean;
  point?: { x: number; y: number } | null;
  initialFocus?: HTMLElement | null;
  onClose?: () => void;
}

export function popup(
  anchor: HTMLElement,
  cls: string,
  label: string,
  build: (el: HTMLElement, close: (refocus?: boolean) => void) => void,
  opts: PopupOpts = {},
): HTMLElement {
  open?.close(false, true);
  hideTooltips(anchor.ownerDocument);
  const native = typeof HTMLElement !== "undefined" && Object.prototype.hasOwnProperty.call(HTMLElement.prototype, "popover");
  const el = popupHost(anchor).createDiv({ cls: `ls-surface lh-popup ${cls}${opts.sheet ? " is-sheet" : ""}`, attr: { role: "dialog", "aria-label": label, "data-state": "open" } });
  tooltipScope(el);
  if (native) el.setAttribute("popover", "auto");
  const trackExpanded = anchor.hasAttribute("aria-haspopup") || anchor.hasAttribute("aria-expanded");
  if (trackExpanded) anchor.setAttribute("aria-expanded", "true");
  let closed = false;
  const win = el.ownerDocument.defaultView ?? window; // 触发按钮可能在独立窗口里：尺寸、滚动都看那个窗口
  let cleanupFocus: ((restore?: boolean) => void) | null = null;
  const untrack = trackOverlay(el.ownerDocument, () => close(false, true));
  const finishRemove = () => {
    if (native && el.isConnected && el.matches(":popover-open")) (el as HTMLElement & { hidePopover(): void }).hidePopover();
    el.remove();
  };
  const close = (refocus = true, immediate = false) => {
    if (closed) return;
    closed = true;
    untrack();
    if (open?.el === el) open = null;
    win.removeEventListener("resize", reposition);
    win.removeEventListener("scroll", reposition, true);
    resize?.disconnect();
    if (trackExpanded && anchor.isConnected) anchor.setAttribute("aria-expanded", "false");
    opts.onClose?.();
    cleanupFocus?.(refocus);
    const alreadyHidden = native && (!el.isConnected || !el.matches(":popover-open"));
    if (immediate || alreadyHidden || reduceMotion()) {
      finishRemove();
      return;
    }
    // 退场动画（参考 shadcn Popover data-[state=closed]:animate-out fade-out zoom-out-95）
    el.dataset.state = "closed";
    el.inert = true;
    el.style.pointerEvents = "none";
    let removed = false;
    const done = () => {
      if (removed) return;
      removed = true;
      el.removeEventListener("animationend", onEnd);
      window.clearTimeout(timer);
      finishRemove();
    };
    const onEnd = (e: AnimationEvent) => { if (e.target === el) done(); };
    const timer = window.setTimeout(done, EXIT_FALLBACK_MS);
    el.addEventListener("animationend", onEnd);
  };
  const reposition = () => {
    if (anchor.isConnected) place(el, anchor, opts.side, opts.alignEnd, opts.point);
    else close(false, true);
  };
  /** 打开以后内容变高（事件浮层里展开月历）：往上挪到整个看得见，比窗口还高就在里面滚 */
  const keepIn = () => {
    const bottom = usableBottom(el.ownerDocument) - 8;
    if (el.getBoundingClientRect().top + el.offsetHeight <= bottom + 1) return;
    el.style.maxBlockSize = `${bottom - 8}px`;
    el.style.overflowY = "auto";
    el.style.top = `${Math.max(8, bottom - el.offsetHeight)}px`;
  };
  const resize = typeof ResizeObserver === "undefined" || opts.sheet ? null : new ResizeObserver(opts.alignEnd ? reposition : keepIn);
  build(el, (refocus) => close(refocus));
  if (native) {
    (el as HTMLElement & { showPopover(): void }).showPopover();
    el.addEventListener("toggle", (e) => (e as Event & { newState?: string }).newState === "closed" && close(false, true));
  }
  if (opts.sheet) {
    el.dataset.side = "bottom";
    el.style.setProperty("--ls-pop-origin", "50% 100%");
  } else {
    reposition();
    if (opts.alignEnd) {
      win.addEventListener("resize", reposition);
      win.addEventListener("scroll", reposition, true);
      resize?.observe(anchor);
      if (anchor.parentElement) resize?.observe(anchor.parentElement);
    }
    resize?.observe(el);
  }
  cleanupFocus = setupOverlayFocus(el, {
    trigger: anchor,
    initialFocus: opts.initialFocus,
    trap: true,
    onEscape: () => close(true),
    onOutside: native ? undefined : () => close(false),
    ignoreOutside: [anchor],
  });
  open = { el, close };
  return el;
}

/** 浮层能用到的最低处：窗口底边，Obsidian 状态栏露着时到状态栏上沿为止（AUD-66） */
export function usableBottom(doc: Document | undefined = typeof document !== "undefined" ? document : undefined) {
  const vh = doc?.documentElement?.clientHeight || (typeof window !== "undefined" ? window.innerHeight : 0);
  const bar = typeof doc?.querySelector === "function" ? doc.querySelector<HTMLElement>(".status-bar") : null;
  const top = bar && bar.offsetParent !== null ? bar.getBoundingClientRect().top : vh;
  return top > vh / 2 ? Math.min(vh, top) : vh;
}

function applyOrigin(el: HTMLElement, anchor: DOMRect, left: number, top: number, width: number, height: number) {
  const { side, origin } = computePopOrigin(anchor, { left, top, width, height });
  el.dataset.side = side;
  el.style.setProperty("--ls-pop-origin", origin);
}

function place(el: HTMLElement, anchor: HTMLElement, side = false, alignEnd = false, point?: { x: number; y: number } | null) {
  const a = anchor.getBoundingClientRect();
  const doc = el.ownerDocument;
  const vw = doc.documentElement.clientWidth;
  const vh = usableBottom(doc);
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (alignEnd) {
    const naturalHeight = Math.max(h, el.scrollHeight + h - el.clientHeight);
    const position = endAlignedPopup(a, w, naturalHeight, vw, vh);
    el.style.maxBlockSize = `${position.maxHeight}px`;
    el.style.left = `${position.left}px`;
    el.style.top = `${position.top}px`;
    applyOrigin(el, a, position.left, position.top, w, Math.min(naturalHeight, position.maxHeight));
    return;
  }
  if (side) {
    const pos = sidePopup(a, w, h, vw, vh, point);
    if (pos.maxInlineSize !== undefined) el.style.maxInlineSize = `${pos.maxInlineSize}px`;
    if (pos.maxBlockSize !== undefined) el.style.maxBlockSize = `${pos.maxBlockSize}px`;
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    applyOrigin(el, a, pos.left, pos.top, pos.maxInlineSize ?? w, pos.maxBlockSize ?? h);
    return;
  }
  let left = Math.min(a.left, vw - w - 8);
  if (left < 8) left = 8;
  let top = a.bottom + 6;
  if (top + h > vh - 8) top = a.top - h - 6 >= 8 ? a.top - h - 6 : Math.max(8, vh - h - 8);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  applyOrigin(el, a, left, top, w, h);
}

export interface SideRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
}

/** 日历事件/时间块浮层定位：窄块放两侧，日视图通栏宽块不再扔到最左盖住侧栏，改为贴着点击位置或块内右侧 */
export function sidePopup(
  anchor: SideRect,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  point?: { x: number; y: number } | null,
): { left: number; top: number; maxInlineSize?: number; maxBlockSize?: number } {
  const edge = 8;
  const gap = 8;
  const right = viewportWidth - anchor.right - 16;
  const left = anchor.left - 16;
  const wide = anchor.width > Math.min(360, viewportWidth * 0.45);
  if (right >= Math.min(244, width)) {
    const maxInlineSize = Math.min(width, right);
    return {
      maxInlineSize,
      left: anchor.right + gap,
      top: Math.max(edge, Math.min(anchor.top, viewportHeight - height - edge)),
    };
  }
  if (wide) {
    const minLeft = Math.max(edge, anchor.left + gap);
    const maxLeft = Math.max(minLeft, viewportWidth - width - edge);
    let targetLeft: number;
    if (point) {
      targetLeft = point.x + 12 + width <= viewportWidth - edge ? point.x + 12 : point.x - width - 12;
    } else {
      targetLeft = viewportWidth - width - 24;
    }
    const targetTop = point ? point.y - 24 : anchor.top;
    return {
      left: Math.max(minLeft, Math.min(targetLeft, maxLeft)),
      top: Math.max(edge, Math.min(targetTop, viewportHeight - height - edge)),
    };
  }
  if (left >= Math.min(244, width)) {
    const maxInlineSize = Math.min(width, left);
    return {
      maxInlineSize,
      left: anchor.left - maxInlineSize - gap,
      top: Math.max(edge, Math.min(anchor.top, viewportHeight - height - edge)),
    };
  }
  const below = viewportHeight - anchor.bottom - 16;
  const above = anchor.top - 16;
  return {
    maxBlockSize: Math.min(height, Math.max(48, below, above)),
    left: Math.max(edge, Math.min(anchor.right - width, viewportWidth - width - edge)),
    top: Math.max(edge, below >= height ? anchor.bottom + gap : anchor.top - height - gap),
  };
}

export function endAlignedPopup(anchor: { right: number; top: number; bottom: number }, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  const gap = 6;
  const edge = 8;
  const maxAvail = Math.max(0, viewportHeight - edge * 2);
  const below = Math.min(maxAvail, viewportHeight - anchor.bottom - gap - edge);
  const above = Math.min(maxAvail, anchor.top - gap - edge);
  const flip = height > below && above > below;
  const top = Math.max(edge, flip ? anchor.top - gap - Math.min(height, Math.max(0, above)) : anchor.bottom + gap);
  const maxHeight = Math.max(0, flip ? above : Math.min(below, viewportHeight - edge - top));
  return {
    left: Math.max(edge, Math.min(anchor.right - width, viewportWidth - width - edge)),
    top,
    maxHeight,
  };
}
