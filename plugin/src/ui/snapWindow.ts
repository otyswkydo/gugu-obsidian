// 会吸附的小窗：一串行放进一个能上下滑的窗口，滑一下翻一条、停下吸到行顶（CSS scroll-snap，同日历时间轴）。
// 默认按像素定高（base），列表按行数定高（{ rows }）：窗高是前几行的实际高度，再露下一行的一截、底边淡出，提示还能往下滑；滑下去以后上边也淡出，不切出一道硬边；只能上下滑；
// 字少的行一窗放得多、字多的放得少。按行数数的是「一行行」：两栏横排的格子同一行的算一行。
// 卡片被同一行别的卡拉高时（项目卡的格子），按像素定高的小窗把卡里的空白也占满（styles/base.css .lh-snap 的 flex-grow），多显示几条，最多到全部行。
// 行没有窗高多时不滑，窗高就是行的总高。滑到哪儿按 key 记在内存里，卡片重画后回到原处（不给 key 不记）。
const where = new Map<string, number>();

/** 列表先露几行（界面规则「列表行」） */
export const SHOWN = 3;

/** 下一行露出来的那一截：半行，最多 20px（和底边淡出一样高） */
const PEEK = 20;

/** 前 rows 行（按行顶分行）加下一行露一截的高度；不到 rows + 1 行时返回 null（不用滑） */
export function rowsLimit(content: HTMLElement, rows: number): number | null {
  const top0 = content.getBoundingClientRect().top;
  let lines = 0;
  let lastTop = -Infinity;
  for (const child of Array.from(content.children)) {
    const r = child.getBoundingClientRect();
    if (!r.height) continue;
    if (r.top - lastTop < 1) continue; // 同一行的格子
    lastTop = r.top;
    if (lines++ === rows) return Math.ceil(r.top - top0 + Math.min(r.height / 2, PEEK));
  }
  return null;
}

/** base：像素定高，或按行数定高；按行数的加 grow，卡片被拉高时跟着占满（作品） */
export function snapWindow(parent: HTMLElement, key: string | null, base: number | { rows: number; grow?: boolean }) {
  const grow = typeof base === "number" || !!base.grow;
  const win = parent.createDiv({ cls: "lh-snap" + (typeof base === "number" ? "" : " is-rows") + (grow ? " is-grow" : "") });
  const content = win.createDiv({ cls: "lh-snap-inner" });
  // 按像素定高的先把窗高定下来：ResizeObserver 要等排版后才回调，在那之前量卡片高度（翻卡的高度动画）会量到没定高的样子，
  // 动画放完才跳成真正的高度（想法卡翻页时突然变长）
  if (typeof base === "number") win.style.maxHeight = `${base}px`;

  // 按内容层的高度算，不用 scrollHeight：行里伸出去的点击区（习惯格子上下负外边距）会把 scrollHeight 撑大，滑到底、甚至不用滑时底边也一直淡出
  const edge = () => {
    const on = win.hasClass("is-scroll");
    win.toggleClass("has-more", on && win.scrollTop + win.clientHeight < content.offsetHeight - 1);
    win.toggleClass("has-prev", on && win.scrollTop > 1);
  };

  // 行在窗里挪位置时（勾完排到最后）：先停住吸附，不然浏览器会跟着原来吸住的那行滚过去；fit 里恢复
  let frozen: number | null = null;
  const freeze = () => {
    if (frozen === null) frozen = win.scrollTop;
    win.addClass("is-moving");
  };

  const fit = () => {
    const total = content.offsetHeight;
    if (!total) return; // 还没排版（卡片藏着）：等 ResizeObserver
    const limit = typeof base === "number" ? base : rowsLimit(content, base.rows) ?? total;
    win.style.height = `${Math.min(total, limit)}px`;
    // 被卡片拉高时最多长到放下全部行，不在窗里留空白
    win.style.maxHeight = `${grow ? total : limit}px`;
    win.toggleClass("is-scroll", total > limit);
    if (frozen !== null) {
      win.scrollTop = frozen;
      frozen = null;
      win.removeClass("is-moving");
    } else if (!win.hasClass("is-ready")) {
      win.scrollTop = (key && where.get(key)) || 0;
      win.addClass("is-ready");
    }
    edge();
  };

  win.addEventListener("scroll", () => {
    if (key && win.hasClass("is-ready")) where.set(key, win.scrollTop);
    edge();
  }, { passive: true });
  // 行变了（换屏宽、卡片从藏着到出现）、小窗被卡片拉高了：重算
  const ro = new ResizeObserver(() => fit());
  ro.observe(content);
  ro.observe(win);
  return { win, content, fit, freeze };
}

/** 一串同样的行放进按行数定高的吸附小窗（先露 rows 行、下一行露一截）；卡片、弹窗、浮层里的列表都用它，不各自数。
 *  行画在小窗里（draw 拿到的 parent 是小窗的内容层），行间距跟外面的列表一样 */
export function snapList<T>(
  parent: HTMLElement,
  items: readonly T[],
  draw: (parent: HTMLElement, item: T, index: number) => void,
  options: { rows?: number; key?: string; /** 卡片被同排拉高时跟着占满 */ grow?: boolean } = {},
) {
  const snap = snapWindow(parent, options.key ?? null, { rows: options.rows ?? SHOWN, grow: options.grow });
  items.forEach((item, i) => draw(snap.content, item, i));
  return snap;
}
