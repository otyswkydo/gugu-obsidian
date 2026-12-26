// 想法卡、追问卡、开放问题卡同一个骨架（界面规则「想法」「方向」）：
//   卡头「‹ k/N ›」按顺序翻卡（首尾相接）；
//   卡里：标题一行（名字 14/600，右边放这张卡自己的小控件）→ 一句问题（14/400，最多两行，总占两行高，翻卡不跳）
//   → 前面聊过的放进最高 200 的吸附小窗上下滑（引用块：左边一道圆头竖线、正文 + 小灰字来源；之前的问答：小灰字问题 + 回答）
//   → 卡底固定「写下想法」。
// 翻卡时内容从右边（往回翻从左边）滑进来，卡片高度顺滑过渡，焦点回到触发按钮。
import { setIcon, type App } from "obsidian";
import { snapWindow } from "./snapWindow";
import { openRecord, type RecordOpts } from "./recordModal";
import { tooltip } from "./tooltip";
import { slideIn, SLIDE_MS } from "./slide";

/** 聊过的小窗最高多少；内容少就按内容高 */
const BODY_H = 200;

/** 翻页小条：‹ k/N ›。wrap：首尾相接（卡片）；不 wrap 时到头按钮变灰（一张卡里的几道题） */
export function pager(parent: HTMLElement, unit: string, i: number, n: number, go: (to: number, step: number) => void, wrap = false, prepend = true) {
  const box = createSpan({ cls: "lh-pager" });
  prepend ? parent.prepend(box) : parent.appendChild(box);
  const step = (icon: string, label: string, to: number) => {
    const b = box.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": label } });
    setIcon(b, icon);
    const at = wrap ? (to + n) % n : to;
    b.disabled = !wrap && (to < 0 || to >= n);
    b.onclick = () => go(at, to < i ? -1 : 1);
  };
  step("chevron-left", `上一${unit}`, i - 1);
  box.createSpan({ cls: "lh-pager-n", text: `${i + 1}/${n}` });
  step("chevron-right", `下一${unit}`, i + 1);
}

// ---- 翻卡动画 ----
interface SwapState { dir: number; fromHeight?: number; focusLabel?: string; fallbackLabel?: string }
const swapping = new Map<string, SwapState>();
const lastEl = new Map<string, HTMLElement>();
const SWAP_EASE = "cubic-bezier(.2, .8, .2, 1)"; // 同 --ls-ease-out
const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** 记下翻之前的高度和焦点，再重画这张卡（redraw）；画完时 swapIn 接着做动画 */
export function swapTo(id: string, redraw: () => void, dir = 1, focusLabel?: string, fallbackLabel?: string) {
  const prevEl = lastEl.get(id);
  const fromHeight = prevEl?.isConnected ? prevEl.getBoundingClientRect().height : swapping.get(id)?.fromHeight;
  const active = document.activeElement;
  const keepFocus = focusLabel && active instanceof HTMLElement && active.getAttribute("aria-label") === focusLabel;
  swapping.set(id, { dir, fromHeight, focusLabel: keepFocus ? focusLabel : undefined, fallbackLabel: keepFocus ? fallbackLabel : undefined });
  redraw();
}

/** 卡片画完时调：有 swapTo 记下的就滑进来、高度从旧的过渡到新的、焦点放回按钮 */
export function swapIn(el: HTMLElement, id: string) {
  lastEl.set(id, el);
  const st = swapping.get(id);
  if (!st) return;
  swapping.delete(id);
  slideIn(() => Array.from(el.children) as HTMLElement[], st.dir, `swap:${id}`);
  const settleAfterMount = () => {
    if (!el.isConnected) return;
    if (!reduceMotion() && st.fromHeight && st.fromHeight > 0) {
      const toHeight = el.getBoundingClientRect().height;
      if (Math.abs(st.fromHeight - toHeight) > 1) {
        el.style.overflow = "hidden";
        const anim = el.animate([{ height: `${st.fromHeight}px` }, { height: `${toHeight}px` }], { duration: SLIDE_MS, easing: SWAP_EASE });
        void anim.finished.catch(() => undefined).then(() => { el.style.overflow = ""; });
      }
    }
    if (st.focusLabel) {
      const col = el.closest(".lh-col");
      const pick = (label?: string) => (label ? col?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]:not(:disabled)`) : null);
      (pick(st.focusLabel) ?? pick(st.fallbackLabel))?.focus({ preventScroll: true });
    }
  };
  queueMicrotask(() => queueMicrotask(() => {
    if (el.isConnected) settleAfterMount();
    else window.requestAnimationFrame(settleAfterMount);
  }));
}

// ---- 骨架 ----
export interface ThreadOpts {
  cls?: string;
  title: string;
  /** 点名字打开文件 */
  onTitle: () => void;
  titleLabel?: string;
  /** 卡里要回答的那一句；muted：不是问题、只是一句状态（如「AI 还没出新题」） */
  question: string;
  muted?: boolean;
  /** 小窗滑到哪儿按它记着 */
  key: string;
}

/** 画一张卡：返回标题行（右边放小控件）、小窗内容层、卡底 */
export function threadCard(parent: HTMLElement, o: ThreadOpts) {
  const card = parent.createDiv({ cls: "lh-thread" + (o.cls ? ` ${o.cls}` : "") });
  const top = card.createDiv({ cls: "lh-thread-top" });
  const name = top.createEl("button", { cls: "lh-thread-name", text: o.title, attr: { type: "button", "aria-label": o.titleLabel ?? `打开：${o.title}` } });
  name.onclick = o.onTitle;
  const q = card.createDiv({ cls: "lh-thread-q" + (o.muted ? " is-muted" : ""), text: o.question });
  tooltip(q, o.question);
  const body = snapWindow(card, o.key, BODY_H).content;
  const foot = card.createDiv({ cls: "lh-thread-foot" });
  return { card, top, name, body, foot };
}

/** 引用块：左边一道圆头竖线、正文，下面一行小灰字写从哪来 */
export function noteBlock(body: HTMLElement, text: string | ((el: HTMLElement) => void), source?: string) {
  const box = body.createDiv({ cls: "lh-thread-note lh-snap-at" });
  if (typeof text === "string") box.createDiv({ cls: "lh-thread-text", text });
  else text(box.createDiv({ cls: "lh-thread-text" }));
  if (source) box.createDiv({ cls: "lh-thread-src", text: source });
  return box;
}

/** 之前的一问一答：小灰字问题（前面带日期，写成 1/5），下面是回答；onOpen 给了就整块可点 */
export function talkBlock(body: HTMLElement, q: string, a: string, date?: string, onOpen?: () => void) {
  const box = onOpen
    ? body.createEl("button", { cls: "lh-thread-talk lh-snap-at", attr: { type: "button", "aria-label": `打开问答：${q}` } })
    : body.createDiv({ cls: "lh-thread-talk lh-snap-at" });
  if (onOpen) box.onclick = onOpen;
  box.createDiv({ cls: "lh-thread-src", text: date ? `${date}　${q}` : q });
  box.createDiv({ cls: "lh-thread-text", text: a });
  return box;
}

/** 小窗里还没东西时的一句话 */
export function emptyBlock(body: HTMLElement, text: string) {
  body.createDiv({ cls: "lh-thread-src", text });
}

/** 卡底的「写下想法」：打开写一段话的弹窗。disabled 给了就灰着，悬停说明为什么；primary：黑底主角卡里用白底主按钮 */
export function writeButton(foot: HTMLElement, app: App, o: Omit<RecordOpts, "placeholder"> & { placeholder?: string; primary?: boolean }, disabled?: string) {
  const btn = foot.createEl("button", { cls: `${o.primary ? "ls-btn-primary" : "ls-btn"} lh-thread-write`, text: "写下想法", attr: { type: "button", "aria-haspopup": "dialog" } });
  if (disabled) {
    btn.disabled = true;
    tooltip(btn, disabled);
    return btn;
  }
  btn.onclick = () => openRecord(app, { placeholder: "写点什么", ...o }, btn);
  return btn;
}

/** 来源链接写成人看得懂的：去掉块 id（#^q2026…）和标题锚点、文件夹，只留文件名或日期 */
export function sourceLabel(link: string): string {
  const file = link.split("#")[0].split("|")[0].trim();
  // 问答文件名带「问答 · 」前缀（qa.ts answerName），显示时换成冒号
  return file.split("/").pop()!.replace(/\.md$/, "").replace(/^问答 · /, "问答：") || link;
}
