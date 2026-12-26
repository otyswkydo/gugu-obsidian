import { updateButton } from "./upgrade/ui";
import { closeOverlays, type OverlayCleanup } from "./ui/overlays";
import { openCapture } from "./modules/input";
import { tooltipScope } from "./ui/tooltip";
import { debouncer } from "./ui/debounce";
import { HomeSearch, searchIndexOf } from "./ui/homeSearch";
// 主页视图：左侧栏（各页 + 各个流程台）+ 当前页面。手机上侧栏收成顶部一排标签。
//   页和区块见 board.ts，各模块的卡片挂在区块上；流程台：src/flow/page.ts。
// 库里文件变了，只重画关心这个文件的卡片。
import { REQUEST_DIR } from "./ai/requests";
import { ItemView, Platform, WorkspaceLeaf, TAbstractFile, setIcon } from "obsidian";
import { P } from "./paths";
import type { CardContext, HomeCard } from "./cards";
import type { Store } from "./store";
import type { Page, PluginHost, Where } from "./host";
import { MODULES } from "./modules";
import { BENTO_PAGES, PAGES, PINNED_SECTIONS, layoutBoard, pageCardClass, pageLayout, shownCards } from "./board";
import { openAsk } from "./modules/ask";
import { askRounds } from "./modules/ask/listing";
import { isAskPath } from "./modules/ask/askfile";
import { demoReviewRound } from "./guide/inquiries";
import { DEMO_FLOW_NAMES } from "./guide/vault";
import { DEFAULT_DOMAINS, PREF_PATH, domainVars, parseDomains, setDomainColors } from "./domains";
import { applyCalendarStyle } from "./modules/calendar/skin";
import { renderFlowPage, renderNoFlow } from "./flow/page";
import { drawPanel } from "./ai/panel";
import { openRecord } from "./ui/recordModal";
import { mountAiStatus } from "./ai/status";
import { capRows, shownFor } from "./ui/masonry";
import { syncCardFit } from "./ui/cardFit";
import { fitFolds } from "./ui/disclosure";
import { guideKey, guideWhere, markGuideSeen, type GuidePage } from "./guide/data";
import { renderGuideBanner, mountTour } from "./guide/ui";
import { enterDemo, type DemoSession } from "./guide/session";
import { parseGlossaryTerms, type GlossTerm } from "./modules/ask/glossary";
import { logicalToday } from "./day";
import { beginSharedCalendarBatch } from "./modules/calendar/account";
import { FLOW_LAST_KEY, HomeSide } from "./viewSide";
import { renderModuleControls } from "./viewModuleControls";
import { PhoneQueueBar } from "./viewPhoneQueue";

/** 今天页第一波画的卡（首屏可见）：日期、今日状态（心情 + 习惯）、记一笔 / AI 栏、开始、导入、今天的日程、提醒、待办；
 *  其余（项目步骤、收件箱等）放到第二波空闲时画。开始、导入排在日程上面，放第二波的话没内容收起时下面整页往上跳，所以也在第一波 */
const TODAY_FIRST_WAVE = new Set([
  "date",
  "checkin",
  "routines-habits",
  "ai-bar",
  "onboarding",
  "import",
  "today-time",
  "project-steps",
  "routines-today",
  "todo",
]);

/** 按页拆成两波：今天页先画首屏可见卡，再画其余；其他页全部在第一波 */
export function splitCardWaves<T extends { id: string }>(cards: readonly T[], page: Where): { first: T[]; second: T[] } {
  if (page !== "today") return { first: [...cards], second: [] };
  const first: T[] = [];
  const second: T[] = [];
  for (const c of cards) (TODAY_FIRST_WAVE.has(c.id) ? first : second).push(c);
  return { first, second };
}

/** 路径改动会影响侧栏哪一部分：待答计数只在询问路径重算，流程列表只在整理/25 流程重算 */
export function sideChangeEffect(path: string): { asks: boolean; flows: boolean } {
  return {
    asks: path.endsWith(".md") && isAskPath(path),
    flows: path.startsWith(P.flows + "/"),
  };
}

export const VIEW_TYPE = "lifesystem-home";

/** 主页只读时的说明：标题、正文、下一步 */
const LOCK_TEXT = {
  "old-layout": ["库还没迁移", "这个库还是旧的文件夹结构（有「00 收件箱」，没有「我的」）。这一版主页只认新结构：我的 / 整理 / 系统。切到新库以前，主页不读也不写任何文件。", "新版不迁移旧库：请新建一个空白库，再用导入技能把旧资料分批导回。"],
  newer: ["等同步完成", "这个库已经在别的设备上更新到新的大版本，这台设备上的插件还是旧版。插件同步过来以前，主页不读也不写任何文件。", "同步完成后点下面重新检查；一直不好，就在电脑上打开设置里的「版本」检查更新。"],
  older: ["库需要迁移", "这个库的结构比插件旧。在电脑上迁移完以前，主页不读也不写任何文件。", "迁移说明见这一版的更新说明。迁移完点下面重新检查。"],
} as const;

export class HomeView extends ItemView {
  private slots = new Map<string, HTMLElement>();
  private badges = new Map<string, HTMLElement>();
  private actionBars = new Map<string, HTMLElement>();
  private columnOf = new Map<string, string>();
  private today = logicalToday();
  private pending = new Set<string>();
  private page: Where = "today";
  private side: HomeSide;
  private phoneQueue: PhoneQueueBar;
  private main: HTMLElement | null = null;
  private captureAction: HTMLElement | null = null;
  private searchAction: HTMLElement | null = null;
  /** 搜索我的东西（ui/homeSearch.ts）：主页上的临时状态，不是一页 */
  private search = new HomeSearch({
    app: () => this.env.app,
    main: () => this.main,
    scroller: () => (this.contentEl.hasClass("is-narrow") ? this.contentEl : this.main),
    compact: () => Platform.isPhone || this.contentEl.hasClass("is-narrow"),
    toggled: (on) => {
      this.contentEl.toggleClass("is-searching", on);
      // 原页藏着时卡片可能重画过：回来时空白放得下的折叠展开
      if (!on) window.requestAnimationFrame(() => this.fitLater.run(0));
    },
  });
  private statusOff: (() => void) | null = null;
  /** 指南（示例库）：有值就是在看示例，所有页面组件读写它的内存库，不碰真库 */
  private guide: DemoSession | null = null;
  /** 离开指南时回到哪一页 */
  private beforeGuide: Where = "today";
  private tourOff: (() => void) | null = null;
  private guideTerms: GlossTerm[] = [];

  constructor(leaf: WorkspaceLeaf, private plugin: PluginHost) {
    super(leaf);
    this.side = new HomeSide({
      app: this.app,
      contentEl: this.contentEl,
      ai: this.plugin.ai,
      search: this.search,
      state: () => ({ ...this.env, inGuide: !!this.guide, page: this.page, main: this.main, overlayEpoch: this.overlayEpoch }),
      showPage: (page) => this.showPage(page),
      openCapture: (trigger) => this.openCapture(undefined, trigger),
      leaveGuide: () => this.leaveGuide(),
    });
    this.phoneQueue = new PhoneQueueBar(this.plugin.ai, () => !!this.guide);
  }
  getViewType() {
    return VIEW_TYPE;
  }
  getDisplayText() {
    return "主页";
  }
  getIcon() {
    return "home";
  }

  private get env() {
    const g = this.guide;
    return { app: g?.app ?? this.app, plugin: g?.plugin ?? this.plugin, store: g?.store ?? this.plugin.store, flow: g?.plugin.flow ?? this.plugin.flow };
  }
  private get day() {
    return this.guide?.today ?? this.today;
  }

  private get cards(): HomeCard[] {
    return MODULES.flatMap((m) => m.cards).sort((a, b) => a.order - b.order);
  }

  private ctx(card: HomeCard): CardContext {
    return {
      app: this.env.app,
      plugin: this.env.plugin,
      store: this.env.store,
      http: this.guide?.http,
      today: this.day,
      refresh: (id) => this.schedule(id ?? card.id, 0),
      ai: (action, param) => {
        const guide = this.guide;
        const round = guide && demoReviewRound(action);
        if (!guide || !round) {
          return this.env.plugin.ai.request(action, param ?? "");
        }
        const epoch = this.overlayEpoch;
        return guide.store.update(round.path, (existing) => existing === null ? round.text : null)
          .then(() => {
            if (this.guide === guide && epoch === this.overlayEpoch) openAsk(guide.app, guide.store, round.path, () => {
              if (this.guide !== guide) return;
              this.schedule(card.id, 0);
              this.scheduleSide({ asks: true }, 800);
            });
          });
      },
      badge: (text) => {
        const b = this.badges.get(this.columnOf.get(card.id) ?? "");
        if (!b) return;
        b.setText(text);
        b.toggleClass("is-hidden", !text);
      },
      action: (icon, label, onClick) => {
        const bar = this.actionBars.get(card.id);
        if (!bar) return;
        // 同一张卡连着重画两次时（两次都先清空再画）同一个按钮不重复出现：同名的换掉
        Array.from(bar.querySelectorAll<HTMLElement>("button.lh-col-action")).find((b) => b.getAttribute("aria-label") === label)?.remove();
        const btn = bar.createEl("button", { cls: "ls-btn-icon lh-col-action", attr: { "aria-label": label } });
        setIcon(btn, icon);
        btn.onclick = () => onClick(btn);
      },
      headerSlot: (draw) => {
        const bar = this.actionBars.get(card.id);
        if (bar) draw(bar);
      },
      capture: (dest) => this.openCapture(dest),
      go: (page) => this.showPage(page),
    };
  }

  private slot(parent: HTMLElement, card: HomeCard, titled = true) {
    const box = parent.createDiv({ cls: `lh-card lh-card-${card.id}` });
    if (card.title && titled) box.createDiv({ cls: "lh-label lh-card-title", text: card.title });
    // 还没画完的卡先是一块占位（styles/base.css .ls-skeleton / motion.css .lh-card-body.is-loading），画完整块换掉
    this.slots.set(card.id, box.createDiv({ cls: "lh-card-body is-loading ls-skeleton", attr: { "aria-busy": "true", "data-slot": "skeleton" } }));
  }

  /** 换页：侧栏保持原样只更新选中态，只重画主区（卡片的状态都在文件里，重画不丢东西） */
  async showPage(page: Where) {
    if (!this.guide && page.startsWith("flow:") && page.length > 5) this.app.saveLocalStorage(FLOW_LAST_KEY, page.slice(5));
    // 搜索时点侧栏任一页（含当前页）：先退出搜索
    if (this.search.active) this.search.close();
    if (page === this.page) return;
    if (page.startsWith("guide:")) return this.enterGuide(guideWhere(page.slice(6) as GuidePage, DEMO_FLOW_NAMES[0]) as Where);
    this.page = page;
    this.contentEl.scrollTop = 0;
    if (this.main) this.main.scrollTop = 0;
    if (!this.side.isConnected || !this.main?.isConnected || this.plugin.lock) {
      await this.build();
      return;
    }
    this.syncPageClasses();
    this.updateSideActive();
    await this.buildMain();
  }

  private syncPageClasses() {
    for (const p of PAGES) this.contentEl.toggleClass(`is-${p.id}`, this.page === p.id);
    this.contentEl.toggleClass("is-flow", this.page.startsWith("flow:"));
  }

  private get flows() {
    return this.side.getFlows();
  }

  private updateSideActive() {
    this.side.updateSideActive();
  }

  private renderSide() {
    return this.side.renderSide();
  }

  /** 侧栏「记一笔」：弹出和「今天」顶上同一个输入框 */
  private openCapture(dest?: string, trigger?: HTMLElement | null) {
    const card = this.cards.find((c) => c.id === "ai-bar");
    if (!card) return;
    const ctx = { ...this.ctx(card), presetDest: dest };
    openCapture(this.app, ctx, trigger);
  }

  /** 「＋ 新流程台」：写一段话，交给 AI「新建流程台」 */
  private newFlow(trigger?: HTMLElement) {
    openRecord(this.app, {
      title: "新流程台",
      placeholder: "做什么、多久一次、常卡在哪，如：两周写一篇博客",
      ok: "交给 AI",
      draftKey: "flow:new",
      submit: (text) => this.env.plugin.ai.request("新建流程台", text),
    }, trigger);
  }

  private async renderFlow() {
    const main = this.main;
    const name = this.page.startsWith("flow:") ? this.page.slice(5) : null;
    if (!main || name === null) return;
    const env = this.env;
    const flow = this.flows.find((f) => f.name === name) ?? (await env.flow.flows()).find((f) => f.name === name);
    // 空页时 AI 刚建好第一个流程台：直接切过去
    if (!name && this.flows[0]) return void this.showPage(`flow:${this.flows[0].name}`);
    const fresh = createDiv();
    try {
      if (!name) {
        const ask = this.guide ? undefined : (await askRounds(this.app)).pending.find((r) => r.file.path.startsWith(`${P.flows}/询问/`));
        renderNoFlow(fresh, (btn) => this.newFlow(btn), ask && ((btn) => openAsk(this.app, env.store, ask.file.path, () => this.flowLater.run(0), undefined, btn)));
      }
      else if (!flow) {
        // 流程.md 还在、只是没写步骤：说清缺什么；文件不在了就是删掉或改名了
        const kept = !!this.app.vault.getFileByPath(`${P.flows}/${name}/流程.md`);
        renderNoFlow(fresh, (btn) => this.newFlow(btn), undefined, kept ? `「${name}」还没写步骤` : `「${name}」已经不在了`);
      }
      else
        await renderFlowPage(fresh, flow, {
          app: env.app,
          store: env.store,
          svc: env.flow,
          today: this.day,
          flows: this.flows,
          switchTo: (n) => void this.showPage(`flow:${n}`),
          newFlow: () => this.newFlow(),
          refresh: () => this.flowLater.run(0),
        });
    } catch (e) {
      fresh.createDiv({ cls: "lh-error", text: `⚠️ 流程台出错了：${(e as Error).message}` });
      console.error("[咕咕] 流程台", e);
    }
    if (this.main !== main || this.page !== `flow:${name}`) return;
    this.dismissOverlays("redraw");
    // 顶上的 AI 状态条、指南横幅留着，只换流程台本身
    for (const el of Array.from(main.children)) if (!el.matches(".lh-topbar, .lh-guide-banner")) el.remove();
    main.appendChild(fresh);
  }

  /** 进指南：换成一份新的内存示例库。点过的东西切回「我的库」就没了 */
  private async enterGuide(page: Where = "today") {
    if (!this.guide) this.beforeGuide = this.page;
    this.guide = enterDemo(this.app, this.plugin);
    this.page = page.startsWith("guide:") ? "today" : page;
    await this.build();
    if (this.main) this.main.scrollTop = 0;
  }

  /** 回我的库；首次预览点「开始用我的库」时记住已看过，并只显示可用页面 */
  private async leaveGuide() {
    this.dismissOverlays();
    if (markGuideSeen(this.plugin.settings)) await this.plugin.saveSettings();
    this.guide = null;
    this.page = this.beforeGuide.startsWith("guide:") ? "today" : this.beforeGuide;
    await this.build();
    this.contentEl.scrollTop = 0;
  }

  private flowLater = debouncer(() => {
    void this.side.flushFlows().then(() => this.renderFlow());
  });

  /** 领域的颜色变量：读 整理/11 画像/偏好.md，读不到用默认的领域清单 */
  private async applyDomains() {
    const text = await this.env.store.read(PREF_PATH).catch(() => null);
    const domains = parseDomains(text) ?? DEFAULT_DOMAINS;
    setDomainColors(domains);
    const vars = domainVars(domains);
    // 挂在 body 上的浮层（月视图某天、事件编辑等）也要用领域颜色（#144 R4），所以 body 上也放一份
    const body = this.contentEl.ownerDocument.body;
    applyCalendarStyle(this.contentEl.ownerDocument, this.plugin.settings.calendarStyle); // 主页拖到单独的窗口里时，那边的 body 也要有
    for (const [k, v] of Object.entries(vars)) {
      this.contentEl.style.setProperty(k, v);
      body.style.setProperty(k, v);
    }
    this.domainKeys = Object.keys(vars);
  }

  private domainKeys: string[] = [];

  private overlayEpoch = 0;

  private dismissOverlays(mode: OverlayCleanup = "all") {
    if (mode === "all") this.overlayEpoch++;
    closeOverlays(this.contentEl.ownerDocument, mode);
  }

  private async build() {
    this.dismissOverlays();
    this.renderSeq++;
    this.cancelWave2?.();
    for (const k of this.domainKeys) this.contentEl.ownerDocument.body.style.removeProperty(k);
    this.tourOff?.();
    this.tourOff = null;
    // 只读（旧布局 ADR-0002、库结构代号不一致 ADR-0006）：只显示一句话，不画任何卡片（卡片会读写文件）
    if (this.plugin.lock) {
      this.contentEl.empty();
      this.contentEl.addClass("lh-home");
      tooltipScope(this.contentEl);
      const box = this.contentEl.createDiv({ cls: "lh-old-layout" });
      const [title, body, meta] = LOCK_TEXT[this.plugin.lock];
      box.createEl("h2", { text: title });
      box.createEl("p", { text: body });
      box.createEl("p", { cls: "lh-meta", text: meta });
      const again = box.createEl("button", { cls: "ls-btn-primary", text: "重新检查" });
      this.paintUpdate = this.plugin.lock === "newer" ? (animate) => updateButton(box, this.plugin, again, animate) : null;
      this.paintUpdate?.(false);
      again.onclick = async () => {
        const plugins = (this.app as unknown as { plugins: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> } }).plugins;
        await plugins.disablePlugin(this.plugin.manifest.id);
        await plugins.enablePlugin(this.plugin.manifest.id);
      };
      this.plugin.notifyFirstScreen?.();
      return;
    }
    await this.applyDomains();
    this.dismissOverlays();
    this.contentEl.empty();
    this.contentEl.addClass("lh-home");
    tooltipScope(this.contentEl);
    this.syncPageClasses();
    // 右上角的 AI 状态（每一页都有）
    this.statusOff?.();
    // AI 状态条只在电脑上显示
    // 侧栏顶天立地：AI 状态条和指南横幅放进右边内容区的顶上，不压在侧栏上面
    const shell = this.contentEl.createDiv({ cls: "lh-shell" });
    this.side.mount(shell.createDiv({ cls: "lh-side" }));
    const root = (this.main = shell.createDiv({ cls: "lh-main" }));
    const topbar = Platform.isDesktopApp && !this.guide ? root.createDiv({ cls: "lh-topbar" }) : null;
    this.paintUpdate = topbar && ((animate) => updateButton(topbar, this.plugin, topbar.firstChild, animate));
    this.paintUpdate?.(false);
    this.phoneQueue.mount(topbar);
    if (topbar) this.statusOff = mountAiStatus(topbar, this.plugin.ai, (panel, log) => drawPanel(panel, { app: this.app } as CardContext, this.plugin.ai, log));
    if (this.guide) await this.guideHead(root);
    this.search.mount(shell, root);
    this.syncNarrow();
    if (this.page.startsWith("flow:")) {
      await this.renderSide();
      await this.buildMain();
      return;
    }
    const sidebar = this.renderSide();
    await Promise.all([sidebar, this.buildMain()]);
  }

  /** 只重建主区内容（保留侧栏、搜索框、顶部 AI 状态条和指南横幅） */
  private async buildMain() {
    const root = this.main;
    if (!root) return;
    this.dismissOverlays();
    this.renderSeq++;
    this.cancelWave2?.();
    this.tourOff?.();
    this.tourOff = null;
    this.slots.clear();
    this.badges.clear();
    this.actionBars.clear();
    this.columnOf.clear();
    this.sectionsEl = null;
    // 保留顶部 AI 状态条和指南横幅，只换当前页的主体内容
    for (const el of Array.from(root.children)) if (!el.matches(".lh-topbar, .lh-guide-banner")) el.remove();
    if (this.page.startsWith("flow:")) {
      await this.renderFlow();
      if (this.main !== root) return;
      this.plugin.notifyFirstScreen?.();
      this.guideTour(root);
      return;
    }
    const pageNow = this.page as Page;
    // 用户收起的模块不画（示例库全显示）
    const board = layoutBoard(shownCards(this.cards, this.guide ? [] : this.plugin.settings.removedModules), pageNow);
    const heroById = new Map(board.hero.map((c) => [c.id, c]));
    // 页头：今天是顶部编辑感大号日期；别的页是页名（界面规则）
    if (pageNow === "today") {
      const hero = root.createDiv({ cls: "lh-hero" });
      const dateCard = heroById.get("date");
      if (dateCard) this.slot(hero, dateCard, false);
    } else {
      const meta = PAGES.find((p) => p.id === pageNow);
      const head = root.createDiv({ cls: "lh-page-head" });
      const left = head.createDiv({ cls: "lh-page-head-text" });
      left.createDiv({ cls: "lh-page-title", text: meta?.label ?? "" });
    }

    // 卡片网格：五页走 12/6/1 列便当盒（容器查询），日历页保持全宽
    const { sections } = pageLayout(pageNow, board.columns.filter((c) => c.cards.length).map((c) => c.id));
    const isBento = BENTO_PAGES.has(pageNow);
    const wrap = root.createDiv({ cls: isBento ? `lh-sections lh-bento lh-bento-${pageNow}` : "lh-sections" });
    this.sectionsEl = wrap;
    let i = 0;
    const colEls = new Map<string, HTMLElement>();

    /** 把单个独立卡包成便当盒格子（今天页拆出来的 心情 / 记一笔 / 习惯 共用） */
    const makeTile = (id: string, card: HomeCard, opts: { label?: string; icon?: string; cls?: string }) => {
      const tile = wrap.createDiv({ cls: `lh-col lh-col-${id} is-card ${pageCardClass(id)}${opts.cls ? ` ${opts.cls}` : ""}`, attr: { "data-card": id } });
      tile.style.setProperty("--i", String(i++));
      colEls.set(id, tile);
      if (opts.label) {
        const head = tile.createDiv({ cls: "lh-col-head" });
        if (opts.icon) setIcon(head.createSpan({ cls: "lh-col-icon" }), opts.icon);
        head.createSpan({ cls: "lh-col-label", text: opts.label });
        const badge = head.createSpan({ cls: "lh-col-badge is-hidden" });
        this.badges.set(id, badge);
        this.actionBars.set(card.id, head.createSpan({ cls: "lh-col-actions" }));
      }
      const body = tile.createDiv({ cls: "lh-col-body" });
      this.columnOf.set(card.id, id);
      this.slot(body, card, false);
      return tile;
    };

    const appendCol = (id: string) => {
      const col = board.columns.find((c) => c.id === id)!;
      const bodyCls = col.body === "card" ? ` ${pageCardClass(col.id)}` : "";
      const colEl = wrap.createDiv({
        cls: `lh-col lh-col-${col.id} is-${col.body}` + (col.wide ? " is-wide" : "") + (col.hideEmpty ? " is-hide-empty" : "") + bodyCls,
        attr: { "data-card": col.id },
      });
      colEl.style.setProperty("--i", String(i++));
      colEls.set(col.id, colEl);
      if (col.body !== "bare") {
        const head = colEl.createDiv({ cls: "lh-col-head" });
        setIcon(head.createSpan({ cls: "lh-col-icon" }), col.icon);
        head.createSpan({ cls: "lh-col-label", text: col.label });
        const badge = head.createSpan({ cls: "lh-col-badge is-hidden" });
        this.badges.set(col.id, badge);
        for (const c of col.cards) this.actionBars.set(c.id, head.createSpan({ cls: "lh-col-actions" }));
      }
      const body = colEl.createDiv({ cls: "lh-col-body" });
      const titled = col.cards.length > 1;
      for (const c of col.cards) {
        this.columnOf.set(c.id, col.id);
        this.slot(body, c, titled);
      }
      if (col.empty) body.createDiv({ cls: "lh-col-empty lh-empty", text: col.empty });
    };

    if (pageNow === "today") {
      // 今天页便当盒顺序：开始 / 导入 → 心情（黑底主角）+ 桌面记一笔（跨两行）+ 习惯 → 日程 / 待办 / 提醒 → 项目 → 收件箱
      for (const id of sections) if (PINNED_SECTIONS.includes(id)) appendCol(id);
      const moodCard = heroById.get("checkin");
      if (moodCard) makeTile("checkin", moodCard, { label: "心情", icon: "smile" });
      const aiBarCard = !Platform.isPhone ? heroById.get("ai-bar") : undefined;
      if (aiBarCard) makeTile("ai-bar", aiBarCard, { label: "记一笔", icon: "pencil-line" });
      const habitsCard = heroById.get("routines-habits");
      if (habitsCard) makeTile("routines-habits", habitsCard, { label: "习惯", icon: "repeat" });
      for (const id of sections) if (!PINNED_SECTIONS.includes(id)) appendCol(id);
    } else {
      for (const id of sections) appendCol(id);
    }

    if (!this.guide) {
      renderModuleControls(root, pageNow, sections, (id) => {
        const el = colEls.get(id);
        return !el || (el.isConnected && !el.hasClass("is-col-empty") && getComputedStyle(el).display !== "none");
      }, { plugin: this.plugin, slots: this.slots, onSaved: () => void this.buildMain() });
    }
    await this.renderCards();
    if (this.main !== root) return;
    this.guideTour(root);
  }

  /** 指南的顶部横幅：示例说明、术语、设置说明、回到我的库 */
  private async guideHead(root: HTMLElement) {
    // 术语表是系统文件，只读真库里的那一份
    const md = await this.plugin.store.read(`${P.system}/GLOSSARY.md`).catch(() => null);
    this.guideTerms = parseGlossaryTerms(md ?? "");
    renderGuideBanner(root, this.guideCtx());
  }

  private guideCtx() {
    return { terms: this.guideTerms, first: !this.plugin.settings.guideSeen, exit: () => void this.leaveGuide() };
  }

  /** 右下角的分步引导：高亮真实页面上的卡片 */
  private guideTour(root: HTMLElement) {
    if (!this.guide) return;
    this.tourOff = mountTour(this.contentEl, root, { page: guideKey(this.page), state: "month" }, this.guideCtx());
  }

  /** 上一次量到的宽度（ResizeObserver 回调里量，那时排版是新的）；换页重画时直接用，不在画到一半时强制排版 */
  private width = -1;

  /** 同步窄屏类与右上「记一笔」铅笔：手机或窄屏（iPad 分屏）显示右上铅笔，宽屏用侧栏按钮，不同时出现两个 */
  private syncNarrow() {
    const narrow = (this.width >= 0 ? this.width : this.contentEl.clientWidth) < 700;
    this.contentEl.toggleClass("is-narrow", narrow);
    this.captureAction?.toggleClass("lh-action-hidden", !!this.plugin.lock || (!Platform.isPhone && !narrow));
    this.searchAction?.toggleClass("lh-action-hidden", !!this.plugin.lock || (!Platform.isPhone && !narrow));
    this.side.syncNarrow(narrow);
  }

  async onOpen() {
    // 手机或窄屏（iPad 分屏）：铅笔「记一笔」放进 Obsidian 右上胶囊；宽屏隐藏，改用侧栏主按钮
    this.captureAction = this.addAction("pencil-line", "记一笔", () => this.openCapture(undefined, this.captureAction));
    this.searchAction = this.addAction("search", "搜索", () => this.search.toggle());
    // 第一次 build() 前先量一次宽度存进 this.width，避免 build 改完 DOM 后 syncNarrow 强制同步排版
    const initialWidth = this.contentEl.clientWidth;
    if (initialWidth > 0) this.width = initialWidth;
    // 第一次打开也直接进自己的库；示例库从侧栏底部的「指南」或开始弹窗第 0 步进（ADR-0007）
    this.page = "today";
    await this.build();
    let reviewAiSig = "";
    const currentReviewAiSig = () => {
      const jobs = this.plugin.ai.queue?.jobs ?? [];
      const rel = jobs
        .filter((j) => j.action === "每周回顾" || j.action === "季度回顾" || j.action === "自检")
        .map((j) => `${j.id}:${j.action}:${j.status}`)
        .join("|");
      return `${rel}#${this.plugin.ai.health?.kind ?? ""}`;
    };
    reviewAiSig = currentReviewAiSig();
    this.register(this.plugin.ai.on(() => {
      this.phoneQueue.showPhoneRequests(500); // 跑完一件，提示里的件数跟着变
      const next = currentReviewAiSig();
      if (next !== reviewAiSig) {
        reviewAiSig = next;
        if (!this.guide && this.page === "review") this.schedule("report-entry", 100);
      }
    }));
    this.syncNarrow();
    let lastWidth = this.width;
    const ro = new ResizeObserver(([entry]) => {
      // borderBoxSize 含 padding（.lh-home 水平 border 为 0），与原先 clientWidth < 700 阈值一致，且不强制排版
      const w = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
      if (w <= 0 || w === lastWidth) return;
      lastWidth = w;
      this.width = w;
      this.syncNarrow();
      this.fitLater.run(150);
    });
    ro.observe(this.contentEl);
    this.register(() => ro.disconnect());

    // 文件事件和搜索索引更新合在一组监听里
    const index = () => searchIndexOf(this.app);
    const onVaultMutate = (f: TAbstractFile) => {
      index().touch(f.path);
      if (!this.guide) this.search.refresh();
      void this.changed(f.path);
    };
    this.registerEvent(this.app.vault.on("create", onVaultMutate));
    this.registerEvent(this.app.vault.on("modify", onVaultMutate));
    this.registerEvent(this.app.vault.on("delete", (f) => {
      index().remove(f.path);
      if (!this.guide) this.search.refresh();
      this.side.scheduleTrash();
      void this.changed(f.path);
    }));
    this.registerEvent(this.app.vault.on("rename", (f, old) => {
      index().rename(old, f.path);
      if (!this.guide) this.search.refresh();
      void this.changed(f.path);
      void this.changed(old);
    }));
    // 属性解析完再看一遍：流程台、愿景这些卡按 metadataCache 读属性，modify 时可能还是旧的（没人关心的改动在 changed 里直接返回）
    this.registerEvent(this.app.metadataCache.on("changed", (f) => void this.changed(f.path)));
    // 换日（凌晨 4 点）后整页重画
    this.registerInterval(window.setInterval(() => {
      if (!this.guide && logicalToday() !== this.today) {
        this.today = logicalToday();
        void this.renderAll();
      }
    }, 60_000));
  }

  private scheduleSide(effect: { asks?: boolean; flows?: boolean }, delay = 800) {
    this.side.scheduleSide(effect, delay);
  }

  refreshPending() {
    if (!this.guide) this.scheduleSide({ asks: true }, 0);
  }

  private async changed(path: string) {
    // 文件有变动先失效当前渲染批次的读取复用，确保后续 isOwnWrite 与重画拿到最新内容
    this.plugin.store.invalidateReadBatch?.(path);
    if (this.guide) return; // 示例库不看真库的改动
    if (path.startsWith(`${REQUEST_DIR}/`) && path.endsWith(".md")) this.phoneQueue.showPhoneRequests(1500);
    if (path === PREF_PATH) void this.applyDomains();
    const effect = sideChangeEffect(path);
    const inFlow = this.page.startsWith("flow:") && path.endsWith(".md");
    const hit = this.cards.filter((c) => c.watches?.(path, this.ctx(c)));
    if (!effect.asks && !effect.flows && !inFlow && !hit.length) return;
    // 同一事件最多检测一次自写
    if (await this.plugin.store.isOwnWrite(path)) return;
    if (inFlow) {
      if (effect.flows) this.side.markFlowsDirty();
      if (effect.asks) this.scheduleSide({ asks: true }, 800);
      this.flowLater.run(500);
    } else if (effect.asks || effect.flows) {
      this.scheduleSide(effect, 800);
    }
    for (const c of hit) this.schedule(c.id, 500);
  }

  /** 合并短时间内的多次改动（iCloud 同步常常一次来好几个文件） */
  private someLater = debouncer(() => {
    const ids = [...this.pending];
    this.pending.clear();
    void this.renderSome(ids);
  });
  private schedule(id: string, delay: number) {
    this.pending.add(id);
    this.someLater.run(delay);
  }

  private async renderSome(ids: string[]) {
    this.dismissOverlays("redraw");
    for (const c of this.cards) if (ids.includes(c.id)) await this.renderCard(c);
  }

  /** 卡片画完、那一栏变宽变窄后：空白放得下的折叠直接展开（ui/disclosure.ts fitFolds） */
  private sectionsEl: HTMLElement | null = null;
  private fitLater = debouncer(() => this.sectionsEl?.isConnected && fitFolds(this.sectionsEl, !this.contentEl.hasClass("is-narrow")));

  /** 右上角「有更新」：换页、重画卡片都不重建顶栏，查到新版、更新、回退后靠它跟着变 */
  private paintUpdate: ((animate: boolean) => void) | null = null;

  async renderAll() {
    this.dismissOverlays("redraw");
    applyCalendarStyle(this.contentEl.ownerDocument, this.plugin.settings.calendarStyle);
    this.paintUpdate?.(true);
    if (this.page.startsWith("flow:")) return this.flowLater.run(0);
    void this.renderSide();
    await this.renderCards();
  }

  private renderSeq = 0;
  private cancelWave2: (() => void) | null = null;

  /** 等主线程空闲再画第二波（无 requestIdleCallback 时退回 setTimeout）；被换页或关闭打断时返回 false */
  private waitIdle(): Promise<boolean> {
    this.cancelWave2?.();
    return new Promise<boolean>((resolve) => {
      const w = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        this.cancelWave2 = null;
        resolve(ok);
      };
      if (w.requestIdleCallback) {
        const id = w.requestIdleCallback(() => finish(true), { timeout: 150 });
        this.cancelWave2 = () => {
          w.cancelIdleCallback?.(id);
          finish(false);
        };
      } else {
        const id = window.setTimeout(() => finish(true), 0);
        this.cancelWave2 = () => {
          window.clearTimeout(id);
          finish(false);
        };
      }
    });
  }

  /** 各卡同时画：今天页分两波（首屏可见卡先画，画完空闲时再画其余），同一轮内共用文件与日历快照读取批次 */
  private async renderCards() {
    this.cancelWave2?.();
    const seq = ++this.renderSeq;
    const endReadBatch = (this.env.store as Store).beginReadBatch?.();
    const endCalBatch = beginSharedCalendarBatch(this.env.app);
    try {
      performance.mark("ls:cards-start");
      const active = this.cards.filter((c) => this.slots.has(c.id));
      const { first, second } = splitCardWaves(active, this.page);
      // build() 和 renderAll() 入口已经 dismissOverlays()，首屏/整页批量不再逐卡清理浮层
      await Promise.all(first.map((c) => this.renderCard(c, false, false)));
      if (seq !== this.renderSeq) return;
      if (second.length) {
        if (!(await this.waitIdle()) || seq !== this.renderSeq) return;
        await Promise.all(second.map((c) => this.renderCard(c, false, false)));
        if (seq !== this.renderSeq) return;
      }
      performance.mark("ls:cards-done");
      this.plugin.notifyFirstScreen?.();
      this.fitLater.run(150);
      const wrap = this.sectionsEl;
      if (wrap?.hasClass("lh-bento")) window.requestAnimationFrame(() => { if (wrap.isConnected) wrap.addClass("is-fit-ready"); });
    } finally {
      endReadBatch?.();
      endCalBatch();
    }
  }

  private async renderCard(card: HomeCard, fit = true, dismiss = true) {
    const el = this.slots.get(card.id);
    if (!el) return;
    try {
      // 先画在新容器里（画完才换上去，不闪），再把整个容器换上去：
      // 卡片挂在容器上的事件和 class 都跟着留在页面上
      const fresh = createDiv();
      this.actionBars.get(card.id)?.empty();
      const t0 = performance.now();
      await card.render(fresh, this.ctx(card));
      // 每张卡画了多久（性能排查：performance.getEntriesByType("measure") 里看 ls:card:<id>）
      performance.measure(`ls:card:${card.id}`, { start: t0 });
      fresh.className = ("lh-card-body " + fresh.className).trim();
      if (this.slots.get(card.id) !== el) return;
      capRows(fresh, card.id, shownFor(card.id)); // 在离屏容器上先做完列表折叠（3 行；收件箱 6 行），再挂入页面
      if (dismiss) this.dismissOverlays("replaceAnchor");
      el.replaceWith(fresh);
      this.slots.set(card.id, fresh);
      fresh.parentElement?.toggleClass("is-empty", !fresh.hasChildNodes());
      const col = fresh.closest<HTMLElement>(".lh-col");
      if (col) {
        col.toggleClass("is-col-empty", !col.querySelector(".lh-card:not(.is-empty)"));
        syncCardFit(col);
      }
      if (fit) this.fitLater.run(150);
    } catch (e) {
      if (this.slots.get(card.id) !== el) return;
      if (dismiss) this.dismissOverlays("replaceAnchor");
      el.empty();
      el.createDiv({ cls: "lh-error", text: `⚠️ 这张卡片出错了：${(e as Error).message}` });
      console.error("[咕咕]", card.id, e);
    }
  }

  async onClose() {
    this.dismissOverlays();
    this.renderSeq++;
    this.cancelWave2?.();
    for (const k of this.domainKeys) this.contentEl.ownerDocument.body.style.removeProperty(k);
    this.tourOff?.();
    this.statusOff?.();
    this.someLater.cancel();
    this.flowLater.cancel();
    this.side.destroy();
    this.phoneQueue.destroy();
    this.fitLater.cancel();
    this.search.destroy();
    // 手机内存紧：主页关了就把读进内存的文字放掉，下次搜再读
    if (Platform.isMobile) searchIndexOf(this.app).clear();
  }

  /** 命令「搜索我的东西」 */
  focusSearch() {
    if (!this.plugin.lock) this.search.focus();
  }
}
