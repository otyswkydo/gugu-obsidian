import { startTouchHold } from "../../ui/touchHold";
import { hideTooltip, showTooltip } from "../../ui/tooltip";
import { blockPixels, DAY_END, floorMinute, initialRange, pixelsToMinutes, pointerIntent, SNAP, snapMinute } from "./layout";
import { toHm, type Span } from "../../blocks";
import type { PlannerDeps } from "./timelineShared";

type Target = { day: string; min: number } | "pending" | null;
const distance = (a: PointerEvent, b: PointerEvent) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
const minuteAt = (col: HTMLElement, y: number) => pixelsToMinutes(y - col.getBoundingClientRect().top);

function trackPointer(origin: PointerEvent, move: (e: PointerEvent) => void, up: (e: PointerEvent) => void, cancel: () => void) {
  const onMove = (e: PointerEvent) => { if (e.pointerId === origin.pointerId) move(e); };
  const finish = (e: Event) => {
    if (e instanceof PointerEvent && e.pointerId !== origin.pointerId) return;
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", finish);
    document.removeEventListener("pointercancel", finish);
    window.removeEventListener("blur", finish);
    if (e instanceof PointerEvent && e.type === "pointerup") up(e);
    else cancel();
  };
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", finish);
  document.addEventListener("pointercancel", finish);
  window.addEventListener("blur", finish);
}

function armTouchDrag(el: HTMLElement, origin: PointerEvent) {
  const hold = startTouchHold(origin, () => {
    if (el.isConnected) el.addClass("is-touch-held");
  });
  return {
    move: hold.move,
    get armed() { return el.hasClass("is-touch-held"); },
    finish() {
      hold.cancel();
      el.removeClass("is-touch-held");
    },
  };
}

/** 小幅抖动仍算点按；鼠标移动起拖，触屏先长按。 */
export function dragify(el: HTMLElement, onDrop?: (t: Target, at?: DOMRect) => void, onTap?: (point: { x: number; y: number }) => void, alignLine = false, detail?: string) {
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !e.isPrimary || (e.target as HTMLElement).closest("button, .lh-blk-resize")) return;
    const root = el.closest(".lh-planner");
    const rect = el.getBoundingClientRect();
    const offY = alignLine ? e.clientY - (rect.top + rect.height / 2) : e.clientY - rect.top;
    const touch = e.pointerType !== "mouse";
    const block = el.matches(".lh-blk, .lh-busy");
    const animate = block && window.matchMedia("(prefers-reduced-motion: no-preference)").matches;
    let last = e;
    let settle: number | undefined;
    let farthest = 0;
    let ghost: HTMLElement | null = null;
    let over: HTMLElement | null = null;
    const drag = touch && onDrop ? armTouchDrag(el, e) : undefined;
    let held = false;
    const hold = touch && detail ? window.setTimeout(() => { held = true; showTooltip(el, detail); }, 450) : undefined;
    const begin = () => {
      window.clearTimeout(hold);
      hideTooltip(el);
      ghost = el.cloneNode(true) as HTMLElement;
      ghost.addClass("lh-ghost");
      Object.assign(ghost.style, { position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, right: "auto", width: `${rect.width}px`, pointerEvents: "none", zIndex: "9999" });
      if (block) {
        ghost.addClass("lh-timed-ghost");
        ghost.style.height = `${rect.height}px`;
        const style = getComputedStyle(el);
        ghost.style.background = style.background;
        ghost.style.borderLeft = style.borderLeft;
        ghost.style.color = style.color;
        // 影子挂在 body 上，拿不到主页里的领域色变量：把算好的颜色带过去
        ghost.style.setProperty("--ev", style.getPropertyValue("--ev"));
      }
      ghost.setAttribute("aria-hidden", "true");
      ghost.setAttribute("inert", "");
      document.body.appendChild(ghost);
      el.addClass("is-dragging");
    };
    const target = (ev: PointerEvent) => {
      const hit = document.elementFromPoint(ev.clientX, ev.clientY);
      const area = hit?.closest<HTMLElement>(".lh-tl-col, .lh-pending");
      return area && root?.contains(area) ? area : null;
    };
    const straighten = (card: HTMLElement) => {
      card.style.rotate = "0deg";
      card.style.filter = "none";
    };
    const finish = (released: boolean) => {
      drag?.finish();
      window.clearTimeout(hold);
      window.clearTimeout(settle);
      if (ghost && animate && released) {
        const dropped = ghost;
        dropped.addClass("is-released");
        straighten(dropped);
        window.setTimeout(() => dropped.remove(), 120);
      } else ghost?.remove();
      el.removeClass("is-dragging");
      over?.removeClass("is-over");
    };
    trackPointer(e, (ev) => {
      farthest = Math.max(farthest, distance(e, ev));
      drag?.move(ev);
      if (!ghost) {
        const intent = pointerIntent(farthest, !!onDrop && (!touch || !!drag?.armed));
        if (intent === "cancel") window.clearTimeout(hold);
        if (intent !== "drag") return;
        begin();
      }
      // 先命中测试再写样式，避免每次移动都强制浏览器重新排版。
      const area = target(ev);
      if (area !== over) {
        over?.removeClass("is-over");
        over = area;
        over?.addClass("is-over");
      }
      const card = ghost!;
      card.style.transform = `translate(${ev.clientX - e.clientX}px, ${ev.clientY - e.clientY}px)`;
      if (animate) {
        const elapsed = Math.max(12, ev.timeStamp - last.timeStamp);
        const vx = (ev.clientX - last.clientX) / elapsed;
        const speed = distance(last, ev) / elapsed;
        card.style.rotate = `${Math.max(-5, Math.min(5, vx * 3))}deg`;
        card.style.filter = `blur(${Math.min(.85, speed * .4)}px)`;
        window.clearTimeout(settle);
        settle = window.setTimeout(() => straighten(card), 70);
      }
      last = ev;
    }, (ev) => {
      const longDrag = drag?.armed;
      const at = ghost?.getBoundingClientRect();
      finish(true);
      if (!ghost) {
        if (!longDrag && !held && pointerIntent(Math.max(farthest, distance(e, ev)), false) === "tap") onTap?.({ x: ev.clientX, y: ev.clientY });
        return;
      }
      const hit = target(ev);
      if (!hit) return onDrop?.(null);
      const day = hit.dataset.day;
      onDrop?.(day ? { day, min: snapMinute(minuteAt(hit, ev.clientY - offY)) } : "pending", at);
    }, () => { finish(false); hideTooltip(el); });
  });
}

/** cover：从这一分钟起被叠上来的块盖住，名字和时间只写在露出来的那截里 */
export function position(box: HTMLElement, start: number, end: number, cover: number | null = null) {
  const { top, height } = blockPixels(start, end);
  const below = cover === null ? 0 : Math.max(0, height - (blockPixels(cover, cover).top - top));
  box.style.top = `${top}px`;
  box.style.height = `${height}px`;
  box.style.setProperty("--below", `${below}px`);
  // 名字放不下就折行，露得出几行写几行（上边距 4，一行 15.6px）；时间没地方就不写
  box.style.setProperty("--lines", String(Math.max(1, Math.floor((height - below - 4) / 15.6))));
}

/** 改长短跨过 COMPACT_BLOCK 时一行 / 两行版式当场切换，勾、标题、时间用 FLIP 滑到新位置（不等保存后重画再跳一下）；
 *  减少动态效果时直接换 */
export function relayout(box: HTMLElement, compact: boolean) {
  if (box.hasClass("is-compact") === compact) return;
  const els = [...box.querySelectorAll<HTMLElement>(".lh-blk-check, .lh-blk-title, .lh-blk-time, .lh-blk-src, .lh-busy-title, .lh-busy-time, .lh-busy-src")];
  const first = els.map((el) => el.getBoundingClientRect());
  box.toggleClass("is-compact", compact);
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  box.addClass("is-morphing");
  window.setTimeout(() => box.removeClass("is-morphing"), 240);
  els.forEach((el, i) => {
    const last = el.getBoundingClientRect();
    const dx = first[i].left - last.left, dy = first[i].top - last.top;
    if ((dx || dy) && typeof el.animate === "function") {
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(.2, .8, .2, 1)" });
    }
  });
}

export function resize(box: HTMLElement, start: number, original: number, preview: (end: number) => void, save: (end: number) => void) {
  const grip = box.createDiv({ cls: "lh-blk-resize", attr: { "aria-label": "拖动改长短" } });
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const drag = e.pointerType === "mouse" ? undefined : armTouchDrag(box, e);
    if (!drag) e.preventDefault();
    e.stopPropagation();
    let end = original;
    box.addClass("is-resizing");
    const done = () => box.removeClass("is-resizing");
    trackPointer(e, (ev) => {
      drag?.move(ev);
      if (drag && !drag.armed) return;
      const delta = ev.clientY - e.clientY;
      const minEnd = Math.min(DAY_END, Math.ceil((start + SNAP) / SNAP) * SNAP);
      const next = pointerIntent(Math.abs(delta), true) === "drag" ? Math.max(minEnd, snapMinute(original + pixelsToMinutes(delta))) : original;
      if (next === end) return;
      end = next;
      position(box, start, end);
      preview(end);
    }, () => {
      drag?.finish();
      done();
      if (end !== original) save(end);
    }, () => {
      drag?.finish();
      done();
      position(box, start, original);
      preview(original);
    });
  });
}

/** 只管键盘和读屏；鼠标、手指点由调用方自己接。用 addEventListener，不会盖掉调用方的 onclick */
export function keyboardPress(el: HTMLElement, action: () => void) {
  el.addEventListener("keydown", (e) => {
    if (e.target !== el || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    action();
  });
  el.addEventListener("click", (e) => { if (e.target === el && e.detail === 0) action(); });
}

export function createOnBlank(col: HTMLElement, day: string, d: PlannerDeps) {
  col.addEventListener("pointerdown", (e) => {
    if (e.target !== col || e.button !== 0 || !e.isPrimary) return;
    const first = Math.min(DAY_END - SNAP, floorMinute(minuteAt(col, e.clientY)));
    let band: HTMLElement | undefined;
    let farthest = 0;
    const drag = e.pointerType === "mouse" ? undefined : armTouchDrag(col, e);
    let range: Span = [first, first + SNAP];
    const makeBand = () => col.createDiv({ cls: "lh-cal-preview", attr: { "aria-hidden": "true" } });
    const paint = (s: number, end: number) => {
      band ??= makeBand();
      position(band, s, end);
      band.setText(`${toHm(s)}–${toHm(end)}`);
    };
    const finish = () => {
      drag?.finish();
      band?.remove();
    };
    trackPointer(e, (ev) => {
      farthest = Math.max(farthest, distance(e, ev));
      drag?.move(ev);
      const intent = pointerIntent(farthest, !drag || drag.armed);
      if (intent !== "drag") return;
      const last = Math.min(DAY_END - SNAP, floorMinute(minuteAt(col, ev.clientY)));
      range = [Math.min(first, last), Math.max(first, last) + SNAP];
      paint(...range);
    }, (ev) => {
      if (band) {
        finish();
        d.newRange(day, range);
      } else {
        finish();
        if (pointerIntent(Math.max(farthest, distance(e, ev)), false) !== "tap") return;
        range = initialRange(first);
        paint(...range);
        d.newAt(band!, day, range, paint, { x: ev.clientX, y: ev.clientY });
      }
    }, finish);
  });
}
