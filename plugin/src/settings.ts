import { copyText } from "./ui/ownerWindow";
import { tooltipScope } from "./ui/tooltip";
import { PHONE_QUEUE_NOTE } from "./ai/requests";
import { Notice, Platform, PluginSettingTab, SettingGroup, type App, type Setting } from "obsidian";
import type { PluginHost, Settings } from "./host";
import { versionSettings } from "./upgrade/ui";
import { calendarOf, resetCalendar } from "./modules/calendar";
import { CALENDAR_STYLES, calendarStyle } from "./modules/calendar/skin";
import { calendarForm, copyPairCode } from "./modules/calendar/connectUi";
import { hasCreds, keychain, maskLink, readCreds, readSubs, writeSubs, type SubLinks } from "./credentials";
import { CalDav, isOwnCalendar, OWN_CALENDAR, pickOwn, webcalToHttps } from "./modules/calendar/caldav";
import { requestUrl } from "obsidian";
import { tidyAttachments } from "./attachment/service";
import { trashPanel } from "./attachment/trashUi";
import { HABITS, setOcrProp } from "./attachment/habits";
import { drawAiPicker } from "./modules/onboarding/aiPicker";
import { wrapUpNote } from "./ai/wrapUpNote";
import { resubmitAnswered } from "./modules/ask";

export class HomeSettings extends PluginSettingTab {
  /** 每次重画加一；AI 一组的异步检查画回来前看一眼还是不是这一次 */
  private gen = 0;
  /** 重画、关掉设置页时要停的（等登录的轮询） */
  private stops: (() => void)[] = [];
  /** 正在换日历账号（表单里点了「取消」回到已连接） */
  private changingAccount = false;

  constructor(app: App, private plugin: PluginHost) {
    super(app, plugin);
  }

  private group(title: string) {
    return new SettingGroup(this.containerEl).setHeading(title);
  }

  /** 和开始弹窗同一个骨架的一块（stepParts），只给要分几步填的：选 AI、连日历 */
  private stepBox(g: SettingGroup) {
    return g.listEl.createDiv({ cls: "lh-start-wizard ls-surface lh-set-step" });
  }

  hide() {
    this.gen++;
    for (const f of this.stops.splice(0)) f();
  }

  /** 哪些日历允许插件编辑：每个日历一个开关，默认关。插件自己的日历总能改，不列（写不写它由上面的开关定） */
  private editableSettings(creds: { user: string; pass: string; base?: string }, own: (name: string) => void) {
    const st = this.plugin.settings;
    const gen = this.gen;
    const g = this.group("能在主页改的日历");
    let status!: Setting;
    g.addSetting((s) => { status = s.setName("正在读取…"); });
    new CalDav(async (r) => {
      const res = await requestUrl({ url: r.url, method: r.method, headers: r.headers, body: r.body, throw: false });
      return { status: res.status, text: res.text };
    }, creds.user, creds.pass, creds.base || undefined)
      .calendars()
      .then((cals) => {
        if (gen !== this.gen) return;
        own(pickOwn(cals)?.name ?? OWN_CALENDAR);
        const names = [...new Set(cals.map((c) => c.name))].filter((n) => !isOwnCalendar(n));
        if (!names.length) return void status.setName("还没有别的日历");
        status.settingEl.remove();
        for (const name of names)
          g.addSetting((s) =>
            s.setName(name).addToggle((t) => {
              t.setValue(st.editableCals.includes(name));
              t.toggleEl.setAttr("aria-label", `能在主页改「${name}」`);
              t.onChange(async (v) => {
                st.editableCals = v ? [...new Set([...st.editableCals, name])] : st.editableCals.filter((x) => x !== name);
                await this.plugin.saveSettings();
                resetCalendar(this.app);
              });
            }),
          );
      })
      .catch((e) => {
        if (gen !== this.gen) return;
        status.setName("读不到日历").setDesc((e as Error).message).addButton((b) => b.setButtonText("重试").onClick(() => this.display()));
      });
  }

  /** 日历：连接和开始弹窗第 3 步同一份（connectUi.ts）；连上后才有写入时间块、能改哪些日历；最后一组是订阅日历 */
  private calendarSettings() {
    const box = keychain(this.app.secretStorage);
    const saved = readCreds(box);
    const g = this.group("日历");
    const ctx = { app: this.app, plugin: this.plugin };
    if (saved && !this.changingAccount) {
      g.addSetting((s) => {
        s.setName(saved.user).setDesc("已连接");
        if (Platform.isDesktopApp) s.addButton((b) => b.setButtonText("复制连接码").onClick(() => void copyPairCode(this.app, b.buttonEl)));
        s.addButton((b) => b.setButtonText("更换账号").onClick(() => { this.changingAccount = true; this.display(); }));
      });
    } else {
      const el = this.stepBox(g);
      const btns = el.createDiv({ cls: "lh-wizard-buttons" });
      calendarForm(el, btns, ctx, {
        onConnected: () => { this.changingAccount = false; this.display(); },
        onCancel: saved ? () => { this.changingAccount = false; this.display(); } : undefined,
      });
    }
    const st = this.plugin.settings;
    g.addSetting((s) =>
      s.setName("日历样式").addDropdown((d) => {
        for (const name of CALENDAR_STYLES) d.addOption(name, name);
        d.setValue(calendarStyle(st.calendarStyle)).onChange(async (v) => {
          st.calendarStyle = calendarStyle(v);
          this.plugin.refreshHomes();
          await this.plugin.saveSettings();
        });
      }),
    );
    if (saved && hasCreds(box)) {
      const ownDesc = (name: string) => `只写进「${name}」日历，别的不动。`;
      let write!: Setting;
      g.addSetting((s) =>
        write = s.setName("把时间块写进苹果日历").setDesc(ownDesc(calendarOf({ app: this.app, store: this.plugin.store, plugin: this.plugin }).ownName)).addToggle((t) =>
          t.setValue(st.writeAppleCal).onChange(async (v) => {
            st.writeAppleCal = v;
            await this.plugin.saveSettings();
          }),
        ),
      );
      this.editableSettings(saved, (name) => write.setDesc(ownDesc(name)));
    }
    this.subscriptionSettings(box);
  }

  /** 订阅日历：自动发现的（连上苹果日历后自动出现）和手填的 .ics 链接，各一个「显示」开关；链接存钥匙串，这里只显示开头一段 */
  private subscriptionSettings(box: ReturnType<typeof keychain>) {
    const g = this.group("订阅日历（只读）");
    const save = (f: (cur: SubLinks) => SubLinks) => {
      writeSubs(box, f(readSubs(box)));
      resetCalendar(this.app);
    };
    const row = (name: string, url: string, manual: boolean) =>
      g.addSetting((s) => {
        s.setName(name).setDesc(maskLink(url));
        if (manual)
          s.addExtraButton((b) => {
            b.extraSettingsEl.setAttr("aria-label", "移除");
            b.setIcon("trash-2").onClick(() => {
              save((cur) => ({ ...cur, manual: cur.manual.filter((x) => x !== url), off: cur.off?.filter((x) => x !== url) }));
              this.display();
            });
          });
        s.addToggle((t) => {
          t.setValue(!readSubs(box).off?.includes(url));
          t.toggleEl.setAttr("aria-label", `在主页显示「${name}」`);
          t.onChange((v) => save((cur) => ({ ...cur, off: [...(cur.off ?? []).filter((x) => x !== url), ...(v ? [] : [url])] })));
        });
      });
    const subs = readSubs(box);
    for (const f of subs.found) row(f.name, f.url, false);
    for (const m of subs.manual) row("手填链接", m, true);
    let link = "";
    let msg: HTMLElement;
    g.addSetting((s) => {
      s.setName("添加").setDesc("苹果日历里订阅过的会自动出现。");
      msg = s.descEl.createDiv({ cls: "lh-set-status" });
      s.addText((t) => t.setPlaceholder("贴 .ics 链接").onChange((v) => (link = v.trim())));
      s.addButton((b) =>
        b.setButtonText("添加").onClick(() => {
          const u = webcalToHttps(link);
          if (!u) return msg.setText("只接受 https 或 webcal 链接。");
          save((cur) => (cur.manual.includes(u) ? cur : { ...cur, manual: [...cur.manual, u] }));
          this.display();
        }),
      );
    });
  }

  /** AI：和开始弹窗第 2 步同一份（aiPicker.ts），下面是「自动」小节 */
  private aiSettings() {
    const g = this.group("AI");
    const gen = this.gen;
    drawAiPicker(this.stepBox(g), { app: this.app, plugin: this.plugin }, { live: () => gen === this.gen, onStop: (f) => this.stops.push(f) });
    this.autoAiSettings(g, true);
  }

  /** AI 下的「自动」小节：仅电脑端触发、会花 AI 额度的自动开关 */
  private autoAiSettings(g: SettingGroup, desktop: boolean) {
    const st = this.plugin.settings;
    g.addSetting((s) => s.setName("自动").setDesc("只在电脑上运行，会花 AI 额度。").setHeading()); // 小标题：这一行没有开关
    g.addSetting((s) =>
      s
        .setName("到点自动做回顾")
        .setDesc("每周一、每季第一天让 AI 出题放进待答。")
        .addToggle((t) =>
          t.setValue(st.autoReview).onChange(async (v) => {
            st.autoReview = v;
            await this.plugin.saveSettings();
            this.plugin.refreshHomes();
            if (v) this.plugin.checkAutoReview?.();
          }),
        ),
    );
    g.addSetting((s) =>
      s
        .setName("收件箱自动交给 AI 整理")
        .setDesc("收件箱满 5 篇时每天自动整理一次。")
        .addToggle((t) =>
          t.setValue(st.autoOrganize).onChange(async (v) => {
            st.autoOrganize = v;
            await this.plugin.saveSettings();
            if (v) this.plugin.checkAutoOrganize?.();
          }),
        ),
    );
    if (desktop) {
      g.addSetting((s) =>
        s
          .setName("答完没交出去的自动交给 AI")
          .setDesc("打开电脑主页时，接着批改上次没交出去的。")
          .addToggle((t) =>
            t.setValue(st.resubmitAnswered).onChange(async (v) => {
              st.resubmitAnswered = v;
              await this.plugin.saveSettings();
              if (v) void resubmitAnswered(this.app, this.plugin.store);
            }),
          ),
      );
    }
  }

  display() {
    const { containerEl } = this;
    this.hide();
    tooltipScope(containerEl);
    containerEl.empty();
    containerEl.addClass("lh-settings");
    // 顺序同开始弹窗：AI、日历，再是笔记附件、通用；习惯和提醒在今天页用卡片右上的铅笔改
    if (Platform.isDesktopApp) this.aiSettings();
    else {
      const g = this.group("AI");
      g.addSetting((s) => s.setName("手机上点 AI 按钮会排到电脑").setDesc(`${PHONE_QUEUE_NOTE}。`));
      this.autoAiSettings(g, false);
    }
    this.calendarSettings();
    this.notesSettings();
    const general = this.group("通用");
    general.addSetting((s) =>
      s.setName("打开库时显示主页").addToggle((t) =>
        t.setValue(this.plugin.settings.openOnStartup).onChange(async (v) => {
          this.plugin.settings.openOnStartup = v;
          await this.plugin.saveSettings();
        }),
      ),
    );
    general.addSetting((s) => s.setName("收工说明").setDesc("贴给库外的 AI，干完活能带回来。").addButton((b) =>
      b.setButtonText("复制").onClick(() => {
        // then 里不能返回 b：Obsidian 组件自带 then()，Promise 会当成 thenable 无限展开，整个界面卡死
        void copyText(b.buttonEl, wrapUpNote()).then(() => { b.setButtonText("已复制"); }, (e) => new Notice("复制失败：" + (e as Error).message));
      })));
    if (Platform.isDesktopApp) this.trashSettings(general);
    this.versionGroup();
  }

  /** 版本：查完只重画这一组（它排在最后，删掉重加就在原位）。整页重画会跳回上面，看不到查到的结果 */
  private versionGroup(old?: HTMLElement | null) {
    old?.remove();
    const g = this.group("版本");
    versionSettings(g, this.plugin, () => this.versionGroup(g.listEl.parentElement));
  }

  /** 库废纸篓：和侧栏「废纸篓」同一套（attachment/trashUi.ts），这里画成一行 */
  private trashSettings(g: SettingGroup) {
    g.addSetting((s) => {
      s.setName("废纸篓").setDesc("正在读取…");
      this.stops.push(trashPanel(this.app, this.plugin.ai, (text, buttons) => {
        s.clear();
        s.setDesc(text);
        for (const { label, kind, run } of buttons) s.addButton((b) => {
          b.setButtonText(label).onClick(run);
          if (kind === "danger") b.setWarning();
        });
      }));
    });
  }

  private notesSettings() {
    const st = this.plugin.settings;
    const g = this.group("附件");
    const save = () => void this.plugin.saveSettings();
    const ocrNote = { 关: "把图里的字存成同名 .txt。", 本机: "用 macOS 自带识别，不花 AI 额度。", AI: "准一些，花 AI 额度。" };
    g.addSetting((s) =>
      s
        .setName("图片文字识别")
        .setDesc(ocrNote[st.ocr])
        .addDropdown((d) =>
          d.addOption("关", "关闭").addOption("本机", "本机识别").addOption("AI", "AI 识别").setValue(st.ocr).onChange((v) => {
            st.ocr = v as Settings["ocr"];
            save();
            void this.plugin.store.update(HABITS, (t) => (t === null ? null : setOcrProp(t, st.ocr)));
            this.display();
          }),
        ),
    );
    g.addSetting((s) =>
      s
        .setName("附件自动命名")
        .setDesc("新附件放进 我的/附件，跟着笔记改名。")
        .addToggle((t) =>
          t.setValue(st.attachManage).onChange((v) => {
            st.attachManage = v;
            save();
            this.display();
          }),
        ),
    );
    g.addSetting((s) =>
      s
        .setName("整理已有附件")
        .setDesc("先列出要改名的，确认了再改。")
        .addButton((b) => b.setButtonText("预览").setDisabled(!st.attachManage).onClick(() => tidyAttachments(this.app, st, b.buttonEl))),
    );
  }
}
