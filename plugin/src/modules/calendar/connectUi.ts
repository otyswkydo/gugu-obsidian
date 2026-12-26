// 连接苹果日历的表单：开始弹窗「同步日历」、日历页「连接苹果日历」、记一笔「加到日历」共用。
//   「粘贴连接码」（别的设备连过）或 Apple ID + App 专用密码，下面一个勾选「把时间块写进苹果日历」；连通了才存账号（换账号时旧连接留着）。
import { Notice, Platform } from "obsidian";
import { infoTip } from "../../ui/info";
import type { CardContext } from "../../cards";
import { TransientModal } from "../../ui/modal";
import { copyText, pasteText } from "../../ui/ownerWindow";
import { APPLE_PASSWORD_URL, connectAppleCalendar, receiveCalendarPair, sendCalendarPair } from "./account";
import { looksLikePairCode } from "./pair";

export interface ConnectOpts {
  /** 连上之后（账号已存、勾选已存） */
  onConnected(names: string[]): void;
  /** 有就画「取消」 */
  onCancel?: () => void;
  /** 独立弹窗标题已经写明「连接苹果日历」时不再在正文重复一遍，说明改放标题旁 ⓘ */
  hideLead?: boolean;
}

const CONNECT_INFO = "账号只存在这台设备。连好后用连接码连其他设备";

/** 连上之后把连接码复制好（只在电脑上：手机、iPad 到连接处点「粘贴连接码」就连上）；没复制成也不影响已连上 */
export async function copyPairCode(app: CardContext["app"], near: HTMLElement) {
  if (!Platform.isDesktopApp) return;
  try {
    await copyText(near, await sendCalendarPair(app));
    new Notice("已复制连接码，10 分钟内有效", 8000);
  } catch {
    new Notice("连接码没复制上，再点一次「复制连接码」");
  }
}

let fieldSeq = 0;

/** 在 el 里画表单，按钮放进 btns。和开始弹窗同一个骨架：主句一行，解释收进 ⓘ，出错一行警示 + ⓘ「详情」。
 *  电脑上 Apple ID 表单 +「连接」主按钮在前，分隔线后放连接码；手机、iPad 上「粘贴连接码」主按钮在前，分隔线后放 Apple ID 表单（次按钮） */
export function calendarForm(el: HTMLElement, btns: HTMLElement, ctx: Pick<CardContext, "app" | "plugin">, o: ConnectOpts) {
  const desktop = Platform.isDesktopApp;
  const inFooter = btns.hasClass("modal-button-container");

  if (!o.hideLead) {
    const lead = el.createDiv({ cls: "lh-wizard-line" });
    lead.createSpan({ text: "连接苹果日历" });
    infoTip(lead, CONNECT_INFO, "说明");
  }

  const status = el.createDiv({ cls: "lh-wizard-status", attr: { role: "status" } });
  const fail = (msg: string) => {
    status.empty();
    const line = status.createDiv({ cls: "lh-wizard-line lh-wizard-lead lh-wizard-warn" });
    line.createSpan({ text: "连接失败" });
    infoTip(line, msg, "详情");
  };

  let redeeming = false;
  const buildPair = (parent: HTMLElement) => {
    const pairRow = parent.createDiv({ cls: "lh-wizard-pair-row" });
    const pasteBtn = pairRow.createEl("button", { cls: desktop ? "ls-btn" : "ls-btn-primary", text: "粘贴连接码", attr: { type: "button" } });
    const pairInput = pairRow.createEl("input", { cls: "lh-wizard-pair-input", attr: { type: "text", placeholder: "在此手动粘贴", "aria-label": "连接码", autocomplete: "off", autocapitalize: "off", spellcheck: "false" } });
    const redeem = async (code: string) => {
      if (redeeming || !code.trim()) return;
      if (!looksLikePairCode(code)) return fail("这不是连接码，请在已连上的设备上复制（开始弹窗「同步日历」那一步、设置 → 日历都有「复制连接码」）");
      redeeming = true;
      pasteBtn.disabled = true;
      status.empty();
      status.createDiv({ cls: "lh-wizard-line lh-meta", text: "正在连接…" });
      try {
        const names = await receiveCalendarPair(ctx.app, code, () => {
          status.empty();
          status.createDiv({ cls: "lh-wizard-line lh-meta", text: "等连接码从 iCloud 同步过来…" });
        });
        status.empty();
        o.onConnected(names);
      } catch (e) {
        fail((e as Error).message);
      } finally {
        redeeming = false;
        pasteBtn.disabled = false;
      }
    };
    pasteBtn.onclick = async () => {
      let text = "";
      try { text = await pasteText(pasteBtn); } catch { /* 不让读剪贴板：用旁边的框手动粘贴 */ }
      if (!text.trim()) { pairInput.focus(); return fail("读不到剪贴板，请在输入框里手动粘贴"); }
      pairInput.value = text.trim();
      await redeem(text);
    };
    pairInput.addEventListener("input", () => void redeem(pairInput.value));
    pairInput.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) void redeem(pairInput.value); });
    return pasteBtn;
  };

  const buildForm = (parent: HTMLElement) => {
    const form = parent.createDiv({ cls: "lh-wizard-form" });
    const id = ++fieldSeq;
    const userField = form.createDiv({ cls: "lh-wizard-field" });
    userField.createEl("label", { text: "Apple ID", attr: { for: `lh-cal-user-${id}` } });
    const user = userField.createEl("input", { attr: { id: `lh-cal-user-${id}`, type: "email", placeholder: "name@icloud.com", autocomplete: "username" } });

    const passField = form.createDiv({ cls: "lh-wizard-field" });
    const passHead = passField.createDiv({ cls: "lh-wizard-field-head" });
    passHead.createEl("label", { text: "App 专用密码", attr: { for: `lh-cal-pass-${id}` } });
    const passExtra = passHead.createSpan({ cls: "lh-wizard-field-extra" });
    passExtra.createEl("a", { cls: "lh-wizard-link", text: "去生成", href: APPLE_PASSWORD_URL });
    infoTip(passExtra, "不是登录密码，在 Apple 账户「登录与安全」里生成", "怎么生成");
    const pass = passField.createEl("input", { attr: { id: `lh-cal-pass-${id}`, type: "password", placeholder: "xxxx-xxxx-xxxx-xxxx", autocomplete: "off" } });

    const checkRow = form.createDiv({ cls: "lh-wizard-check-row" });
    const writeRow = checkRow.createEl("label", { cls: "lh-wizard-check" });
    const write = writeRow.createEl("input", { attr: { type: "checkbox" } });
    write.checked = !!ctx.plugin.settings.writeAppleCal;
    writeRow.createSpan({ text: "把时间块写进苹果日历" });
    infoTip(checkRow, "只写进插件自己的一个日历（没有就新建「咕咕」），不改动你的其他日历", "说明");

    const connect = btns.createEl("button", { cls: desktop ? "ls-btn-primary" : "ls-btn", text: "连接", attr: { type: "button" } });
    if (o.onCancel) {
      const cancel = btns.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } });
      cancel.onclick = () => o.onCancel?.();
      // 弹窗底栏里「取消」在左、「连接」在右；正文里的按钮排主按钮在前
      if (inFooter) btns.appendChild(connect);
    }
    if (!inFooter) parent.appendChild(btns);

    connect.onclick = async () => {
      connect.disabled = true;
      connect.setText("连接中…");
      status.empty();
      try {
        const names = await connectAppleCalendar(ctx.app, user.value.trim(), pass.value.trim());
        if (ctx.plugin.settings.writeAppleCal !== write.checked) {
          ctx.plugin.settings.writeAppleCal = write.checked;
          await ctx.plugin.saveSettings();
        }
        await copyPairCode(ctx.app, connect);
        o.onConnected(names);
      } catch (e) {
        fail((e as Error).message);
      } finally {
        connect.disabled = false;
        connect.setText("连接");
      }
    };
    pass.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) connect.click(); });
    return user;
  };

  if (desktop) {
    const user = buildForm(el);
    const alt = el.createDiv({ cls: "lh-wizard-alt" });
    alt.createDiv({ cls: "lh-wizard-label", text: "用连接码连接" });
    buildPair(alt);
    return user;
  }

  const pairBox = el.createDiv({ cls: "lh-wizard-pair" });
  const pasteBtn = buildPair(pairBox);
  const alt = el.createDiv({ cls: "lh-wizard-alt" });
  alt.createDiv({ cls: "lh-wizard-label", text: "用 Apple ID 连接" });
  buildForm(alt);
  return pasteBtn;
}

class ConnectModal extends TransientModal {
  constructor(private ctx: CardContext, private done?: () => void) {
    super(ctx.app, "keepOnRedraw");
  }
  onOpen() {
    // 和开始弹窗「同步日历」同一套表单样式
    this.modalEl.addClass("lh-start-wizard");
    this.setTitle("连接苹果日历");
    infoTip(this.titleEl, CONNECT_INFO, "说明");
    const body = this.contentEl.createDiv();
    const btns = this.contentEl.createDiv({ cls: "modal-button-container" });
    const first = calendarForm(body, btns, this.ctx, {
      hideLead: true,
      onConnected: (names) => {
        new Notice(`已连接：${names.join("、")}`);
        this.close();
        this.done?.();
      },
      onCancel: () => this.close(),
    });
    this.focusContent(first);
  }
}

/** 日历页、记一笔里「连接苹果日历」：小弹窗，连上了刷新日历 */
export function openConnectCalendar(ctx: CardContext, trigger?: HTMLElement | null, done?: () => void) {
  new ConnectModal(ctx, done).open(trigger);
}
