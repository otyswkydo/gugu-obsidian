// 主页搜索的状态和流程：搜索是主页上的临时状态，不是一页（侧栏仍是 7 页，ADR-0007）。
// 有字时原页藏起来（不重画、不丢滚动位置），结果在旁边一块画；清空、Esc、点侧栏任一页就回原页。
// 电脑：搜索框在侧栏「记一笔」下面常驻；手机和窄屏：右上放大镜点开，标签条下面展开一行搜索框
import type { App } from "obsidian";
import type { SearchHit } from "../search/core";
import { SearchIndex } from "../search/index";
import { debouncer } from "./debounce";
import { openPath } from "./open";
import { renderResults, searchBar, type SearchBar } from "./search";

/** 一个库一份索引（真库、示例库各一份）；第一次搜才读文件 */
const indexes = new WeakMap<App, SearchIndex>();
export function searchIndexOf(app: App): SearchIndex {
  let index = indexes.get(app);
  if (!index) {
    index = new SearchIndex({
      files: () => app.vault.getFiles().map((f) => ({ path: f.path, mtime: f.stat.mtime, size: f.stat.size })),
      read: async (path) => {
        const f = app.vault.getFileByPath(path);
        if (!f) throw new Error(`找不到 ${path}`);
        return app.vault.cachedRead(f);
      },
    });
    indexes.set(app, index);
  }
  return index;
}

export interface SearchHost {
  app(): App;
  /** 原页（搜索时藏起来） */
  main(): HTMLElement | null;
  /** 现在谁在竖向滚动：电脑是右边内容区，窄屏是整个主页 */
  scroller(): HTMLElement | null;
  /** 手机或窄屏：搜索框在标签条下，靠放大镜展开 */
  compact(): boolean;
  /** 进出搜索：主页据此改侧栏选中态 */
  toggled(on: boolean): void;
}

export class HomeSearch {
  private q = "";
  private shown = "";
  private open = false;
  private seq = 0;
  private savedTop = 0;
  private bar: SearchBar | null = null;
  private slot: HTMLElement | null = null;
  private results: HTMLElement | null = null;
  private later = debouncer(() => void this.run());

  constructor(private host: SearchHost) {}

  get active() {
    return !!this.q.trim();
  }

  /** 主页重画外壳时调：窄屏的搜索行放在标签条和原页之间，结果块放在原页后面。重画外壳就是换页或进出指南，搜索跟着结束 */
  mount(shell: HTMLElement, main: HTMLElement) {
    this.q = this.shown = "";
    this.open = false;
    this.seq++;
    this.later.cancel();
    this.slot = createDiv({ cls: "lh-search-slot" });
    shell.insertBefore(this.slot, main);
    this.results = shell.createDiv({ cls: "lh-main lh-search-main", attr: { "aria-live": "polite" } });
    this.results.hidden = true;
    this.bar = searchBar(createDiv(), { query: (q) => this.input(q), close: () => this.close() });
    this.host.toggled(false);
  }

  /** 搜索框放哪：电脑放进侧栏 anchor（「记一笔」）后面，窄屏放进搜索行。已经在对的地方就不动（挪动会丢焦点、打断输入法） */
  place(side: HTMLElement | null, anchor: Element | null) {
    const bar = this.bar, slot = this.slot;
    if (!bar || !slot) return;
    if (this.host.compact() || !side) {
      if (bar.el.parentElement !== slot) slot.appendChild(bar.el);
    } else if (bar.el.parentElement !== side) {
      if (anchor?.parentElement === side) anchor.after(bar.el);
      else side.prepend(bar.el);
    }
    slot.hidden = !(this.host.compact() && (this.open || this.active));
  }

  /** 侧栏重画时要留下的元素（搜索框），其余清掉 */
  keepIn(side: HTMLElement): HTMLElement | null {
    return this.bar?.el.parentElement === side ? this.bar.el : null;
  }

  /** 放大镜：展开并聚焦；已展开就收起 */
  toggle() {
    if (this.open || this.active) return this.close();
    this.open = true;
    if (this.slot) this.slot.hidden = false;
    this.bar?.focus();
  }

  /** 命令「搜索我的东西」：窄屏先展开，再聚焦 */
  focus() {
    if (this.host.compact()) {
      this.open = true;
      if (this.slot) this.slot.hidden = false;
    }
    this.bar?.focus();
  }

  close() {
    const was = this.active;
    this.open = false;
    this.bar?.set("");
    this.bar?.input.blur();
    this.input("");
    if (this.slot) this.slot.hidden = true;
    if (!was) this.host.toggled(false);
  }

  /** 库里文件变了：结果正开着就按同一个词再搜一次 */
  refresh() {
    if (this.active) this.later.run(800);
  }

  destroy() {
    this.seq++;
    this.later.cancel();
  }

  private input(q: string) {
    const was = this.active;
    this.q = q;
    const on = this.active;
    const main = this.host.main(), results = this.results;
    if (!main || !results) return;
    if (on && !was) {
      this.savedTop = this.host.scroller()?.scrollTop ?? 0;
      main.hidden = true;
      results.hidden = false;
      this.host.toggled(true);
    }
    if (on) return this.later.run(150);
    this.later.cancel();
    this.seq++;
    if (!was) return;
    results.hidden = true;
    results.empty();
    this.shown = "";
    main.hidden = false;
    this.host.toggled(false);
    const top = this.savedTop;
    window.requestAnimationFrame(() => {
      const s = this.host.scroller();
      if (s) s.scrollTop = top;
    });
  }

  private async run() {
    const q = this.q, el = this.results, seq = ++this.seq;
    if (!el || !q.trim()) return;
    const app = this.host.app();
    const fresh = q !== this.shown;
    const ctx = { app, open: (path: string) => openPath(app, path, true), clear: () => this.close(), fresh };
    // 第一次搜要先把文字读进内存：超过 300ms 才显示「正在搜索…」
    const wait = window.setTimeout(() => seq === this.seq && renderResults(el, q, null, ctx), 300);
    let hits: SearchHit[];
    try {
      hits = await searchIndexOf(app).query(q);
    } catch (e) {
      console.error("[咕咕] 搜索", e);
      hits = [];
    } finally {
      window.clearTimeout(wait);
    }
    if (seq !== this.seq || this.results !== el) return;
    renderResults(el, q, hits, ctx);
    this.shown = q;
    if (fresh) {
      const s = this.host.scroller();
      if (s) s.scrollTop = 0;
    }
  }
}
