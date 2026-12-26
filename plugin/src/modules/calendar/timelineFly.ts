// 待排和时间轴之间来回的动画：「放进最近的空档」从待排飞到时间轴，「移回待排」（按钮或拖回去）反过来；落下后闪一圈细边，待排里别的行顺着让开、补上。
// 存盘后日历整张重画，所以起飞时先记下位置，等新画的那一条出现再落下。减少动态效果时不播，只滚到看得见。
import { hideTooltip } from "../../ui/tooltip";

const EASE = "cubic-bezier(.3, .7, .1, 1)"; // 同 motion.css 翻页
const FLY_MS = 460;
/** 等日历重画最多这么久；没等到就收掉影子 */
const WAIT_MS = 2000;

const rowsOf = (home: Element) => [...home.querySelectorAll<HTMLElement>(".lh-pending-list > .lh-pi")];
const frame = () => new Promise<void>((done) => window.requestAnimationFrame(() => done()));

/** 不在滚动区看得见的范围里时，要滚到的位置（放在上面三分之一处）；看得见返回 null */
export function scrollFor(top: number, height: number, view: { top: number; height: number }): number | null {
  if (top >= view.top && top + height <= view.top + view.height) return null;
  return Math.max(0, top - view.height / 3);
}

/** 飞去哪：时间轴上的时间块，还是待排里的一行 */
const TARGET = { timeline: ".lh-tl .lh-blk", pending: ".lh-pending-list > .lh-pi" } as const;

/** 目标在自己的滚动区里露不全时滚过去；返回会滚多少（飞的终点要减掉） */
function reveal(target: HTMLElement, smooth: boolean): number {
  const scroll = target.closest<HTMLElement>(".lh-tl-scroll, .lh-pending-list");
  if (!scroll) return 0;
  const head = scroll.querySelector<HTMLElement>(".lh-tl-sticky")?.offsetHeight ?? 0;
  const top = target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - head + scroll.scrollTop;
  const to = scrollFor(top, target.offsetHeight, { top: scroll.scrollTop, height: scroll.clientHeight - head });
  if (to === null) return 0;
  const end = Math.min(to, scroll.scrollHeight - scroll.clientHeight);
  const shift = end - scroll.scrollTop;
  scroll.scrollTo({ top: end, behavior: smooth ? "smooth" : "auto" });
  return shift;
}

/** 存盘前调用：el 是要挪走的那一行或时间块，at 是拖着松手的位置（不写就从 el 原处起飞）。存好了调 land，没存成调 cancel */
export function takeOff(el: HTMLElement, key: string, to: keyof typeof TARGET, at?: DOMRect) {
  const home = el.closest<HTMLElement>(".lh-home");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const from = at ?? el.getBoundingClientRect();
  const tops = new Map(home ? rowsOf(home).map((r) => [r.dataset.key, r.getBoundingClientRect().top]) : []);
  hideTooltip(el);
  let ghost: HTMLElement | null = null;
  if (!still) {
    const style = getComputedStyle(el);
    // 待排行和时间块高矮不同：飞的时候只留色条和标题，免得说明和按钮被压扁
    ghost = createDiv({ cls: "lh-ghost lh-pi", attr: { "aria-hidden": "true", inert: "" } });
    ghost.createDiv({ cls: "lh-pi-text", text: el.querySelector(".lh-pi-text, .lh-blk-title")?.textContent ?? "" });
    Object.assign(ghost.style, {
      position: "fixed", left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`,
      boxSizing: "border-box", overflow: "hidden", paddingBlock: "0", whiteSpace: "nowrap", pointerEvents: "none", zIndex: "9999",
      background: style.getPropertyValue("--ls-card"), color: style.getPropertyValue("--ls-ink"), fontWeight: "600",
    });
    // 影子挂在 body 上，拿不到主页里的领域色变量
    ghost.style.setProperty("--ev", style.getPropertyValue("--ev"));
    ghost.setAttribute("data-ev", el.getAttribute("data-ev") ?? "none");
    document.body.appendChild(ghost);
    el.addClass("is-dragging");
  }
  const cancel = () => {
    ghost?.remove();
    el.removeClass("is-dragging");
  };
  /** 新画的里面没有它（周视图没有待排）：影子原地淡掉 */
  const fade = async () => {
    await ghost?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" }).finished.catch(() => {});
    cancel();
  };
  const land = async () => {
    const until = performance.now() + WAIT_MS;
    let target: HTMLElement | undefined;
    // 旧的那张还在页面上时不算；换上新的以后再等几帧还没有，就是不显示它
    for (let fresh = 0; !target && fresh < 10 && performance.now() < until;) {
      await frame();
      if (el.isConnected) continue;
      fresh++;
      target = [...(home?.querySelectorAll<HTMLElement>(TARGET[to]) ?? [])].find((b) => b.dataset.key === key && b.offsetHeight > 0);
    }
    if (!target || !home) return fade();
    if (ghost) target.style.opacity = "0"; // 落下之前先不露出来
    await frame(); // 时间轴挂上页面后下一帧才滚到原来的位置
    const shift = reveal(target, !still);
    if (!ghost) return;
    const end = target.getBoundingClientRect();
    target.style.opacity = "";
    target.animate([{ opacity: 0 }, { opacity: 0, offset: .7 }, { opacity: 1 }], { duration: FLY_MS });
    for (const r of rowsOf(home)) {
      const was = tops.get(r.dataset.key);
      const dy = was === undefined ? 0 : was - r.getBoundingClientRect().top;
      if (dy) r.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 280, easing: EASE });
    }
    const flying = ghost.animate([
      { transform: "none", width: `${from.width}px`, height: `${from.height}px` },
      { transform: `translate(${end.left - from.left}px, ${end.top - shift - from.top}px)`, width: `${end.width}px`, height: `${end.height}px` },
    ], { duration: FLY_MS, easing: EASE, fill: "forwards" });
    ghost.animate([{ opacity: 1 }, { opacity: 1, offset: .7 }, { opacity: 0 }], { duration: FLY_MS, fill: "forwards" });
    await flying.finished.catch(() => {});
    ghost.remove();
    const ring = getComputedStyle(target).getPropertyValue("--ls-mark").trim() || "currentColor";
    target.animate([{ outline: `2px solid ${ring}`, outlineOffset: "0px" }, { outline: "2px solid transparent", outlineOffset: "5px" }], { duration: 420, easing: "ease-out" });
  };
  return { land, cancel };
}
