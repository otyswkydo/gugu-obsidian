import { Modal, setIcon, type App } from "obsidian";
import { focusFirst, rememberTrigger, setupOverlayFocus } from "./focus";
import { trackOverlay } from "./overlays";
import { useWindowOf } from "./ownerWindow";
import { closeNestedPopup } from "./popup";

export class TransientModal extends Modal {
  /** 有用户操作的弹窗在主页重画时保留；子类可重读展示数据。 */
  constructor(app: App, private redraw?: "keepOnRedraw") {
    super(app);
    const ctor = this.scope?.constructor as unknown;
    if (typeof ctor === "function" && ctor !== Object && typeof this.scope?.register === "function") {
      const ScopeCtor = ctor as new (parent?: unknown) => Modal["scope"];
      this.scope = new ScopeCtor((app as App & { scope?: unknown })?.scope);
      this.scope.register([], "Escape", () => {
        if (closeNestedPopup(this.modalEl?.parentElement ?? null)) return false;
        this.close();
        return false;
      });
    }
  }
  protected onHomeRedraw(): void | Promise<void> {}

  private untrack?: () => void;
  private cleanupTrap?: (restore?: boolean) => void;
  private opener: (() => HTMLElement | null) | null = null;
  /** 打开时的焦点：Obsidian 关弹窗时会把焦点还给它，它不一定是触发按钮 */
  private prevFocus: Element | null = null;

  /** trigger：触发按钮。点击时焦点不一定落在按钮上，能拿到按钮的入口应当显式传入，不传才退回 activeElement（AUD-58） */
  open(trigger?: HTMLElement | null) {
    // 开在触发按钮所在的窗口（设置默认是独立窗口）；先把弹窗挪进那个窗口，下面的焦点锁定、Esc、重画跟踪才挂得对
    useWindowOf(trigger);
    const doc = trigger?.isConnected ? trigger.ownerDocument : typeof activeDocument === "undefined" ? null : activeDocument;
    if (doc && this.containerEl && this.containerEl.ownerDocument !== doc) doc.adoptNode(this.containerEl);
    this.prevFocus = this.modalEl.ownerDocument.activeElement;
    this.opener = rememberTrigger(trigger ?? (this.modalEl.ownerDocument.activeElement as HTMLElement | null) ?? null);
    this.modalEl.addClass("ls-surface");
    this.ownCloseButton();
    this.untrack ??= trackOverlay(this.modalEl.ownerDocument, () => this.dismiss(), this.redraw ? () => this.onHomeRedraw() : undefined);
    // 弹窗焦点锁定（参考 Radix Dialog FocusScope）：Tab / Shift+Tab 留在弹窗内；焦点归还仍由下面的重画重试接管
    this.cleanupTrap?.(false);
    this.cleanupTrap = setupOverlayFocus(this.modalEl, { trap: true, skipInitialFocus: true });
    super.open();
    // Obsidian 打开后会把焦点给第一个按钮；标题、说明旁的 ⓘ 排在最前时就落在它上面：下一拍挪到内容里
    setTimeout(() => {
      const active = this.modalEl.ownerDocument.activeElement;
      if (active?.closest?.(".lh-info") && this.modalEl.contains(active)) this.focusContent();
    }, 0);
  }

  /** 右上角的 x 用我们自己的图标按钮，换掉 Obsidian 的（手机上那个是灰底圆钮；1.16 起类名是 modal-header-button，更早是 modal-close-button）。
   *  走同一个 close()，没保存的提醒、关闭动画照旧。放在最后，Tab 先到内容 */
  private ownCloseButton() {
    const own = ":scope > .ls-modal-close";
    this.modalEl.querySelectorAll(":scope > :is(.modal-close-button, .modal-header-button)").forEach((b) => b.remove());
    if (this.modalEl.querySelector(own)) return;
    const btn = this.modalEl.createEl("button", { cls: "ls-btn-icon ls-modal-close", attr: { type: "button", "aria-label": "关闭" } });
    setIcon(btn, "x");
    btn.onclick = () => this.close();
  }

  /** 把焦点移进弹窗内容区的第一个可操作元素（或指定元素） */
  protected focusContent(preferred?: HTMLElement | null) {
    focusFirst(this.contentEl, preferred);
  }

  /** 页面切换或卸载时的强制关闭入口（子类如 RoutineEditor 可跳过未保存确认） */
  protected dismiss() {
    this.close();
  }

  onClose() {
    this.contentEl.empty();
  }

  close() {
    const opener = this.opener;
    const prevFocus = this.prevFocus;
    this.opener = null;
    this.prevFocus = null;
    this.cleanupTrap?.(false);
    this.cleanupTrap = undefined;
    this.untrack?.();
    this.untrack = undefined;
    super.close();
    // 触发按钮可能随关闭后的刷新被重画（刷新可能晚于关闭好几帧）：一秒内焦点掉到 body 就找回来聚焦（AUD-58）
    if (!opener) return;
    const doc = this.modalEl.ownerDocument;
    const tryFocus = (left: number) => {
      const active = doc.activeElement;
      const target = opener();
      const closing = !!active && this.modalEl.contains?.(active); // 手机上关闭有动画，焦点还在没撤掉的弹窗里：等它撤掉
      if (!closing && active && active !== doc.body && active !== target && active !== prevFocus) return; // 用户已经点到别处，不抢
      if (!closing && target && active !== target) target.focus?.({ preventScroll: true });
      if (left > 0) window.setTimeout(() => tryFocus(left - 1), 100);
    };
    window.setTimeout(() => tryFocus(10), 0);
  }
}

/** 一块要调整的设置（调整领域、作品类型）放进居中弹窗（手机底部弹层），同待答、编辑待办：
 *  标题、内容（build 自己重画）、底栏一个「完成」。改动怎么存由调用方定（随改随存，或 onClose 里一起存） */
class PanelModal extends TransientModal {
  constructor(app: App, private title: string, private cls: string, private build: (body: HTMLElement) => void, private done?: () => void) {
    super(app, "keepOnRedraw");
  }
  onOpen() {
    this.modalEl.addClass("lh-panel-modal", ...this.cls.split(" ").filter(Boolean));
    this.setTitle(this.title);
    const body = this.contentEl.createDiv({ cls: "lh-panel-body" });
    this.build(body);
    const foot = this.contentEl.createDiv({ cls: "modal-button-container" });
    foot.createEl("button", { cls: "ls-btn-primary", text: "完成", attr: { type: "button" } }).onclick = () => this.close();
    // Obsidian 打开弹窗后自己会把焦点放到第一个按钮上：等它放完再挪到要先填的那一格
    const first = body.querySelector<HTMLElement>("[data-autofocus]");
    this.focusContent(first);
    if (first) window.requestAnimationFrame(() => this.focusContent(first));
  }
  onClose() {
    super.onClose();
    this.done?.();
  }
}

export function openPanel(app: App, title: string, cls: string, build: (body: HTMLElement) => void, opts: { trigger?: HTMLElement | null; onClose?: () => void } = {}) {
  new PanelModal(app, title, cls, build, opts.onClose).open(opts.trigger);
}
