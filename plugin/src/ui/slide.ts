// 左右切换的内容过渡：往后翻新内容从右边滑进来，往前翻从左边（照 Motion AnimatePresence 用 custom 传方向的做法，
// https://motion.dev/docs/react-animate-presence ；Emil Kowalski「Great animations」：200ms 上下、ease-out、位移小、
// 频繁的操作不要每次都播，https://emilkowal.ski/ui/great-animations ）。
// 只做 12px 位移加淡入，不整屏滑；样式在 styles/motion.css 的 .ls-slide-in，只写在 prefers-reduced-motion: no-preference 里。
// 动画放完就把类拿掉：卡片之后因为文件变动重画，新画的内容不带类，不会再播一遍。

/** 和 motion.css 的 ls-slide-in 时长一致 */
export const SLIDE_MS = 200;
const DX = 12;
const lastAt = new Map<string, number>();
/** 同一个元素上一次滑入的清理：复用同一个容器再滑时先收掉上一次的类、计时和监听，免得旧计时砍断新动画 */
const pending = new WeakMap<HTMLElement, () => void>();

/** 让 els 从 dir 方向（> 0 右边、< 0 左边）滑进来。key：同一处切换连点时，上一次还没播完就不再播（不排队、不闪），内容直接换上。
 *  els 可以给一个函数：要播时才去收集元素 */
export function slideIn(els: HTMLElement | HTMLElement[] | (() => HTMLElement[]), dir: number, key?: string) {
  // 系统「减少动态效果」时 CSS 本来就不播；这里也不挂类（拿不准时按减少处理，同 ui/settle.ts）
  if (!dir || (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true)) return;
  if (key) {
    const now = performance.now();
    const prev = lastAt.get(key);
    // 只按真正开播的时间算：被跳过的连点不顺延，正常节奏点仍然每次都播
    if (prev !== undefined && now - prev < SLIDE_MS) return;
    lastAt.set(key, now);
  }
  for (const el of typeof els === "function" ? els() : Array.isArray(els) ? els : [els]) {
    pending.get(el)?.();
    el.style.setProperty("--ls-slide-dx", `${dir > 0 ? DX : -DX}px`);
    // 复用的容器上一次的类刚摘掉，强制重排一次，同一个关键帧才会重新开播
    void el.offsetWidth;
    el.classList.add("ls-slide-in");
    let timer: number | undefined;
    const onStart = (e: AnimationEvent) => {
      if (e.target === el && e.animationName === "ls-slide-in") timer = setTimeout(clear, SLIDE_MS + 80) as unknown as number;
    };
    const onEnd = (e: AnimationEvent) => {
      if (e.target === el && e.animationName === "ls-slide-in") clear();
    };
    const clear = () => {
      clearTimeout(timer);
      el.removeEventListener("animationstart", onStart);
      el.removeEventListener("animationend", onEnd);
      el.classList.remove("ls-slide-in");
      el.style.removeProperty("--ls-slide-dx");
      if (pending.get(el) === clear) pending.delete(el);
    };
    pending.set(el, clear);
    // 画在离屏容器里的（卡片重画）挂上页面才开播：从开播算起，放完或超时都拿掉类
    el.addEventListener("animationstart", onStart);
    el.addEventListener("animationend", onEnd);
  }
}

/** 分段条、页签换内容时的方向：新选中的在旧的右边就是往后（1），在左边是往前（-1） */
export const stepDir = (from: number, to: number) => Math.sign(to - from);

/** 和 motion.css 的 ls-page-in / ls-page-out 时长一致 */
const PAGE_MS = 300;

/** 翻页（日历 ‹ ›、点日期、回到今天）：旧的一页往一边滑出去，新的一页同时从另一边滑进来，像翻日历纸。
 *  fresh 是刚画好、还没挂上页面的新页；old 是页面上那一页，直接搬进来当背影，滑完扔掉（不克隆，也不留两份监听）。
 *  两页的父元素要能定位（position: relative）。滚到哪由调用方给（搬动会丢滚动位置） */
export function pageSwap(fresh: HTMLElement, old: HTMLElement, dir: number, oldScroll: { top: number; left: number }) {
  const host = fresh.parentElement;
  if (!host || !dir || (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true)) return;
  old.classList.add("ls-page-out");
  old.setAttribute("inert", "");
  old.setAttribute("aria-hidden", "true");
  host.append(old);
  host.style.setProperty("--ls-page-dir", dir > 0 ? "1" : "-1");
  host.classList.add("is-paging");
  fresh.classList.add("ls-page-in");
  let timer: number | undefined;
  const clear = () => {
    clearTimeout(timer);
    old.remove();
    fresh.classList.remove("ls-page-in");
    host.classList.remove("is-paging");
    host.style.removeProperty("--ls-page-dir");
  };
  // 画在离屏容器里，挂上页面才开播：从开播算起
  fresh.addEventListener("animationstart", (e) => {
    if (e.target !== fresh) return;
    old.scrollTop = oldScroll.top;
    old.scrollLeft = oldScroll.left;
    timer = setTimeout(clear, PAGE_MS + 80) as unknown as number;
  }, { once: true });
  fresh.addEventListener("animationend", (e) => { if (e.target === fresh) clear(); });
}
