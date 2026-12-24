import { trackOverlay } from "./overlays";
let svgLabelId = 0;

/** Obsidian 的原生悬停提示把 [aria-label] 当作 HTMLElement；SVG 用描述节点提供可访问名称。 */
export function labelSvg(element: SVGElement, content: string) {
  const label = element.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "desc");
  label.id = `lh-svg-label-${++svgLabelId}`;
  label.textContent = content;
  element.prepend(label);
  element.setAttribute("aria-labelledby", label.id);
}

// 统一详情提示。挂到所属窗口的 body，避免被卡片或滚动区裁掉。
/** 提示内容：一段文字，或自己画（如搜索结果的大图预览）；自己画的要给可访问名称 label */
export type TipContent = string | { label: string; /** 空格隔开的类名 */ cls: string; draw(tip: HTMLElement): void };
/** 参考 Radix Primitives Tooltip：首次鼠标悬停等待后出现，刚关掉一个在跳过窗口内移到下一个时直接出。 */
const HOVER_DELAY_MS = 300;
const SKIP_DELAY_MS = 300;
const visible = new WeakMap<Document, { anchor: Element; close(): void }>();
const pending = new WeakMap<Document, { anchor: Element; timer: number }>();
const lastClosed = new WeakMap<Document, number>();

function clearPending(doc: Document, anchor?: Element) {
  const p = pending.get(doc);
  if (!p || (anchor && p.anchor !== anchor)) return;
  doc.defaultView?.clearTimeout(p.timer);
  pending.delete(doc);
}

function scheduleTooltip(anchor: Element, content: TipContent) {
  const doc = anchor.ownerDocument;
  const win = doc.defaultView;
  if (!win || !anchor.isConnected || !content) return;
  if (visible.get(doc)?.anchor === anchor) return;
  clearPending(doc);
  const closedAt = lastClosed.get(doc);
  if (visible.has(doc) || (closedAt !== undefined && Date.now() - closedAt <= SKIP_DELAY_MS)) {
    showTooltip(anchor, content);
    return;
  }
  const timer = win.setTimeout(() => {
    pending.delete(doc);
    if (anchor.isConnected) showTooltip(anchor, content);
  }, HOVER_DELAY_MS);
  pending.set(doc, { anchor, timer });
}

export function hideTooltip(anchor: Element) {
  const doc = anchor.ownerDocument;
  clearPending(doc, anchor);
  const tip = visible.get(doc);
  if (tip?.anchor === anchor) tip.close();
}

/** 收起这个窗口里正显示的提示（弹出菜单时用：卡片的提示会盖住挂在卡片里的菜单） */
export function hideTooltips(doc: Document) {
  clearPending(doc);
  visible.get(doc)?.close();
}

export function showTooltip(anchor: Element, content: TipContent) {
  const doc = anchor.ownerDocument;
  const win = doc.defaultView;
  if (!win || !anchor.isConnected || !content) return;
  clearPending(doc);
  if (visible.get(doc)?.anchor === anchor) return;
  visible.get(doc)?.close();
  const tip = doc.createElement("div");
  tip.className = "lh-tooltip";
  tip.setAttribute("role", "tooltip");
  // 详情也已用于触发元素的可访问名称或描述，避免屏幕阅读器读两遍。
  tip.setAttribute("aria-hidden", "true");
  if (typeof content === "string") tip.textContent = content;
  else {
    tip.classList.add(...content.cls.split(" ").filter(Boolean));
    content.draw(tip);
  }
  const inPopover = anchor.closest(":popover-open");
  if (inPopover) tip.setAttribute("popover", "manual");
  doc.body.append(tip);
  if (inPopover) tip.showPopover?.();
  const place = () => {
    const ar = anchor.getBoundingClientRect();
    const { left, top } = tooltipPosition(ar, tip.offsetWidth, tip.offsetHeight, doc.documentElement.clientWidth, doc.documentElement.clientHeight);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    tip.dataset.side = top < ar.top ? "top" : "bottom";
    tip.dataset.state = "open";
  };
  place();
  // 里面的图片加载完尺寸才定：再摆一次，免得出界
  for (const img of Array.from(tip.querySelectorAll("img"))) if (!img.complete) img.addEventListener("load", place, { once: true });

  const events = new AbortController();
  const observer = new MutationObserver(() => { if (!anchor.isConnected) close(); });
  const untrack = trackOverlay(doc, () => close());
  // 弹窗刚打开时还在往里画行、定列表高度，居中的弹窗一变高按钮就挪了位置：提示跟着重摆
  const box = anchor.closest(".modal");
  const resize = box && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => { if (anchor.isConnected) place(); }) : null;
  const close = () => {
    untrack();
    events.abort();
    observer.disconnect();
    resize?.disconnect();
    tip.remove();
    visible.delete(doc);
    lastClosed.set(doc, Date.now());
  };
  visible.set(doc, { anchor, close });
  const options = { capture: true, signal: events.signal };
  win.addEventListener("scroll", close, options);
  win.addEventListener("resize", close, options);
  doc.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); }, options);
  doc.addEventListener("pointerdown", (e) => { if (!anchor.contains(e.target as Node)) close(); }, options);
  observer.observe(doc.body, { childList: true, subtree: true });
  if (box) resize?.observe(box);
}

export function tooltipPosition(anchor: { left: number; right: number; top: number; bottom: number }, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  const gap = 8;
  return {
    left: Math.max(gap, Math.min((anchor.left + anchor.right - width) / 2, viewportWidth - width - gap)),
    top: Math.max(gap, Math.min(anchor.top >= height + gap * 2 ? anchor.top - height - gap : anchor.bottom + gap, viewportHeight - height - gap)),
  };
}

export function tooltip(anchor: Element, content: TipContent, touch = true) {
  if (!content) return;
  const label = typeof content === "string" ? content : content.label;
  // Obsidian otherwise opens its own tooltip from the accessible name.
  anchor.setAttribute("data-lh-tooltip", "");
  if (!anchor.hasAttribute("tabindex") && !anchor.matches("button, a[href], input")) anchor.setAttribute("tabindex", "0");
  if (anchor instanceof SVGElement) labelSvg(anchor, label);
  else if (!anchor.hasAttribute("aria-label")) anchor.setAttribute("aria-label", label);
  else if (anchor.getAttribute("aria-label") !== label) anchor.setAttribute("aria-description", label);
  const show = () => showTooltip(anchor, content);
  const showHover = () => scheduleTooltip(anchor, content);
  const hide = () => hideTooltip(anchor);
  let start: { x: number; y: number; timer: number } | undefined;
  let held = false;
  const clear = () => { if (start) window.clearTimeout(start.timer); start = undefined; };
  anchor.addEventListener("pointerenter", (event) => { if ((event as PointerEvent).pointerType === "mouse") showHover(); });
  anchor.addEventListener("pointerleave", (event) => { if ((event as PointerEvent).pointerType === "mouse") hide(); clear(); });
  anchor.addEventListener("focusin", (event) => { if ((event.target as Element).matches(":focus-visible")) show(); });
  anchor.addEventListener("focusout", (event) => { if (!anchor.contains((event as FocusEvent).relatedTarget as Node | null)) hide(); });
  anchor.addEventListener("dragstart", () => { hide(); clear(); });
  if (!touch) return;
  anchor.addEventListener("pointerdown", (event) => {
    const e = event as PointerEvent;
    clear();
    held = false;
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    start = { x: e.clientX, y: e.clientY, timer: window.setTimeout(() => { held = true; show(); }, 450) };
  });
  anchor.addEventListener("pointermove", (event) => {
    const e = event as PointerEvent;
    if (start && Math.hypot(start.x - e.clientX, start.y - e.clientY) > 8) { clear(); hide(); }
  });
  anchor.addEventListener("pointerup", clear);
  anchor.addEventListener("pointercancel", () => { clear(); hide(); });
  anchor.addEventListener("contextmenu", (e) => { if (held) e.preventDefault(); });
  anchor.addEventListener("click", (e) => {
    if (!held || !(e instanceof MouseEvent) || e.detail === 0) return;
    held = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}

const scopes = new WeakSet<HTMLElement>();

/** 保留控件已有的无障碍名称，统一由插件负责展示悬停提示。 */
export function tooltipScope(root: HTMLElement) {
  if (scopes.has(root)) return;
  scopes.add(root);
  root.setAttribute("data-lh-tooltip-scope", "");
  // 浮层、菜单自己也带名称、能聚焦，但那是给读屏的；鼠标移到它空白处不出提示
  const anchorOf = (target: EventTarget | null) => {
    if (!(target instanceof Element) || target.closest("[data-lh-tooltip]")) return null;
    const anchor = target.closest<HTMLElement>(":is(button, a, [tabindex], [role=button], [role=checkbox], [role=link])[aria-label]:not([role=dialog], [role=menu], [role=region])");
    return anchor && root.contains(anchor) ? anchor : null;
  };
  const show = (event: Event, delayed: boolean) => {
    const anchor = anchorOf(event.target);
    if (!anchor) return;
    const text = anchor.getAttribute("aria-label") ?? "";
    if (delayed) scheduleTooltip(anchor, text);
    else showTooltip(anchor, text);
  };
  const hide = (event: PointerEvent | FocusEvent) => {
    const anchor = anchorOf(event.target);
    if (anchor && anchor !== anchorOf(event.relatedTarget)) hideTooltip(anchor);
  };
  root.addEventListener("pointerover", (event) => { if (event.pointerType === "mouse") show(event, true); });
  root.addEventListener("pointerout", hide);
  root.addEventListener("focusin", (event) => { if ((event.target as Element).matches(":focus-visible")) show(event, false); });
  root.addEventListener("focusout", hide);
}
