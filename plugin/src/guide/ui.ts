import { focusFirst, setupOverlayFocus } from "../ui/focus";
import { slideIn } from "../ui/slide";
import { trackOverlay } from "../ui/overlays";
import { popup } from "../ui/popup";
// 指南的界面：横幅（示例说明、术语、设置说明、回到我的库）、右下角分步引导。页面本身是真实组件。
import { Platform, setIcon } from "obsidian";
import { SETTINGS_HELP, filterTerms, groupTerms, termSegments, termsSeenBefore, tourFor, type GuidePage, type GuideState, type TourStep } from "./data";
import type { GlossTerm } from "../modules/ask/glossary";

export interface GuideCtx {
  /** 术语表每条的第一句（来自 系统/GLOSSARY.md） */
  terms: GlossTerm[];
  /** 首次预览：横幅按钮写「开始用我的库」 */
  first?: boolean;
  exit(): void;
}


/** 图标按钮：图标走 setIcon，文字只给读屏 */
function iconBtn(parent: HTMLElement, icon: string, label: string, cls: string, onClick: () => void) {
  const b = parent.createEl("button", { cls, attr: { "aria-label": label } });
  setIcon(b, icon);
  b.onclick = onClick;
  return b;
}

/** 顶部横幅（电脑）。页面本身是真实页面组件，由 view 照常画在横幅下面。手机和窄屏不画横幅，改由右下角「示例库」打开同样几项 */
export function renderGuideBanner(root: HTMLElement, ctx: GuideCtx) {
  const banner = root.createDiv({ cls: "lh-guide-banner" });
  banner.createEl("strong", { text: "这是示例库：用了一个月" });
  const refs = banner.createSpan({ cls: "lh-guide-refs" });
  for (const [text, run] of refActions(root, ctx)) refs.createEl("button", { text, cls: "ls-btn" }).onclick = run;
  banner.createSpan({ cls: "lh-guide-spacer" });
  banner.createEl("button", { text: exitText(ctx), cls: `lh-guide-home ${ctx.first ? "ls-btn-primary" : "ls-btn"}` }).onclick = ctx.exit;
}

const exitText = (ctx: GuideCtx) => (ctx.first ? "开始用我的库" : "回到我的库");
const refActions = (root: HTMLElement, ctx: GuideCtx): [string, () => void][] => [
  ["术语", () => openGlossary(root, ctx.terms)],
  ["设置说明", () => openOverlay(root, "设置说明", settingsBody)],
];

/** 这一步要放大的真实元素：card 按卡片标题找（「今日状态」是心情、习惯两张），el 按选择器找 */
function targets(root: HTMLElement, step: TourStep): HTMLElement[] {
  const all = (sel: string) => Array.from(root.querySelectorAll<HTMLElement>(sel));
  const one = (e: Element | null | undefined) => (e ? [e as HTMLElement] : []);
  if (step.el) return one(root.querySelector(step.el));
  if (!step.card) return [];
  if (step.card === "今日状态") return all('[data-card="checkin"], [data-card="routines-habits"]');
  const title = all(".lh-col-label, .lh-card-title, .lh-rp-k").find((t) => t.textContent?.trim() === step.card);
  if (title) return one(title.closest(".lh-col, .lh-card, .lh-rp-cell"));
  // 没有标题行的卡（今天页的记一笔输入框）按控件的 aria-label 找
  return one(all("[aria-label]").find((e) => e.getAttribute("aria-label") === step.card && e.closest(".lh-col"))?.closest(".lh-col"));
}

/** 放大时每边多出约 8px：小卡片看得出来，整行的大卡片不会顶出页面 */
const GROW = 16;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 右下角分步引导；返回清理函数 */
export function mountTour(host: HTMLElement, root: HTMLElement, at: { page: GuidePage; state: GuideState }, ctx: GuideCtx) {
  const { terms } = ctx;
  const mobile = Platform.isPhone;
  const steps = tourFor(at.page, at.state);
  const known = new Set(terms.map((t) => t.n));
  const chipHost = host.createDiv({ cls: "lh-guide-tour-host" });
  let i = 0;
  // 进指南页引导总是展开；点「×」只收起这一次，点外面不收
  let open = steps.length > 0;
  /** 亮起 els，别的放下；页面其余部分退淡（样式里按 .has-lit 找） */
  const light = (els: HTMLElement[]) => {
    root.querySelectorAll<HTMLElement>(".is-lit").forEach((e) => { if (!els.includes(e)) e.removeClass("is-lit"); });
    for (const e of els) {
      e.style.setProperty("--lh-lit", String(1 + GROW / Math.max(e.offsetWidth, e.offsetHeight, 200)));
      e.addClass("is-lit");
    }
    root.toggleClass("has-lit", els.length > 0);
    root.toggleClass("is-touring", open); // 页尾留出空，最下面的卡也能停到中间，不被引导卡挡住
  };
  let offKey: (() => void) | undefined;
  /** 点「引导」打开时把焦点放进卡里；页面进来自动出现时不抢焦点 */
  let focusCard = false;
  /** dir：换步的方向，内容从那边滑进来；0 是刚打开或收起 */
  const draw = (dir = 0) => {
    offKey?.();
    offKey = undefined;
    const before = dir ? chipHost.firstElementChild?.getBoundingClientRect() : undefined;
    chipHost.empty();
    chipHost.toggleClass("is-left", open && !!steps[i].left);
    chipHost.style.setProperty("--lh-tour-left", `${root.offsetLeft + 24}px`);
    if (!open) {
      light([]);
      const chip = chipHost.createEl("button", { cls: "lh-guide-chip" });
      setIcon(chip.createSpan(), "chevron-right");
      chip.createSpan({ cls: "is-wide-only", text: "引导" });
      chip.createSpan({ cls: "is-narrow-only", text: "示例库" });
      chip.toggleClass("is-no-tour", !steps.length);
      // 在卡里操作着关掉的（跳过、完成、Esc），焦点回到「引导」
      if (focusCard) chip.focus({ preventScroll: true });
      const start = () => {
        open = true;
        focusCard = true;
        i = 0;
        draw();
      };
      chip.onclick = () => {
        if (!host.hasClass("is-narrow")) return start();
        popup(chip, "lh-oq-pop", "示例库", (pop, close) => {
          const add = (text: string, run: () => void) => {
            pop.createEl("button", { cls: "ls-btn-text", text, attr: { type: "button" } }).onclick = () => { close(false); run(); };
          };
          if (steps.length) add("引导", start);
          for (const [text, run] of refActions(root, ctx)) add(text, run);
          add(exitText(ctx), ctx.exit);
        });
      };
      return;
    }
    const s = steps[i];
    const els = targets(root, s).filter((e) => e.offsetWidth > 0); // 窄屏不显示的（记一笔输入框）不算
    light(els);
    // 放得下就停在正中间，四周露出来的都退淡；比一屏高的从头看
    els[0]?.scrollIntoView({ block: els[0].offsetHeight < host.clientHeight * 0.7 ? "center" : "start", behavior: calm() ? "auto" : "smooth" });
    const box = chipHost.createDiv({ cls: `ls-surface lh-guide-tour${dir ? "" : " is-entering"}`, attr: { role: "dialog", "aria-label": "引导" } });
    const head = box.createDiv({ cls: "lh-guide-tour-head" });
    head.createEl("strong", { text: s.n });
    head.createSpan({ cls: "lh-meta", text: `${i + 1} / ${steps.length}` });
    const skip = () => {
      focusCard = box.contains(host.ownerDocument.activeElement);
      open = false;
      draw();
    };
    iconBtn(head, "x", "跳过", "ls-btn-icon lh-guide-tour-x", skip);
    // Esc 等于「跳过」：焦点在卡里，或者焦点不在任何地方（body）时才接；别的弹窗有焦点时不抢它们的 Esc（#144 R8）
    const doc = host.ownerDocument;
    // 捕获阶段先看：这时别的弹窗还没被它自己的 Esc 关掉，有弹窗开着就不接
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      const active = doc.activeElement;
      if (!(active === doc.body || !active || box.contains(active))) return;
      if (doc.querySelector(".modal-container, .lh-popup, dialog[open], .lh-guide-overlay")) return;
      e.preventDefault();
      skip();
    };
    doc.addEventListener("keydown", onKey, true);
    offKey = () => doc.removeEventListener("keydown", onKey, true);
    // 正文里的术语：第一次出现是虚线链接，点了打开术语浮层并定位到该条
    const body = box.createEl("p");
    const seen = termsSeenBefore(steps, i, mobile);
    for (const seg of termSegments(mobile && s.m ? s.m : s.t, seen, known)) {
      if (!("term" in seg)) body.appendText(seg.text);
      else {
        const a = body.createEl("a", { cls: "lh-guide-tm", text: seg.text, href: "#", attr: { "data-term": seg.term } });
        a.onclick = (e) => {
          e.preventDefault();
          openGlossary(root, terms, seg.term);
        };
      }
    }
    const row = box.createDiv({ cls: "lh-guide-tour-row" });
    row.createEl("button", { text: exitText(ctx), cls: "ls-btn-text lh-guide-exit is-narrow-only", attr: { type: "button" } }).onclick = ctx.exit;
    const prev = row.createEl("button", { text: "上一步", cls: "ls-btn" });
    prev.disabled = i === 0;
    prev.onclick = () => {
      focusCard = true;
      i--;
      draw(-1);
    };
    row.createEl("button", { cls: "ls-btn-primary", text: i < steps.length - 1 ? "下一步" : "完成" }).onclick = () => {
      focusCard = true;
      if (i < steps.length - 1) {
        i++;
        return draw(1);
      }
      open = false;
      draw();
    };
    // 换步时卡片重画：焦点原来在卡里就留在卡里
    // 换步：文字滑进来，卡片从上一步的高度长到这一步的高度，按钮位置不跳
    if (dir) {
      slideIn([head.querySelector("strong")!, body], dir, "guide-tour");
      const after = box.getBoundingClientRect();
      const dx = before ? before.left - after.left : 0;
      if (before && (dx || Math.abs(before.height - after.height) > 1) && !calm())
        box.animate([{ height: `${before.height}px`, transform: `translateX(${dx}px)` }, { height: `${after.height}px`, transform: "none" }], { duration: dx ? 420 : 220, easing: "cubic-bezier(.2, .8, .2, 1)" });
    }
    if (focusCard) focusFirst(box, row.querySelector<HTMLElement>(".ls-btn-primary"));
  };
  draw();
  return () => {
    offKey?.();
    light([]);
    chipHost.remove();
  };
}

const guideSheets = new WeakMap<HTMLElement, () => void>();

/** 浮层：电脑居中，手机是底部弹层（样式里区分） */
function openOverlay(root: HTMLElement, title: string, fill: (body: HTMLElement) => void) {
  guideSheets.get(root)?.();
  const wrap = root.createDiv({ cls: "lh-guide-overlay" });
  const sheet = wrap.createDiv({ cls: "ls-surface lh-guide-sheet", attr: { role: "dialog", "aria-label": title } });
  const head = sheet.createDiv({ cls: "lh-guide-sheet-head" });
  head.createEl("h2", { text: title });
  let closed = false;
  let cleanupFocus: ((restore?: boolean) => void) | null = null;
  const untrack = trackOverlay(wrap.ownerDocument, () => close(false));
  const close = (refocus = true) => {
    if (closed) return;
    closed = true;
    untrack();
    guideSheets.delete(root);
    wrap.remove();
    cleanupFocus?.(refocus);
  };
  guideSheets.set(root, () => close(false));
  wrap.onclick = (e) => e.target === wrap && close(true);
  iconBtn(head, "x", "关闭", "ls-btn-icon", () => close(true));
  fill(sheet.createDiv({ cls: "lh-guide-sheet-body" }));
  cleanupFocus = setupOverlayFocus(sheet, {
    initialFocus: sheet.querySelector<HTMLElement>("input[type='search']"),
    onEscape: () => close(true),
  });
}

/** 术语浮层；focus 是术语名时，清掉筛选、滚到那一条并标出来 */
function openGlossary(root: HTMLElement, terms: GlossTerm[], focus?: string) {
  openOverlay(root, "术语", (b) => glossaryBody(b, terms, focus));
}

function glossaryBody(body: HTMLElement, terms: GlossTerm[], focus?: string) {
  const input = body.createEl("input", { type: "search", placeholder: "筛选术语", attr: { "aria-label": "筛选术语" } });
  const meta = body.createDiv({ cls: "lh-meta" });
  const list = body.createDiv();
  const draw = () => {
    const shown = filterTerms(terms, input.value);
    meta.setText(`共 ${terms.length} 条`);
    list.empty();
    for (const g of groupTerms(shown)) {
      const grp = list.createDiv({ cls: "lh-guide-group" });
      grp.createEl("h3", { text: g.name });
      for (const { term } of g.items) {
        const row = grp.createDiv({ cls: "lh-guide-term", attr: { "data-term": term.n } });
        row.createEl("b", { text: term.n });
        row.createSpan({ text: term.d });
      }
    }
    if (!shown.length) list.createDiv({ cls: "lh-meta", text: "没有匹配的术语" });
  };
  input.oninput = draw;
  draw();
  if (focus) {
    const row = Array.from(list.querySelectorAll<HTMLElement>(".lh-guide-term")).find((r) => r.dataset.term === focus);
    row?.addClass("is-hl");
    row?.scrollIntoView({ block: "center" });
  }
}

function settingsBody(body: HTMLElement) {
  for (const s of SETTINGS_HELP) {
    const section = body.createDiv({ cls: "lh-guide-set" });
    const toggle = section.createEl("button", { attr: { type: "button", "aria-expanded": "false" } });
    setIcon(toggle.createSpan({ cls: "lh-guide-set-ic", attr: { "aria-hidden": "true" } }), "chevron-right");
    toggle.createSpan({ text: s.title });
    const content = section.createDiv({ cls: "lh-guide-set-content", attr: { hidden: "" } });
    toggle.onclick = () => {
      content.hidden = !content.hidden;
      toggle.setAttribute("aria-expanded", String(!content.hidden));
    };
    for (const b of s.body) {
      if (typeof b === "string") content.createEl("p", { text: b });
      else if ("list" in b) {
        const list = content.createEl("ul");
        for (const x of b.list) list.createEl("li", { text: x });
      } else content.createEl("pre", { text: b.code });
    }
  }
}
