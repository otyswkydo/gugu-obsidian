// 主页「搜索我的东西」：搜索框和结果页（逻辑在 src/search/，这里只画）。
// 结果分两块：上面图片和 PDF 的网格（点开原件），下面笔记和文件的列表；不折叠，往下滚到底再接着画下一批
import { setIcon, type App } from "obsidian";
import { isAssetPath, type SearchHit, type Snippet } from "../search/core";
import { emptyState } from "./info";
import { tooltip } from "./tooltip";

/** 一批画多少条：滚到底再画下一批，几百条命中时不一次塞满 DOM */
const BATCH = 40;

export interface SearchBar { el: HTMLElement; input: HTMLInputElement; set(q: string): void; focus(): void }

/** 搜索框：放大镜 + 输入 + 有字时出现的清除。输入法组字期间不搜，组完再搜；Esc 清空 */
export function searchBar(parent: HTMLElement, on: { query(q: string): void; close(): void }): SearchBar {
  const el = parent.createDiv({ cls: "lh-search-bar ls-surface" });
  setIcon(el.createSpan({ cls: "lh-search-icon", attr: { "aria-hidden": "true" } }), "search");
  const input = el.createEl("input", { cls: "lh-search-input", attr: { type: "search", placeholder: "搜索", "aria-label": "搜索我的东西", enterkeyhint: "search", autocomplete: "off", spellcheck: "false" } });
  const clear = el.createEl("button", { cls: "ls-btn-icon lh-search-clear", attr: { type: "button", "aria-label": "清空搜索" } });
  setIcon(clear, "x");
  const sync = () => (clear.hidden = !input.value);
  let composing = false;
  input.addEventListener("compositionstart", () => (composing = true));
  input.addEventListener("compositionend", () => {
    composing = false;
    sync();
    on.query(input.value);
  });
  input.addEventListener("input", () => {
    sync();
    if (!composing) on.query(input.value);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.isComposing) {
      e.preventDefault();
      on.close();
    }
    // 手机键盘上的「搜索」：收起键盘，让出整屏看结果
    if (e.key === "Enter" && !e.isComposing) input.blur();
  });
  clear.onclick = () => on.close();
  sync();
  return {
    el,
    input,
    set(q) {
      input.value = q;
      sync();
    },
    focus: () => input.focus(),
  };
}

/** 一段文字按命中区间拆开，命中的包进 <mark> */
function marked(parent: HTMLElement, text: string, marks: Array<[number, number]>) {
  let at = 0;
  for (const [from, to] of [...marks].sort((a, b) => a[0] - b[0])) {
    if (from < at) continue;
    if (from > at) parent.appendText(text.slice(at, from));
    parent.createEl("mark", { cls: "lh-search-mark", text: text.slice(from, to) });
    at = to;
  }
  if (at < text.length) parent.appendText(text.slice(at));
}

function snippetEl(parent: HTMLElement, s: Snippet | null, cls: string) {
  if (!s) return;
  marked(parent.createDiv({ cls }), s.text, s.marks);
}

/** 扩展名大写，给文档、纯文本行做附注 */

export interface ResultsCtx {
  app: App;
  open(path: string): void;
  /** 没找到时「清空搜索」 */
  clear(): void;
  /** 换了新词：格子和行依次淡入；同一个词因为文件变动重画时不动，免得闪 */
  fresh: boolean;
}

/** 依次淡入时前几个错开，后面的一起出来（不让人等） */
const STAGGER = 12;

/** 滚到底再画下一批：最后放一个哨兵，进视口就接着画 */
function lazyList<T>(box: HTMLElement, items: T[], draw: (item: T) => HTMLElement) {
  let shown = 0;
  let io: IntersectionObserver | null = null;
  const sentinel = createDiv({ cls: "lh-search-more", attr: { "aria-hidden": "true" } });
  const more = () => {
    const end = Math.min(items.length, shown + BATCH);
    // 只有第一批错开；滚到底接着画的直接淡入
    for (; shown < end; shown++) draw(items[shown]).style.setProperty("--i", String(shown < BATCH ? Math.min(shown, STAGGER) : 0));
    if (shown < items.length) box.appendChild(sentinel);
    else {
      sentinel.remove();
      io?.disconnect();
    }
  };
  more();
  if (shown < items.length && typeof IntersectionObserver !== "undefined") {
    io = new IntersectionObserver((entries) => {
      if (!box.isConnected) return io?.disconnect();
      if (entries.some((e) => e.isIntersecting)) more();
    });
    io.observe(sentinel);
  }
}

function section(parent: HTMLElement, icon: string, label: string, count: number) {
  const box = parent.createDiv({ cls: "lh-search-section" });
  const head = box.createDiv({ cls: "lh-search-head" });
  setIcon(head.createSpan({ cls: "lh-col-icon", attr: { "aria-hidden": "true" } }), icon);
  head.createSpan({ cls: "lh-col-label", text: label });
  head.createSpan({ cls: "lh-search-count", text: String(count) });
  return box;
}

/** 图片格子：缩略图（读不出来的图，比如电脑上的 HEIC，换成图标）+ 命中片段；PDF 格子：浅底图标 + 文件名 */
function cell(grid: HTMLElement, hit: SearchHit, ctx: ResultsCtx): HTMLElement {
  const name = hit.open.slice(hit.open.lastIndexOf("/") + 1);
  const b = grid.createEl("button", { cls: "lh-search-cell", attr: { type: "button" } });
  b.setAttribute("aria-label", `打开 ${name}`);
  const thumb = b.createDiv({ cls: "lh-search-thumb" });
  const fallback = (icon: string) => {
    thumb.empty();
    thumb.addClass("is-file");
    setIcon(thumb.createSpan({ cls: "lh-search-thumb-icon" }), icon);
    thumb.createSpan({ cls: "lh-search-thumb-name", text: name });
  };
  const file = hit.kind === "image" ? ctx.app.vault.getFileByPath(hit.open) : null;
  const src = file ? ctx.app.vault.getResourcePath(file) : "";
  if (src) {
    const img = thumb.createEl("img", { attr: { src, alt: name, loading: "lazy", decoding: "async" } });
    img.onerror = () => fallback("image");
    // 悬停（手机长按）先看大图，大概看清内容；点开才进原图看细节
    tooltip(b, { label: `打开 ${name}`, cls: "ls-surface lh-search-preview", draw: (tip) => {
      if (!thumb.hasClass("is-file")) tip.createEl("img", { attr: { src, alt: "" } });
    } });
  } else fallback(hit.kind === "pdf" ? "file-text" : "image");
  const cap = b.createDiv({ cls: "lh-search-cap" });
  if (hit.page) cap.createSpan({ cls: "lh-search-page", text: `第 ${hit.page} 页 ` });
  if (hit.snippet) marked(cap, hit.snippet.text, hit.snippet.marks);
  else marked(cap, hit.title, hit.titleMarks);
  b.onclick = () => ctx.open(hit.open);
  return b;
}

function row(list: HTMLElement, hit: SearchHit, ctx: ResultsCtx): HTMLElement {
  const b = list.createEl("button", { cls: "lh-search-row", attr: { type: "button" } });
  const top = b.createDiv({ cls: "lh-search-row-top" });
  marked(top.createSpan({ cls: "lh-search-title" }), hit.title, hit.titleMarks);
  top.createSpan({ cls: isAssetPath(hit.open) ? "ls-tag lh-search-src" : "lh-meta lh-search-src", text: hit.source });
  snippetEl(b, hit.snippet, "lh-search-snippet");
  b.onclick = () => ctx.open(hit.open);
  return b;
}

/** 画结果页。hits 为 null 表示还在读（第一次搜要先把文字读进内存） */
export function renderResults(el: HTMLElement, query: string, hits: SearchHit[] | null, ctx: ResultsCtx) {
  el.empty();
  el.toggleClass("is-fresh", ctx.fresh);
  if (!hits) {
    // 第一次搜要读文件：一句话 + 几块轻轻闪的占位格（参考 shadcn/ui Skeleton）
    const wait = el.createDiv({ cls: "lh-search-wait", attr: { "aria-busy": "true" } });
    wait.createDiv({ cls: "lh-meta", text: "正在搜索…" });
    const ghost = wait.createDiv({ cls: "lh-search-grid", attr: { "aria-hidden": "true" } });
    for (let i = 0; i < 4; i++) ghost.createDiv({ cls: "ls-skeleton lh-search-ghost", attr: { "data-slot": "skeleton" } });
    return;
  }
  if (!hits.length) {
    const box = emptyState(el, `没找到「${query.trim()}」`, { icon: "search-x", centered: true, action: { label: "清空搜索", run: () => ctx.clear() } });
    box.addClass("lh-search-empty");
    return;
  }
  const media = hits.filter((h) => h.kind === "image" || h.kind === "pdf");
  const docs = hits.filter((h) => h.kind !== "image" && h.kind !== "pdf");
  if (media.length) {
    const box = section(el, "image", "图片和 PDF", media.length);
    const grid = box.createDiv({ cls: "lh-search-grid" });
    lazyList(grid, media, (h) => cell(grid, h, ctx));
  }
  if (docs.length) {
    const box = section(el, "file-text", "笔记和文件", docs.length);
    const list = box.createDiv({ cls: "lh-search-list ls-card-soft" });
    lazyList(list, docs, (h) => row(list, h, ctx));
  }
}
