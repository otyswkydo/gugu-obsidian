// 主页左侧栏（桌面）与顶部标签条（手机 / 窄屏）：各页切换、流程台入口、待答计数、图标栏收起与切换动画。
import { Platform, setIcon, type App } from "obsidian";
import { trashSize } from "./attachment/trash";
import { onTrashEmptied, openTrash } from "./attachment/trashUi";
import { PAGES } from "./board";
import type { Flow } from "./flow/flowfile";
import { DEMO_FLOW_NAMES } from "./guide/vault";
import type { PluginHost, Where } from "./host";
import { askCounts, openPending } from "./modules/ask";
import type { Store } from "./store";
import { debouncer } from "./ui/debounce";
import type { HomeSearch } from "./ui/homeSearch";
import { enter, leave } from "./ui/leave";
import { springPill, type PillSpot } from "./ui/springPill";

export const FLOW_LAST_KEY = "lifesystem-flow-last";
/** 侧栏收成图标栏（每台设备各记各的） */
const SIDE_RAIL_KEY = "lifesystem-side-rail";

export class HomeSide {
  private side: HTMLElement | null = null;
  /** 侧栏收成图标栏 */
  private rail: boolean;
  /** 上一次的当前页：换页时白底从这一项滑到新的一项 */
  private hlWhere: string | null = null;
  /** 手机标签条选中胶囊上一次停在哪（侧栏换页整个重画，新胶囊从这里弹过去） */
  private pillAt: PillSpot | null = null;
  private flows: Flow[] = [];
  private askCount = { pending: 0, answered: 0 };
  /** 废纸篓里的件数 */
  private trashCount = 0;
  private trashOff: (() => void) | null = null;
  private trashLater = debouncer(() => void this.countTrash());
  private sideDirtyAsks = false;
  private sideDirtyFlows = false;
  private sideLater = debouncer(() => {
    const asks = this.sideDirtyAsks;
    const flows = this.sideDirtyFlows;
    this.sideDirtyAsks = false;
    this.sideDirtyFlows = false;
    void this.refreshSide({ asks, flows });
  });

  constructor(private host: {
    app: App;
    contentEl: HTMLElement;
    ai: PluginHost["ai"];
    search: HomeSearch;
    state: () => {
      app: App;
      store: Store;
      flow: PluginHost["flow"];
      inGuide: boolean;
      page: Where;
      main: HTMLElement | null;
      overlayEpoch: number;
    };
    showPage: (page: Where) => Promise<void>;
    openCapture: (trigger?: HTMLElement | null) => void;
    leaveGuide: () => Promise<void>;
  }) {
    this.rail = host.app.loadLocalStorage(SIDE_RAIL_KEY) === "1";
  }

  private get overlayEpoch() {
    return this.host.state().overlayEpoch;
  }

  get isConnected(): boolean {
    return !!this.side?.isConnected;
  }

  getFlows(): Flow[] {
    return this.flows;
  }

  mount(el: HTMLElement) {
    this.side = el;
    this.trashOff ??= onTrashEmptied(() => this.scheduleTrash(0));
  }

  markFlowsDirty() {
    this.sideDirtyFlows = true;
  }

  flushFlows(): Promise<void> {
    const refreshFlows = this.sideDirtyFlows;
    this.sideDirtyFlows = false;
    return refreshFlows ? this.refreshSide({ flows: true }) : Promise.resolve();
  }

  destroy() {
    this.sideLater.cancel();
    this.trashLater.cancel();
    this.trashOff?.();
    this.trashOff = null;
  }

  /** 稍后重数废纸篓（库里删了文件、清空过、侧栏重画后） */
  scheduleTrash(delay = 1500) {
    if (!Platform.isMobile) this.trashLater.run(delay);
  }

  private async countTrash() {
    const size = await trashSize(this.host.app.vault.adapter).catch(() => null);
    if (!size) return;
    this.trashCount = size.files;
    const btn = this.side?.querySelector<HTMLElement>(".lh-side-trash");
    if (btn) this.syncTrashCount(btn, true);
  }

  /** 「废纸篓」行尾的灰色件数：空的时候不显示 */
  private syncTrashCount(btn: HTMLElement, animate = false) {
    const old = btn.querySelector<HTMLElement>(".lh-side-num:not(.is-leaving)");
    if (this.trashCount) {
      if (old) return old.setText(String(this.trashCount));
      const num = btn.createSpan({ cls: "lh-side-num", text: String(this.trashCount) });
      if (animate) enter(num);
    } else if (old) {
      old.addClass("is-leaving");
      void leave(old).then(() => old.remove());
    }
  }

  private flowTarget(): Where {
    const last = this.host.state().inGuide ? null : (this.host.app.loadLocalStorage(FLOW_LAST_KEY) as string | null);
    const target = this.flows.find((f) => f.name === last) ?? this.flows[0];
    return `flow:${target?.name ?? ""}`;
  }

  /** 只更新侧栏当前页高亮和滚动位置，不重建侧栏 DOM、不重算待答或流程列表 */
  updateSideActive() {
    const side = this.side;
    if (!side) return;
    const page = this.host.state().page;
    for (const b of Array.from(side.querySelectorAll<HTMLElement>(".lh-side-item[data-where]"))) {
      const w = b.dataset.where;
      b.toggleClass("is-active", w === "flow" ? page.startsWith("flow:") : w === page);
    }
    this.slideHighlight(side);
    this.scrollActiveTab(side);
  }

  private scrollActiveTab(side: HTMLElement) {
    // 手机标签条：当前页自动滚进可见区（只改标签条自己的横向位置，不带动整页竖向滚动）；放到 rAF 避免画完侧栏立刻强制排版
    if (!this.host.contentEl.hasClass("is-narrow")) return;
    const on = side.querySelector<HTMLElement>(".lh-side-item.is-active");
    if (!on) return;
    window.requestAnimationFrame(() => {
      if (this.side !== side || !side.isConnected || !this.host.contentEl.hasClass("is-narrow")) return;
      if (side.scrollWidth > side.clientWidth) {
        side.scrollLeft += on.getBoundingClientRect().left - side.getBoundingClientRect().left - (side.clientWidth - on.offsetWidth) / 2;
      }
    });
  }

  /** 原地更新侧栏「待答」按钮和数字，避免重建整条侧栏 */
  private syncSidePending(side: HTMLElement) {
    const { pending, answered: waitingAi } = this.askCount;
    const show = pending > 0 || waitingAi > 0;
    const existing = side.querySelector<HTMLElement>(".lh-side-pending");
    if (!show) {
      if (!existing) return;
      existing.remove();
      this.slideHighlight(side);
      return;
    }
    if (existing) {
      const count = existing.querySelector<HTMLElement>(".lh-side-count");
      if (pending > 0) {
        if (count) count.setText(String(pending));
        else existing.createSpan({ cls: "ls-tag ls-tag-solid ls-tag-count lh-side-count", text: String(pending) });
      } else count?.remove();
      return;
    }
    const btn = this.createPendingButton(side);
    const firstPage = side.querySelector<HTMLElement>('.lh-side-item[data-where="today"]');
    if (firstPage) side.insertBefore(btn, firstPage);
    this.paintRail(side);
    this.slideHighlight(side);
  }

  private createPendingButton(side: HTMLElement): HTMLButtonElement {
    const { app, store, inGuide } = this.host.state();
    const b = side.createEl("button", { cls: "lh-side-item lh-side-pending" });
    b.dataset.label = "待答";
    setIcon(b.createSpan({ cls: "lh-side-icon" }), "inbox");
    b.createSpan({ cls: "lh-side-label", text: "待答" });
    if (this.askCount.pending > 0) b.createSpan({ cls: "ls-tag ls-tag-solid ls-tag-count lh-side-count", text: String(this.askCount.pending) });
    b.onclick = () => {
      // 关掉弹窗后页面和滚动位置原样回来（弹窗期间卡片可能被重画）
      const main = this.host.state().main;
      const top = main?.scrollTop ?? 0;
      const epoch = this.overlayEpoch;
      const hub = inGuide ? undefined : this.host.ai;
      void openPending(app, store, hub && ((a, p) => hub.request(a, p)), hub, () => {
        if (this.host.state().store === store) void this.refreshSide({ asks: true });
        window.requestAnimationFrame(() => { if (main) main.scrollTop = top; });
      }, () => epoch === this.overlayEpoch, b);
    };
    return b;
  }

  /** 按需局部刷新侧栏数据：待答计数和流程列表各自独立重算，不碰其余 DOM */
  private async refreshSide(opts: { asks?: boolean; flows?: boolean }) {
    const side = this.side;
    if (!side || (!opts.asks && !opts.flows)) return;
    const { app, flow, inGuide } = this.host.state();
    const [nextFlows, nextAsks] = await Promise.all([
      opts.flows ? flow.flows().catch(() => []) : Promise.resolve(null),
      opts.asks ? askCounts(app).catch(() => ({ pending: 0, answered: 0 })) : Promise.resolve(null),
    ]);
    if (this.side !== side) return;
    if (nextFlows) {
      if (inGuide) nextFlows.sort((a, b) => DEMO_FLOW_NAMES.indexOf(a.name) - DEMO_FLOW_NAMES.indexOf(b.name));
      this.flows = nextFlows;
    }
    if (nextAsks) {
      this.askCount = nextAsks;
      this.syncSidePending(side);
    }
  }

  /** 左侧栏：首页、工作台 / 流程台（有步骤的流程一个一行，最后「＋ 新流程台」） */
  async renderSide() {
    const side = this.side;
    if (!side) return;
    // 先把要等的都拿到，再一口气画（同时调了两次也不会画出两份）
    const { app, flow, inGuide } = this.host.state();
    const [flows, asks] = await Promise.all([
      flow.flows().catch(() => []),
      askCounts(app).catch(() => ({ pending: 0, answered: 0 })),
    ]);
    if (inGuide) flows.sort((a, b) => DEMO_FLOW_NAMES.indexOf(a.name) - DEMO_FLOW_NAMES.indexOf(b.name));
    if (this.side !== side) return;
    this.flows = flows;
    this.askCount = asks;
    // 搜索框留在原地不动（挪走会丢焦点、打断输入法），其余清掉重画
    const keep = this.host.search.keepIn(side);
    for (const c of Array.from(side.children)) if (c !== keep) c.remove();
    // 顶上一行：名字 + 收起/展开按钮（收起后只剩按钮）
    const title = side.createDiv({ cls: "lh-side-head" });
    title.createSpan({ cls: "lh-side-title", text: "咕咕" });
    const fold = title.createEl("button", { cls: "lh-side-fold clickable-icon" });
    setIcon(fold, "panel-left");
    fold.onclick = () => this.toggleRail();
    // 每项一个线条图标 + 名字；收成图标栏时名字淡出，悬停看名字
    const item = (where: Where | null, label: string, icon: string, onClick?: () => void) => {
      const b = side.createEl("button", { cls: "lh-side-item" + (where === this.host.state().page ? " is-active" : "") });
      b.dataset.label = label;
      if (where) b.dataset.where = where;
      setIcon(b.createSpan({ cls: "lh-side-icon" }), icon);
      b.createSpan({ cls: "lh-side-label", text: label });
      b.onclick = onClick ?? (() => void this.host.showPage(where!));
      return b;
    };
    // 记一笔（电脑：侧栏主按钮；手机：在 Obsidian 右上胶囊里，见 onOpen）
    const capture = Platform.isPhone ? null : item(null, "记一笔", "pencil-line", () => this.host.openCapture(capture));
    capture?.addClass("lh-side-capture");
    if (keep) side.insertBefore(title, keep);
    if (keep && capture) side.insertBefore(capture, keep);
    this.host.search.place(side, capture ?? title);
    // 收成图标栏时搜索框藏起来，换成放大镜：点了展开侧栏、聚焦搜索框
    if (!Platform.isPhone) item(null, "搜索", "search", () => { if (this.rail) this.toggleRail(); this.host.search.focus(); }).addClass("lh-side-find");
    // 待答 N：为 0 时隐藏；手机固定在最左
    if (asks.pending > 0 || asks.answered > 0) this.createPendingButton(side);
    // 今天 · 工作台 · 日历 · 方向 · 想法 · 复盘 · 流程台：7 页常驻（ADR-0007），空页上有开始的按钮
    for (const p of PAGES) item(p.id, p.label, p.icon);
    // 流程台只有一个入口：页内下拉换流程台、新建（新建 = 弹框写一句，交给 AI「新建流程台」照 project 技能 references/流程台.md 起草 流程.md）；
    // 还没有流程台时进空页（flow: 后面没有名字）
    const fb = item(null, "流程台", "workflow", () => void this.host.showPage(this.flowTarget()));
    fb.dataset.where = "flow";
    fb.toggleClass("is-active", this.host.state().page.startsWith("flow:"));
    // 底部上面一项：废纸篓（示例库里没有，免得动到真库的；手机、平板清空不了，也没有）
    if (!inGuide && !Platform.isMobile) {
      const trash = item(null, "废纸篓", "trash-2", () => { openTrash(app, this.host.ai, trash); this.scheduleTrash(0); });
      trash.addClass("lh-side-foot", "lh-side-trash");
      trash.setAttr("aria-haspopup", "dialog");
      this.syncTrashCount(trash);
      this.scheduleTrash();
    }
    // 底部：指南 / 我的库（ADR-0007：示例库从这里和开始弹窗第 0 步进）
    if (inGuide) item(null, "我的库", "house", () => void this.host.leaveGuide()).addClass("lh-side-foot");
    else item(`guide:today`, "指南", "book-open").addClass("lh-side-foot");
    this.paintRail(side);
    this.slideHighlight(side);
    this.scrollActiveTab(side);
  }

  /** 侧栏收起/展开：只换样式，不重画（宽度有过渡） */
  private toggleRail() {
    this.rail = !this.rail;
    this.host.app.saveLocalStorage(SIDE_RAIL_KEY, this.rail ? "1" : null);
    if (this.side) this.paintRail(this.side);
  }

  /** 收成图标栏（窄屏标签条不收）：图标按钮靠 aria-label 出悬停提示，展开时名字看得见就不给 */
  private paintRail(side: HTMLElement) {
    const rail = this.rail && !this.host.contentEl.hasClass("is-narrow");
    side.toggleClass("is-rail", rail);
    const fold = side.querySelector<HTMLElement>(".lh-side-fold");
    fold?.setAttr("aria-label", rail ? "展开侧栏" : "收起侧栏");
    fold?.setAttr("aria-expanded", String(!rail));
    for (const b of Array.from(side.querySelectorAll<HTMLElement>(".lh-side-item"))) {
      if (rail) b.setAttr("aria-label", b.dataset.label ?? "");
      else b.removeAttribute("aria-label");
    }
  }

  /** 当前页的白底：平时由选中项自己画（shell.css），换页时才有单独一块从上一页滑过来，到位就拿掉。
   *  不留着：它的位置是量出来的，量完以后上面的东西变高变矮（刚加载时样式晚到、待答出现），就会停在别的项上 */
  private slideHighlight(side: HTMLElement) {
    if (this.host.contentEl.hasClass("is-narrow")) return this.slidePill(side);
    window.requestAnimationFrame(() => {
      const old = side.querySelector<HTMLElement>(".lh-side-hl");
      const on = side.querySelector<HTMLElement>(".lh-side-item.is-active");
      const where = on?.dataset.where ?? null;
      const last = this.hlWhere;
      this.hlWhere = where;
      if (where === last && old) return; // 正往这一项滑，不打断
      const from = Array.from(side.querySelectorAll<HTMLElement>(".lh-side-item[data-where]")).find((b) => b.dataset.where === last);
      if (!on || !from || from === on || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return old?.remove();
      // 先量位置再插节点：挂进 DOM 后再读 offsetTop 会触发一次布局计算，把新建的 hl 定格在 translateY(0) 从顶部飞下来
      const fromTop = from.offsetTop;
      const toTop = on.offsetTop;
      const hl = old ?? side.createDiv({ cls: "lh-side-hl", attr: { "aria-hidden": "true" } });
      if (!old) {
        hl.style.transition = "none";
        hl.style.transform = `translateY(${fromTop}px)`;
        void hl.offsetTop;
        hl.style.transition = "";
        hl.addEventListener("transitionend", () => hl.remove());
      }
      hl.style.transform = `translateY(${toTop}px)`;
      window.setTimeout(() => { if (this.hlWhere === where) hl.remove(); }, 400); // 没播成动画也要拿掉
    });
  }

  /** 手机标签条：换页时一块胶囊弹簧滑过来（ui/springPill.ts），到位就拿掉，换成选中项自己的底色。
   *  不能一直留着：iPhone 的 WebKit 会把它叠到字上面，选中项变成一块纯白 */
  private slidePill(side: HTMLElement) {
    side.querySelector(".lh-tab-pill")?.remove();
    const pill = side.createDiv({ cls: "lh-tab-pill", attr: { "aria-hidden": "true" } });
    side.prepend(pill);
    window.requestAnimationFrame(() => {
      const on = side.querySelector<HTMLElement>(".lh-side-item.is-active");
      if (!pill.isConnected || !on) return pill.remove();
      on.scrollIntoView?.({ block: "nearest", inline: "center" });
      pill.style.top = `${on.offsetTop}px`;
      pill.style.height = `${on.offsetHeight}px`;
      springPill(pill, this.pillAt, { x: on.offsetLeft, w: on.offsetWidth }, (at) => (this.pillAt = at), () => pill.remove());
    });
  }

  syncNarrow(narrow: boolean) {
    // 宽窄切换时搜索框换位置（电脑在侧栏，窄屏在标签条下）
    if (this.side?.isConnected) {
      this.host.search.place(this.side, this.side.querySelector(".lh-side-capture") ?? this.side.querySelector(".lh-side-head"));
      this.paintRail(this.side);
      // 电脑和手机各有一块滑动的底：换了版式，另一种正滑着的去掉
      this.side.querySelector(narrow ? ".lh-side-hl" : ".lh-tab-pill")?.remove();
    }
  }

  scheduleSide(effect: { asks?: boolean; flows?: boolean }, delay = 800) {
    if (effect.asks) this.sideDirtyAsks = true;
    if (effect.flows) this.sideDirtyFlows = true;
    if (this.sideDirtyAsks || this.sideDirtyFlows) this.sideLater.run(delay);
  }
}
