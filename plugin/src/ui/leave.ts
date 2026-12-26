// 列表里一行的进出动画（删除、移走、就地换成确认）。
//   离开：先淡出、往左滑 8px，再收起高度和上下内外边距，下面的行顺着补上来；播完才真正删数据、重画。
//   进来：淡入、从上方落下 4px（确认条、换上来的按钮）。
//   减少动态效果或环境不支持 Web Animations 时直接跳过。
const reduce = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
const EASE = "cubic-bezier(.2, .8, .2, 1)"; // 同 --lh-ease

/** 播完离开动画再 resolve（不删元素，调用方接着改数据、重画或 remove） */
export function leave(el: HTMLElement): Promise<void> {
  if (reduce() || typeof el.animate !== "function") return Promise.resolve();
  const cs = getComputedStyle(el);
  const box = { height: `${el.offsetHeight}px`, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, marginTop: cs.marginTop, marginBottom: cs.marginBottom };
  const gone = { height: "0px", paddingTop: "0px", paddingBottom: "0px", marginTop: "0px", marginBottom: "0px" };
  el.style.overflow = "hidden";
  el.style.pointerEvents = "none";
  const a = el.animate([
    { opacity: 1, transform: "none", ...box },
    { opacity: 0, transform: "translateX(-8px)", ...box, offset: 0.45 },
    { opacity: 0, transform: "translateX(-8px)", ...gone },
  ], { duration: 280, easing: EASE, fill: "forwards" });
  return a.finished.then(() => {}, () => {});
}

/** 新出现的一块轻轻淡入 */
export function enter(el: HTMLElement) {
  if (reduce() || typeof el.animate !== "function") return;
  el.animate([{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: EASE });
}

/** 按钮里换了一个图标：新图标从小弹到正常大小（同勾选圈的回弹） */
export function pop(el: HTMLElement) {
  if (reduce() || typeof el.animate !== "function") return;
  el.animate([{ opacity: 0, transform: "scale(.6)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "cubic-bezier(.34, 1.45, .64, 1)" }); // 同 --ls-spring
}

/** 离开动画播完后操作没成（比如校验没过）：把这一行还原 */
export function stay(el: HTMLElement) {
  for (const a of el.getAnimations?.() ?? []) a.cancel();
  el.style.overflow = "";
  el.style.pointerEvents = "";
}
