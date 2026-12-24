import { setIcon } from "obsidian";
import { setupOverlayFocus } from "./focus";
import { trackOverlay } from "./overlays";
import { claimActivePopup, computePopOrigin, endAlignedPopup, popupHost, usableBottom } from "./popup";
import { hideTooltips, tooltipScope } from "./tooltip";
// 自定义下拉菜单与「⋯」菜单（与 popup.ts 共用浮层互斥、定位、展开原点、进退场与 ls-surface 令牌；
// 参考 Radix Primitives DropdownMenu + shadcn/ui Dropdown Menu，MIT）：
//   键盘：↓/↑ 移动（跳过禁用项）、Home/End、字母/前缀首字跳转（500ms 缓冲）、Enter/Space 选中、Tab 关闭、Esc 关闭并归还焦点；
//   鼠标：pointermove 同步 [data-highlighted] 与焦点，避免悬停和键盘双高亮；
//   动效：transform-origin 跟随触发按钮方向，data-state="open|closed" 进退场。
export interface DropdownItem {
  label: string;
  /** 前面打勾（当前项） */
  checked?: boolean;
  /** 禁用项：不可点、键盘跳过 */
  disabled?: boolean;
  /** 后面的灰字 */
  meta?: string;
  /** 后面的橙红小标签 */
  pill?: string;
  /** 分隔线（其他字段忽略） */
  separator?: boolean;
  onSelect?: () => void;
}

const TYPEAHEAD_MS = 500;
const EXIT_FALLBACK_MS = 160;
const reduceMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let closeCurrent: ((immediate?: boolean) => void) | null = null;

export function closeDropdown() {
  closeCurrent?.(true);
  closeCurrent = null;
}

export function openDropdown(anchor: HTMLElement, items: DropdownItem[], opts: { cls?: string; label?: string } = {}): HTMLElement {
  closeDropdown();
  // 触发按钮在带提示的卡片里时，卡片的提示还开着、会盖在菜单上（菜单像是一移过去就没了）
  hideTooltips(anchor.ownerDocument);
  const doc = anchor.ownerDocument ?? document;
  const canFixed = typeof window !== "undefined" && typeof document !== "undefined" && typeof anchor.getBoundingClientRect === "function" && typeof doc.body?.createDiv === "function";
  const native = canFixed && typeof HTMLElement !== "undefined" && Object.prototype.hasOwnProperty.call(HTMLElement.prototype, "popover");
  const host = canFixed ? popupHost(anchor) : (anchor.parentElement ?? doc.body);
  const hasRadio = items.some((x) => !x.separator && x.checked !== undefined);
  const alignEnd = opts.cls?.includes("lh-pf-dd-more") ?? false;
  const menu = host.createDiv({
    cls: "ls-surface lh-pf-dd" + (canFixed ? " is-fixed" : "") + (opts.cls ? " " + opts.cls : ""),
    attr: { role: "menu", "aria-label": opts.label ?? "", "data-state": "open", "data-side": "bottom" },
  });
  if (canFixed) tooltipScope(menu);
  if (native) menu.setAttribute("popover", "auto");
  menu.style.setProperty("--ls-pop-origin", alignEnd ? "right top" : "left top");
  // 菜单挂在触发按钮旁边（定位用）：菜单里的点击、按下到此为止，不冒泡成「点了外面的卡片或行」
  for (const type of ["click", "pointerdown"]) menu.addEventListener(type, (e) => e.stopPropagation());

  const entries: { btn: HTMLButtonElement; item: DropdownItem; text: string }[] = [];
  const enabled = () => entries.filter((e) => !e.item.disabled);
  const highlight = (btn: HTMLButtonElement | null, moveFocus = true) => {
    for (const e of entries) {
      if (e.btn === btn) e.btn.setAttribute("data-highlighted", "");
      else e.btn.removeAttribute("data-highlighted");
    }
    if (btn && moveFocus) btn.focus?.({ preventScroll: true });
  };

  for (const it of items) {
    if (it.separator) {
      menu.createEl("hr", { attr: { role: "separator" } });
      continue;
    }
    const role = hasRadio ? "menuitemradio" : "menuitem";
    const b = menu.createEl("button", {
      cls: "lh-pf-dd-item",
      attr: {
        type: "button",
        role,
        tabindex: "-1",
        ...(hasRadio ? { "aria-checked": String(!!it.checked) } : {}),
        ...(it.disabled ? { "aria-disabled": "true", "data-disabled": "" } : {}),
      },
    });
    if (it.disabled) b.disabled = true;
    const ck = b.createSpan({ cls: "lh-pf-dd-ck", attr: { "aria-hidden": "true" } });
    if (it.checked) setIcon(ck, "check");
    b.createSpan({ cls: "lh-pf-dd-label", text: it.label });
    if (it.meta) b.createSpan({ cls: "lh-meta", text: it.meta });
    if (it.pill) b.createSpan({ cls: "ls-tag ls-tag-alert lh-pf-dd-pill", text: it.pill });
    b.addEventListener("pointermove", (e) => {
      if (it.disabled || (e as PointerEvent).pointerType === "touch") return;
      if (b.hasAttribute("data-highlighted")) return;
      highlight(b, true);
    });
    b.addEventListener("pointerleave", (e) => {
      if ((e as PointerEvent).pointerType === "touch") return;
      if (b.hasAttribute("data-highlighted")) {
        b.removeAttribute("data-highlighted");
        menu.tabIndex = -1;
        menu.focus?.({ preventScroll: true });
      }
    });
    b.addEventListener("focus", () => { if (!it.disabled) highlight(b, false); });
    b.onclick = () => {
      if (it.disabled) return;
      close(false, false);
      it.onSelect?.();
    };
    entries.push({ btn: b, item: it, text: it.label.trim().toLowerCase() });
  }

  const finishRemove = () => {
    if (native && menu.isConnected && menu.matches(":popover-open")) (menu as HTMLElement & { hidePopover(): void }).hidePopover();
    menu.remove();
  };

  const placeMenu = () => {
    if (!canFixed) return;
    if (!anchor.isConnected) return void close(false, true);
    const a = anchor.getBoundingClientRect();
    const vw = doc.documentElement?.clientWidth || window.innerWidth;
    const vh = usableBottom(doc);
    const w = menu.offsetWidth || 200;
    const h = menu.offsetHeight || 120;
    if (alignEnd) {
      const naturalHeight = Math.max(h, menu.scrollHeight + h - menu.clientHeight);
      const pos = endAlignedPopup(a, w, naturalHeight, vw, vh);
      menu.style.maxBlockSize = `${pos.maxHeight}px`;
      menu.style.left = `${pos.left}px`;
      menu.style.top = `${pos.top}px`;
      const { side, origin } = computePopOrigin(a, { left: pos.left, top: pos.top, width: w, height: Math.min(naturalHeight, pos.maxHeight) });
      menu.dataset.side = side;
      menu.style.setProperty("--ls-pop-origin", origin);
      return;
    }
    const edge = 8;
    const gap = 6;
    const left = Math.max(edge, Math.min(a.left, vw - w - edge));
    const below = vh - a.bottom - gap - edge;
    const above = a.top - gap - edge;
    const flip = h > below && above > below;
    const maxHeight = Math.max(80, Math.min(vh - edge * 2, flip ? above : below));
    const top = Math.max(edge, flip ? a.top - gap - Math.min(h, maxHeight) : a.bottom + gap);
    menu.style.maxBlockSize = `${Math.min(maxHeight, vh - edge - top)}px`;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    const { side, origin } = computePopOrigin(a, { left, top, width: w, height: Math.min(h, maxHeight) });
    menu.dataset.side = side;
    menu.style.setProperty("--ls-pop-origin", origin);
  };

  if (native) {
    (menu as HTMLElement & { showPopover(): void }).showPopover();
    menu.addEventListener("toggle", (e) => (e as Event & { newState?: string }).newState === "closed" && close(false, true));
  }
  if (canFixed) {
    placeMenu();
    window.addEventListener("resize", placeMenu);
    window.addEventListener("scroll", placeMenu, true);
  } else if (typeof window !== "undefined" && typeof menu.getBoundingClientRect === "function") {
    // 兼容测试环境的轻量翻转
    const ar = anchor.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const vh = doc.documentElement?.clientHeight || window.innerHeight;
    if (mr.height > 0 && ar.bottom + mr.height + 8 > vh && ar.top > mr.height + 8) {
      menu.dataset.side = "top";
      menu.style.setProperty("--ls-pop-origin", alignEnd ? "right bottom" : "left bottom");
    }
  }

  anchor.setAttribute("aria-expanded", "true");
  let closed = false;
  let search = "";
  let searchTimer: number | undefined;
  const clearSearch = () => {
    search = "";
    if (searchTimer !== undefined) {
      window.clearTimeout(searchTimer);
      searchTimer = undefined;
    }
  };
  let cleanupFocus: ((restore?: boolean) => void) | null = null;
  const untrack = trackOverlay(doc, () => close(false, true));
  let releaseActive: (() => void) | null = null;

  const close = (refocus: boolean, immediate = false) => {
    if (closed) return;
    closed = true;
    clearSearch();
    untrack();
    releaseActive?.();
    releaseActive = null;
    if (canFixed) {
      window.removeEventListener("resize", placeMenu);
      window.removeEventListener("scroll", placeMenu, true);
    }
    menu.removeEventListener("keydown", key);
    if (anchor.isConnected) anchor.setAttribute("aria-expanded", "false");
    if (closeCurrent === dispose) closeCurrent = null;
    cleanupFocus?.(refocus);
    const alreadyHidden = native && (!menu.isConnected || !menu.matches(":popover-open"));
    if (immediate || alreadyHidden || reduceMotion()) {
      finishRemove();
      return;
    }
    menu.dataset.state = "closed";
    menu.inert = true;
    menu.style.pointerEvents = "none";
    let removed = false;
    const done = () => {
      if (removed) return;
      removed = true;
      menu.removeEventListener("animationend", onEnd);
      window.clearTimeout(timer);
      finishRemove();
    };
    const onEnd = (e: AnimationEvent) => { if (e.target === menu) done(); };
    const timer = window.setTimeout(done, EXIT_FALLBACK_MS);
    menu.addEventListener("animationend", onEnd);
  };
  const dispose = (immediate = false) => close(false, immediate);
  releaseActive = claimActivePopup((refocus, immediate) => close(!!refocus, !!immediate), menu);

  const key = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const list = enabled();
    const active = doc.activeElement as HTMLButtonElement | null;
    const i = list.findIndex((x) => x.btn === active || x.btn.hasAttribute("data-highlighted"));
    const go = (n: number) => {
      if (!list.length) return;
      e.preventDefault();
      highlight(list[((n % list.length) + list.length) % list.length].btn, true);
    };
    if (e.key === "ArrowDown") go(i < 0 ? 0 : i + 1);
    else if (e.key === "ArrowUp") go(i < 0 ? list.length - 1 : i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
    else if (e.key === "Enter" || e.key === " ") {
      if (i >= 0) {
        e.preventDefault();
        list[i].btn.click();
      }
    } else if (e.key === "Tab") {
      close(false, true);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typeahead（参考 Radix DropdownMenu handleTypeaheadSearch）：500ms 缓冲前缀匹配
      const ch = e.key.toLowerCase();
      if (searchTimer !== undefined) window.clearTimeout(searchTimer);
      search = search === ch ? ch : search + ch;
      searchTimer = window.setTimeout(() => { search = ""; searchTimer = undefined; }, TYPEAHEAD_MS);
      const start = i >= 0 ? (search.length === 1 ? i + 1 : i) : 0;
      const ordered = [...list.slice(start), ...list.slice(0, start)];
      const hit = ordered.find((x) => x.text.startsWith(search))
        ?? (search.length > 1 ? ordered.find((x) => x.text.startsWith(ch)) : undefined);
      if (hit) {
        e.preventDefault();
        highlight(hit.btn, true);
      }
    }
  };

  menu.addEventListener("keydown", key);
  const initial = (enabled().find((x) => x.item.checked) ?? enabled()[0])?.btn ?? null;
  cleanupFocus = setupOverlayFocus(menu, {
    trigger: anchor,
    initialFocus: initial,
    skipInitialFocus: true,
    trap: false,
    onEscape: () => close(true),
    onOutside: native ? undefined : () => close(false),
    ignoreOutside: [anchor],
  });
  closeCurrent = dispose;
  if (initial) highlight(initial, true);
  else {
    menu.tabIndex = -1;
    menu.focus?.({ preventScroll: true });
  }
  return menu;
}
