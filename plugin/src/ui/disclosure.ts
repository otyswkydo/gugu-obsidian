let foldSeq = 0;

/** 一个项目「展开 / 收起」（参考 Radix Primitives Collapsible data-state + aria-controls，MIT）：
 *  按钮写清楚还有几条，带个箭头；高度有动画（减少动态效果时直接出现）。
 *  收着的折叠不占位置（display: none），不会和按钮之间多出一道间距。
 *  fit（默认开）：卡片下面本来就有空白、展开也不会让卡片变长时，fitFolds 直接展开、不显示按钮
 *  label：收着时按钮上的字（展开的不是多出来的几条、而是这一条的详情时写「展开」） */
export function disclosure(parent: HTMLElement, more: number, fill: (inner: HTMLElement) => void, options: { open?: boolean; onToggle?: (open: boolean) => void; fit?: boolean; label?: string } = {}) {
  const isOpen = !!options.open;
  const foldId = `ls-fold-${++foldSeq}`;
  const state = isOpen ? "open" : "closed";
  const btn = parent.createEl("button", { cls: "ls-btn-text lh-pa-toggle" + (isOpen ? " is-open" : ""), attr: { type: "button", "aria-expanded": String(isOpen), "aria-controls": foldId, "data-state": state } });
  const label = btn.createSpan();
  btn.createSpan({ cls: "lh-pa-chev", attr: { "aria-hidden": "true" } });
  const paint = (on: boolean) => {
    btn.dataset.closed = options.label ?? `再显示 ${more} 条`;
    label.setText(on ? "收起" : btn.dataset.closed);
  };
  paint(isOpen);
  const fold = parent.createDiv({ cls: "lh-fold" + (isOpen ? " is-open" : " is-gone") + (options.fit === false ? "" : " lh-fit"), attr: { id: foldId, "data-state": state } });
  fold.inert = !isOpen;
  const inner = fold.createDiv({ cls: "lh-fold-inner" }).createDiv({ cls: "lh-pa-list" });
  fill(inner);
  // 按钮放在折叠的下面：展开以后「收起」在列表最后
  fold.after(btn);
  btn.onclick = () => {
    const on = !fold.hasClass("is-open");
    setFold(fold, on, true);
    options.onToggle?.(on);
  };
  return { inner };
}

// 列表一律放进吸附小窗（ui/snapWindow.ts snapList）；折叠只给「以后 N 条」「之后的提醒 N 条」这类。

const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const pendingHide = new WeakMap<HTMLElement, () => void>();

/** 开 / 关一个折叠。animate：从 display: none 先放回来、等一帧再变高；关上的动画放完再拿掉 */
function setFold(fold: HTMLElement, on: boolean, animate: boolean) {
  pendingHide.get(fold)?.();
  pendingHide.delete(fold);
  const next = fold.nextElementSibling as HTMLElement | null;
  const btn = next?.hasClass("lh-pa-toggle") ? next : null;
  const state = on ? "open" : "closed";
  fold.inert = !on;
  fold.setAttr("data-state", state);
  btn?.toggleClass("is-open", on);
  btn?.setAttr("aria-expanded", String(on));
  btn?.setAttr("data-state", state);
  if (btn?.dataset.closed) (btn.firstElementChild as HTMLElement | null)?.setText(on ? "收起" : btn.dataset.closed);
  if (!animate || reduceMotion()) {
    fold.toggleClass("is-gone", !on);
    fold.toggleClass("is-open", on);
    return;
  }
  if (on) {
    fold.removeClass("is-gone");
    void fold.offsetHeight; // 先按收着的样子排一次，动画才有起点
    fold.addClass("is-open");
    return;
  }
  fold.removeClass("is-open");
  if (fold.hasClass("is-gone")) return;
  const finish = () => {
    cancel();
    if (fold.inert) fold.addClass("is-gone");
  };
  const onEnd = (e: TransitionEvent) => {
    if (e.target === fold && e.propertyName === "grid-template-rows") finish();
  };
  const timer = window.setTimeout(finish, 450);
  const cancel = () => {
    fold.removeEventListener("transitionend", onEnd);
    window.clearTimeout(timer);
    if (pendingHide.get(fold) === cancel) pendingHide.delete(fold);
  };
  pendingHide.set(fold, cancel);
  fold.addEventListener("transitionend", onEnd);
}

/** 卡片下面的空白放得下就直接展开（不要按钮）；放不下的照旧收着。
 *  判断：展开以后，这一块区块（.lh-col）自己该有的高度不超过它现在占的地方——
 *  栅格里被同一行别的卡拉高的、项目卡格子里矮的那张，都算空白。
 *  只动标了 lh-fit、用户没点开过的折叠；每次先把上次自动展开的收回去再量 */
export function fitFolds(scope: HTMLElement, measure = true) {
  const folds = Array.from(scope.querySelectorAll<HTMLElement>(".lh-fold.lh-fit"));
  for (const f of folds) if (f.hasClass("is-auto")) {
    f.removeClass("is-auto");
    (f.nextElementSibling as HTMLElement | null)?.removeClass("is-auto");
    setFold(f, false, false);
  }
  // 一栏（手机、窄窗口）：卡片上下紧挨着，下面没有空白，展开一定放不下；不量，省掉每个折叠一次强制重排
  if (!measure || !folds.length) return;

  interface Candidate {
    f: HTMLElement;
    btn: HTMLElement | null;
    col: HTMLElement;
    inGrid: boolean;
  }

  // 1. 纯 DOM 筛选候选（不触发布局）：跳过已开、隐藏、嵌套折叠、含已完成项的，以及下面不可能有空白的卡片
  const queue: Candidate[] = [];
  for (const f of folds) {
    if (f.hasClass("is-open") || f.hidden || f.closest(".lh-fold:not(.lh-fit), .lh-fold:not(.is-open) .lh-fold")) continue;
    if (f.querySelector(".lh-item.is-done")) continue; // 勾掉的收在折叠里，放得下也不自动展开（ui/settle.ts）
    const col = f.closest<HTMLElement>(".lh-col");
    if (!col) continue;
    const parent = col.parentElement;
    // 用 class 判断父容器是不是 CSS Grid，避免 getComputedStyle 强制样式计算
    const inGrid = !!parent && (parent.hasClass("lh-bento") || (!parent.hasClass("lh-sections") && parent.style.display === "grid"));
    const inSubGrid = col.hasClass("is-group") || !!f.closest(".lh-proj");
    // 全宽卡和普通垂直 flex 列里的卡下面没有多余空白，展开一定会拉长卡片，不需要试探
    if (!inGrid && !inSubGrid) continue;
    queue.push({ f, btn: f.nextElementSibling as HTMLElement | null, col, inGrid });
  }
  if (!queue.length) return;

  // 2. 分阶段批量（先统一读、再统一写、再统一读、再统一写）；
  //    同一张 .lh-col 里若有多个折叠拆到下一批，保证结果和逐个试探完全一致
  let remaining = queue;
  while (remaining.length) {
    const batch: Candidate[] = [];
    const next: Candidate[] = [];
    const seenCol = new Set<HTMLElement>();
    for (const item of remaining) {
      if (seenCol.has(item.col)) next.push(item);
      else {
        seenCol.add(item.col);
        batch.push(item);
      }
    }
    remaining = next;

    // 阶段 1（读）：统一读可见性与初始可用高度（用高度差而非绝对 bottom，避免同列上方卡片试探时下移干扰）
    const active: (Candidate & { avail: number })[] = [];
    for (const item of batch) {
      if (item.col.offsetParent === null) continue;
      const colRect = item.col.getBoundingClientRect();
      active.push({ ...item, avail: colRect.bottom - colRect.top });
    }
    if (!active.length) continue;

    // 阶段 2（写）：统一展开试探
    for (const item of active) {
      // 量区块自己该有的高度：栅格里不让它被同一行别的卡片拉高
      if (item.inGrid) item.col.style.alignSelf = "start";
      setFold(item.f, true, false);
      item.btn?.addClass("is-auto");
      item.f.addClass("is-auto", "is-instant");
    }

    // 阶段 3（读）：统一量展开后的高度（所有候选共享一次强制排版）
    const results = active.map((item) => item.col.getBoundingClientRect().height <= item.avail + 0.5);

    // 阶段 4（写）：统一清理临时样式并收起放不下的折叠
    for (let i = 0; i < active.length; i++) {
      const item = active[i];
      if (item.inGrid) item.col.style.alignSelf = "";
      item.f.removeClass("is-instant");
      if (results[i]) continue;
      item.f.removeClass("is-auto");
      item.btn?.removeClass("is-auto");
      setFold(item.f, false, false);
    }
  }
}
