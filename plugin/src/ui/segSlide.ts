// 分段切换条（.lh-seg）的滑块与键盘行为（参考 Radix Toggle Group + React Aria SegmentedControl，MIT / Apache-2.0）：
//   1. 选中项的底块是一块单独的「拇指」，点另一项时滑过去（不是两个按钮各自换底色）；
//   2. 同步按钮上的 data-state="on|off"；
//   3. 挂接 rovingGroup：整条只占一个 Tab 停靠点，← / → / Home / End 移动焦点（可配置自动激活）。
import { rovingGroup } from "./focus";
import { slideIn, SLIDE_MS } from "./slide";

export interface SegOpts {
  /** 方向键移动焦点时是否立即激活选中项（默认 false；role="radiogroup" 时建议 true） */
  activateOnFocus?: boolean;
}

/** 同步分段条内按钮的 data-state="on|off" */
function syncStates(seg: HTMLElement) {
  if (typeof seg.querySelectorAll !== "function") return;
  for (const b of Array.from(seg.querySelectorAll<HTMLElement>(":scope > button"))) {
    const on = b.classList?.contains("is-on")
      || b.getAttribute?.("aria-selected") === "true"
      || b.getAttribute?.("aria-checked") === "true"
      || b.getAttribute?.("aria-pressed") === "true";
    b.setAttribute?.("data-state", on ? "on" : "off");
  }
}

/** 会整块重画的分段条（日历按日/周/月、流程台看板/表格、作品页签）也用滑块：重画前滑块停在哪按 aria-label 记着，
 *  新画出来的滑块先放在旧位置、再滑到新选中项，看着和原地切换一样（同手机页签 view.ts slidePill） */
export function wireSeg(seg: HTMLElement, opts: SegOpts = {}) {
  return segSlide(seg, { activateOnFocus: opts.activateOnFocus ?? false, key: seg.getAttribute?.("aria-label") ?? undefined });
}

/** 重画型分段条上一次滑块的位置（key → 左边、宽度） */
const lastThumb = new Map<string, { x: number; w: number }>();

/** 原地切换的分段条（路线图、提醒周期）：滑块平滑移动 + data-state + 漫游方向键 */
export function segSlide(seg: HTMLElement, opts: SegOpts & { key?: string } = {}) {
  seg.addClass("ls-seg-slide");
  const thumb = seg.createDiv({ cls: "ls-seg-thumb", attr: { "aria-hidden": "true" } });
  seg.prepend?.(thumb);
  const roving = rovingGroup(seg, {
    selector: ":scope > button",
    orientation: "horizontal",
    activateOnFocus: opts.activateOnFocus ?? (seg.getAttribute("role") === "radiogroup"),
  });
  const place = () => {
    syncStates(seg);
    roving.sync();
    if (typeof seg.querySelector !== "function") return;
    const on = seg.querySelector<HTMLElement>(":scope > button.is-on");
    thumb.toggleClass("is-hidden", !on || !on.offsetWidth);
    if (!on) return;
    thumb.style.width = `${on.offsetWidth}px`;
    thumb.style.transform = `translateX(${on.offsetLeft}px)`;
    if (opts.key && on.offsetWidth) lastThumb.set(opts.key, { x: on.offsetLeft, w: on.offsetWidth });
  };
  // 第一次排版、换屏宽：直接放到位，不播滑动；重画型第一次真排好版（挂上页面、有宽度）时先放回上次的位置，再滑到新选中项
  let first = true;
  new ResizeObserver(() => {
    const laidOut = seg.isConnected && seg.offsetWidth > 0;
    const from = first && laidOut && opts.key ? lastThumb.get(opts.key) : undefined;
    if (laidOut) first = false;
    thumb.addClass("is-instant");
    if (from) {
      thumb.removeClass("is-hidden");
      thumb.style.width = `${from.w}px`;
      thumb.style.transform = `translateX(${from.x}px)`;
      void thumb.offsetWidth;
      thumb.removeClass("is-instant");
      place();
      return;
    }
    place();
    window.requestAnimationFrame(() => thumb.removeClass("is-instant"));
  }).observe(seg);
  syncStates(seg);
  return place;
}

/** 换一块内容时高度顺滑过渡，新内容从 dir 方向滑进来（路线图「只看在做 / 全部」；ui/slide.ts） */
export function swapContent(box: HTMLElement, draw: () => void, dir = 0) {
  const from = box.offsetHeight;
  draw();
  slideIn(() => Array.from(box.children) as HTMLElement[], dir, "swap-content");
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const to = box.offsetHeight;
  if (Math.abs(from - to) < 1) return;
  box.style.overflow = "hidden";
  const anim = box.animate(
    [{ height: `${from}px` }, { height: `${to}px` }],
    { duration: SLIDE_MS, easing: "cubic-bezier(.2, .8, .2, 1)" },
  );
  void anim.finished.catch(() => undefined).then(() => { box.style.overflow = ""; });
}
