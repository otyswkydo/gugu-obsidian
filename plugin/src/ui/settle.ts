// 勾选行归位（待办、提醒、项目行动共用）：勾完先播勾选动画，再按原来的顺序排到最后、收进折叠；
// 取消勾的回到原来的位置。行上记着 data-order（画的时候的原始顺序），排到哪儿只看它。
import { afterCheckAnimation } from "./check";
import { fitFolds } from "./disclosure";

export interface SettleSlots {
  /** 直接看得到的没勾的行 */
  open: HTMLElement;
  /** 折叠里勾掉的行（排在折叠最前面） */
  done: HTMLElement;
  /** 折叠里放不下的没勾的行（项目卡只露前 limit 条）；没有就不限条数 */
  rest?: HTMLElement;
  limit?: number;
  /** 勾完等多久（毫秒）再挪：给误触留时间取消；不写就是勾选动画放完（约 0.6 秒） */
  hold?: number;
  /** 行挪动之前（比如吸附小窗先停住吸附，免得跟着挪走的行滚过去） */
  before?(): void;
  /** 行挪动以后更新折叠的条数、空状态等 */
  after(): void;
}

const ROW = ".lh-item[data-order]";
const reduce = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
const shown = (el: HTMLElement) => !el.closest(".lh-fold:not(.is-open)");
/** 挪进去以后还看得见：自动展开的折叠（放得下才开的）里有了勾掉的就会收起，算看不见 */
const staysShown = (box: HTMLElement) => shown(box) && !box.closest(".lh-fold.is-auto");
const orderOf = (el: Element) => Number((el as HTMLElement).dataset.order);
const rowsIn = (box: HTMLElement) => Array.from(box.children).filter((c): c is HTMLElement => c.matches(ROW));

/** 按 data-order 插进 box */
function insert(box: HTMLElement, row: HTMLElement) {
  const next = rowsIn(box).find((r) => r !== row && orderOf(r) > orderOf(row));
  if (next) box.insertBefore(row, next);
  else {
    const last = rowsIn(box).filter((r) => r !== row).pop();
    if (last) last.after(row);
    else box.prepend(row);
  }
}

const EASE = "cubic-bezier(.2, .8, .2, 1)"; // 同 --lh-ease
const MS = 260;
let settleTimer: number | null = null;
/** 项目行动勾完停多久再排到最后（误触了来得及取消） */
export const HOLD = 1500;
/** 勾完等 hold 毫秒（不写就是勾选动画放完）再做；减弱动态效果时只等 hold */
const waitHold = (fn: () => void, hold?: number) =>
  hold === undefined ? afterCheckAnimation(fn) : window.setTimeout(fn, hold);

/** 勾选动画 + 归位动画（压扁 + 补位/滑动）都放完以后再做的事（比如重画项目卡），连点时顺延，避免早了打断归位。
 *  hold：行勾完停多久才挪（和 settler 的 hold 一致） */
export const afterSettle = (fn: () => void, hold?: number) => {
  if (settleTimer !== null) window.clearTimeout(settleTimer);
  if (reduce() && hold === undefined) {
    settleTimer = window.setTimeout(() => { settleTimer = null; fn(); }, 0);
    return;
  }
  settleTimer = waitHold(() => {
    settleTimer = window.setTimeout(() => { settleTimer = null; fn(); }, reduce() ? 0 : MS * 2 + 80);
  }, hold);
};

/** 如果焦点在即将收进折叠的行里，帮它找一个留在可见区的落点（相邻行或折叠按钮） */
function focusFallback(scope: HTMLElement, leaving: HTMLElement[]): HTMLElement | null {
  const active = document.activeElement;
  if (!active || !leaving.some((r) => r.contains(active))) return null;
  const visible = Array.from(scope.querySelectorAll<HTMLElement>(ROW)).filter(shown);
  const leavingSet = new Set(leaving);
  const idx = visible.findIndex((r) => r.contains(active));
  for (let i = idx + 1; i < visible.length; i++) if (!leavingSet.has(visible[i])) return visible[i];
  for (let i = idx - 1; i >= 0; i--) if (!leavingSet.has(visible[i])) return visible[i];
  return scope.querySelector<HTMLElement>(".lh-pa-toggle");
}

/** 挪一批行：看得见的行从旧位置滑到新位置；挪进收着的折叠的先收起高度，从收着的折叠里出来的展开高度 */
function move(scope: HTMLElement, moves: [HTMLElement, HTMLElement][], after: () => void, stillValid: () => boolean, beforeMove?: () => void) {
  const run = (cleanup?: () => void) => {
    if (!stillValid()) {
      cleanup?.();
      return;
    }
    const leaving = moves.filter(([row, box]) => shown(row) && !staysShown(box)).map(([row]) => row);
    const nextFocus = focusFallback(scope, leaving);
    // 要动画时先记下挪动前的位置；减弱动态效果时直接挪
    const before = reduce() ? null : new Map(Array.from(scope.querySelectorAll<HTMLElement>(`${ROW}, .lh-pa-toggle`)).filter(shown).map((r) => [r, r.getBoundingClientRect().top]));
    beforeMove?.();
    for (const [row, box] of moves) insert(box, row);
    cleanup?.();
    after();
    fitFolds(scope);
    const target = nextFocus?.matches(ROW) ? nextFocus.querySelector<HTMLElement>(".lh-check") ?? nextFocus : nextFocus;
    if (target && !target.hidden && target.isConnected) target.focus({ preventScroll: true });
    if (!before) return;
    for (const r of Array.from(scope.querySelectorAll<HTMLElement>(`${ROW}, .lh-pa-toggle`))) {
      if (!shown(r) || r.hidden) continue;
      const top = before.get(r);
      if (top === undefined) {
        // 从收着的折叠里出来（或新出现的「再显示」按钮）：高度从 0 展开
        const h = r.offsetHeight;
        r.style.boxSizing = "border-box";
        r.style.overflow = "hidden";
        const anim = r.animate(
          [
            { opacity: 0, height: "0px", minHeight: "0px", paddingTop: "0px", paddingBottom: "0px", borderTopWidth: "0px" },
            { opacity: 1, height: `${h}px`, minHeight: "0px" },
          ],
          { duration: MS, easing: EASE },
        );
        void anim.finished.catch(() => undefined).then(() => {
          r.style.overflow = "";
          r.style.boxSizing = "";
        });
        continue;
      }
      const dy = top - r.getBoundingClientRect().top;
      if (Math.abs(dy) > 0.5) r.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: MS, easing: EASE });
    }
  };
  if (reduce()) return run();
  const leaving = moves.filter(([row, box]) => shown(row) && !staysShown(box)).map(([row]) => row);
  if (!leaving.length) return run();
  // 先把要收进折叠的行压扁，下面的行自然跟上来，再真正挪进去
  const anims = leaving.map((row) => {
    const h = row.offsetHeight;
    row.style.boxSizing = "border-box";
    row.style.overflow = "hidden";
    return row.animate(
      [
        { height: `${h}px`, minHeight: "0px", opacity: 1 },
        { height: "0px", minHeight: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px", marginTop: "0px", marginBottom: "0px", borderTopWidth: "0px", borderBottomWidth: "0px" },
      ],
      { duration: MS, easing: EASE, fill: "forwards" },
    );
  });
  const cleanup = () => {
    for (const [i, row] of leaving.entries()) {
      anims[i].cancel();
      row.style.overflow = "";
      row.style.boxSizing = "";
    }
  };
  void Promise.all(anims.map((a) => a.finished.catch(() => undefined))).then(() => run(cleanup));
}

/** 给一张卡的勾选行用：勾完（动画放完）归位。返回给 checkRow 回调用的函数 */
export function settler(scope: HTMLElement, slots: SettleSlots) {
  const limit = slots.limit ?? Infinity;
  return (row: HTMLElement, done: boolean) => waitHold(() => {
    const stillValid = () => row.isConnected && row.hasClass("is-done") === done;
    // 动画期间又点回去了、或者卡片已经重画：不动
    if (!stillValid()) return;
    const moves: [HTMLElement, HTMLElement][] = [];
    const openRows = () => rowsIn(slots.open).filter((r) => !moves.some(([m]) => m === r));
    if (done) {
      moves.push([row, slots.done]);
      // 露出来的少了一条：折叠里没勾的第一条补上来
      const up = slots.rest && rowsIn(slots.rest)[0];
      if (up && openRows().length < limit) moves.push([up, slots.open]);
    } else {
      const open = openRows();
      const lastOpen = open[open.length - 1];
      const fits = !slots.rest || open.length < limit || (lastOpen && orderOf(row) < orderOf(lastOpen));
      moves.push([row, fits ? slots.open : slots.rest!]);
      // 露出来的多了一条：最后一条退回折叠
      if (fits && slots.rest && open.length + 1 > limit && lastOpen) moves.push([lastOpen, slots.rest]);
    }
    move(scope, moves, slots.after, stillValid, slots.before);
  }, slots.hold);
}
