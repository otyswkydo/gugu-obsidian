// 「开始」分步弹窗：1 看示例库 → 2 检查 AI 登录 → 3 同步日历 → 4 导入旧材料 → 5 第一个项目 → 6 价值观问卷 → 7 愿景 → 8 例行（步骤和 id、全部文字在 copy.ts）。
// 每一步做没做完都从实际状态读（看过示例、登录状态、日历账号、导入批次、愿景询问、现状.md「## 开始」清单）。
// 跳过：后五步写进清单那一行 [-]（AI 技能和季度回顾也读它），没有清单的库和前三步存进跨设备状态；停在哪一步也存跨设备状态。
// 每一步同一个骨架（ui/stepParts.ts）：主句一行（做完前面一个勾）→ 最多一行小灰字（只放状态）→ 选项/列表区（同一种行）
// → 一排按钮（最多一个主按钮 + 一个次按钮；「复制 AI 指令」是那个次按钮）。底栏只有一个按钮：没做完「跳过」，做完「下一步」（最后一步「完成」）。
import { Notice, Platform, setIcon, type App } from "obsidian";
import type { CardContext } from "../../cards";
import { hasCreds, keychain, readCreds } from "../../credentials";
import { calendarForm, copyPairCode } from "../calendar/connectUi";
import { drawImportPanel, hasImported } from "../../import/importUi";
import { F, P } from "../../paths";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { TransientModal } from "../../ui/modal";
import { snapList } from "../../ui/snapWindow";
import { slideIn } from "../../ui/slide";
import { tooltip } from "../../ui/tooltip";
import { stepActions, stepButton, stepLead, stepMeta, stepRow, stepRows } from "../../ui/stepParts";
import { quickPrompt } from "../../ai/chatPrompt";
import { chatPromptButton } from "../../ui/chatPromptButton";
import { openAsk } from "../ask";
import { hasValueScores } from "../direction/portraitScales";
import { openPortraitScale } from "../direction/portraitUi";
import { openDomains, visionState } from "../direction";
import { ensureVisionAsk } from "../direction/visionAsk";
import { isVisionFile, visionStarted } from "../direction/vision";
import { RoutineEditor } from "../routines/editor";
import { routineService } from "../routines/service";
import { parseTable } from "../routines/engine";
import { isProjectFile } from "../projects/projfile";
import { startButton } from "../projects/planUi";
import { FIRST_PROJECT, LEGACY_FIRST, fixedQuestionCount, projectStarted } from "../projects/planAsk";
import { cachedDeviceState, readDeviceState, updateDeviceState } from "../../deviceState";
import { DEEPEN, ROUTINES_DEEPEN, VISION_DEEPEN, listMarks, markStartItem, nextOpen, parseStart, skipStartItem, type Passed, type Progress } from "./progress";
import { STEPS, WIZARD, stepIndex, type StepId } from "./copy";
import { drawAiPicker, loginRemembered, readLoginOk } from "./aiPicker";

/** 读开始进度要用到的（今天页卡片、自动弹出导入都能给） */
type StartCtx = Pick<CardContext, "app" | "plugin" | "store">;

/** 同步读最近一次缓存的跨设备进度 + 本机 AI 登录态（供开始卡文案等同步处使用；先调 nextStep / readDeviceState 会刷新缓存） */
export const loadProgress = (app: App): Progress => {
  const onb = cachedDeviceState(app).onboarding;
  return { v: 2, step: onb?.step, skipped: onb?.skipped ?? [], loginOk: readLoginOk(app) };
};
const saveOnboarding = (app: App, fn: (cur: { step?: StepId; skipped?: StepId[] }) => { step?: StepId; skipped?: StepId[] }, readOnly?: boolean) =>
  updateDeviceState(app, (st) => { st.onboarding = fn(st.onboarding ?? {}); }, { readOnly });

type Done = Record<StepId, boolean>;
/** 开始弹窗各步的状态：done 做完（不算跳过）；skipped 跳过的；hasList 现状.md 有「## 开始」一节（后五步跳过写在那里）；
 *  retired 没有清单、但已经有项目的老库（开始卡不出现）；at 弹窗上次停在哪一步 */
type StartState = { done: Done; skipped: Set<StepId>; hasList: boolean; retired: boolean; at?: StepId; marks: Passed };

const VISION_ASKS = `${P.vision}/询问/`;
/** 答完了第一轮固定题的领域：愿景询问（关于链到这个领域）已答、已结论或已归档；当场跳完的一轮会被删掉，不算 */
function visionAnswered(app: App): Set<string> {
  const out = new Set<string>();
  for (const f of app.vault.getMarkdownFiles()) {
    if (!f.path.startsWith(VISION_ASKS)) continue;
    const fm = app.metadataCache.getFileCache(f)?.frontmatter;
    const about = /^\[\[(.+)\]\]$/u.exec(String(fm?.["关于"] ?? ""))?.[1];
    if (!about?.startsWith(`${P.vision}/`)) continue;
    const archived = f.path.slice(VISION_ASKS.length).startsWith("归档/");
    if (archived || ["已答", "已结论"].includes(String(fm?.["状态"] ?? ""))) out.add(about.slice(P.vision.length + 1));
  }
  return out;
}

/** 愿景这一步做完：任一领域答完了第一轮固定题，或已经有了愿景草稿（手写、外部 AI 对话里起的） */
const visionDone = (app: App) => visionAnswered(app).size > 0 || app.vault.getMarkdownFiles().some((f) => {
  if (!isVisionFile(f.path)) return false;
  const status = app.metadataCache.getFileCache(f)?.frontmatter?.["状态"];
  return visionStarted(status ? String(status) : null);
});

type Parsed = { mtime: number; size: number; value: unknown };
const parsedFiles = new WeakMap<object, Map<string, Parsed>>();
/** 现状.md、画像.md 按 (路径, mtime, size) 记住解析结果：没改就不读盘（每次进今天页开始卡、导入卡都要算） */
export async function readParsed<T>(ctx: Pick<StartCtx, "app" | "store">, path: string, parse: (text: string | null) => T): Promise<T> {
  const f = ctx.app.vault.getFileByPath(path);
  if (!f) return parse(await ctx.store.read(path).catch(() => null));
  let cache = parsedFiles.get(ctx.app.vault);
  if (!cache) parsedFiles.set(ctx.app.vault, (cache = new Map()));
  const { mtime, size } = f.stat;
  const hit = cache.get(path);
  if (hit && hit.mtime === mtime && hit.size === size) return hit.value as T;
  const value = parse(await ctx.store.read(path).catch(() => null));
  cache.set(path, { mtime, size, value });
  return value;
}

/** 读一遍各步状态。登录要跑状态命令，这里只用记下的结果。
 *  几处要读的同时发起，不一个等一个（开始卡和导入卡同时画，等得越久越被别的卡插队） */
async function startState(ctx: StartCtx): Promise<StartState> {
  const [st, list, s, hasScores] = await Promise.all([
    readDeviceState(ctx.app, { readOnly: Boolean(ctx.plugin.store.readOnly || ctx.plugin.lock) }),
    readParsed(ctx, F.status, parseStart),
    ctx.plugin.importer.status().catch(() => null),
    readParsed(ctx, F.portrait, hasValueScores),
  ]);
  const marks = listMarks(list);
  const hasProject = ctx.app.vault.getMarkdownFiles().some((f) => isProjectFile(f.path));
  const done: Done = {
    demo: ctx.plugin.settings.guideSeen,
    ai: loginRemembered(ctx),
    // 只看这台设备连没连（和插件设置一致）；电脑的快照只让手机能看，不算这台连上了
    calendar: hasCreds(keychain(ctx.app.secretStorage)),
    import: marks.import === "done" || (hasImported(ctx) && !!s && !s.unfinished && !s.running && !s.candidates.length),
    // 已经有项目开工（比如在外部 AI 里建好的）也算第一个项目做完
    quick: marks.quick === "done" || projectStarted(ctx.app) || (!list && hasProject),
    // 画像里已经有价值观分数（以前做过）也算做完
    portrait: marks.portrait === "done" || hasScores,
    // 任一领域答完第一轮固定题（不用等 AI 写出草稿）
    vision: marks.vision === "done" || visionDone(ctx.app),
    // 例行面板从第 8 步保存成功时插件勾上这一行
    routines: marks.routines === "done",
  };
  const skipped = new Set<StepId>(st.onboarding?.skipped ?? []);
  for (const [id, m] of Object.entries(marks)) if (m === "skipped") skipped.add(id as StepId);
  return { done, skipped, hasList: !!list, retired: !list && hasProject, at: st.onboarding?.step, marks };
}

/** 今天页「开始」卡显示的下一步：第一个既没做完也没跳过的；第一个项目做完后前三步不再挡着；都过了返回 null，开始卡不出现 */
const nextRuns = new WeakMap<object, Promise<StepId | null>>();
/** 开始卡和导入卡同时要：合并成一次 */
export function nextStep(ctx: StartCtx): Promise<StepId | null> {
  const running = nextRuns.get(ctx.app);
  if (running) return running;
  const run = computeNext(ctx).finally(() => nextRuns.delete(ctx.app));
  nextRuns.set(ctx.app, run);
  return run;
}

async function computeNext(ctx: StartCtx): Promise<StepId | null> {
  const { done, skipped, retired, at } = await startState(ctx);
  const atIndex = at ? stepIndex(at) : 0;
  const passed = Object.fromEntries(STEPS.map((s, i) => [s.id,
    done[s.id] ? "done" as const
    // 登录状态在卡上不查（要跑命令）：没记下已登录、但已经停在登录之后，也当它过了
    : skipped.has(s.id) || (s.id === "ai" && atIndex > i) ? "skipped" as const : undefined]));
  return nextOpen(passed, retired);
}

class StartWizard extends TransientModal {
  private step: StepId;
  /** 正文上一次画的是哪一步（换步时定滑进来的方向） */
  private shown: StepId | null = null;
  private done = {} as Done;
  private skipped = new Set<StepId>();
  private hasList = false;
  /** 每次切页加一；异步读完状态后不是最新一次（或弹窗已关）就不画，免得晚到的旧页盖住当前页 */
  private seq = 0;
  private entering?: Promise<void>;
  private refreshSeq = 0;
  private changingAccount = false;
  /** 切页、关弹窗时要停掉的监听（导入状态、等登录） */
  private stops: (() => void)[] = [];
  /** 关掉是为了接着开别的弹窗（答题、第一个项目）：由接手的弹窗关闭时刷新主页 */
  private handoff = false;
  private nav!: HTMLElement;
  private body!: HTMLElement;
  private foot!: HTMLElement;

  constructor(private ctx: CardContext, step: StepId) {
    super(ctx.app, "keepOnRedraw");
    this.step = step;
  }

  onOpen() {
    this.modalEl.addClass("lh-start-wizard");
    this.setTitle(WIZARD.title);
    this.nav = this.contentEl.createEl("ol", { cls: "lh-wizard-steps" });
    this.body = this.contentEl.createDiv({ cls: "lh-wizard-body", attr: { "aria-live": "polite" } });
    this.foot = this.contentEl.createDiv({ cls: "modal-button-container" });
    void this.go(this.step);
  }

  onClose() {
    this.seq++;
    this.stop();
    if (!this.handoff) this.ctx.refresh("onboarding");
    super.onClose();
  }

  private readOnly() {
    return Boolean(this.ctx.plugin.store.readOnly || this.ctx.plugin.lock);
  }

  private stop() {
    for (const f of this.stops.splice(0)) f();
  }

  /** 关掉开始弹窗去开别的弹窗（不刷新主页） */
  private leave() {
    this.handoff = true;
    this.close();
  }

  private go(step: StepId) {
    return this.entering = this.enter(step);
  }

  protected async onHomeRedraw() {
    const seq = this.seq;
    const refresh = ++this.refreshSeq;
    await this.entering;
    if (seq !== this.seq || refresh !== this.refreshSeq) return;
    const state = await startState(this.ctx);
    if (seq !== this.seq || refresh !== this.refreshSeq) return;
    // 登录中的轮询和日历连接表单拥有自己的状态，保留正文和输入焦点。
    const keepBody = this.step === "ai" || (this.step === "calendar" && !!this.body.querySelector("input"));
    if (this.step === "ai") state.done.ai = this.done.ai;
    if (!keepBody) {
      this.seq++;
      this.stop();
    }
    this.drawState(this.step, state, false, keepBody);
  }

  private async enter(step: StepId) {
    this.step = step;
    this.stop();
    const seq = ++this.seq;
    await saveOnboarding(this.app, (cur) => ({ ...cur, step }), this.readOnly()).catch(() => {});
    const state = await startState(this.ctx);
    if (seq !== this.seq) return;
    // 愿景答完了第一轮、或草稿不是主页 AI 起草的（手写、外部 AI 对话里起的）：清单还没勾就在这里补勾（打开弹窗是用户操作，卡片渲染不写）
    if (state.done.vision && state.hasList && state.marks.vision !== "done" && !this.readOnly()) {
      await this.ctx.store.update(F.status, (cur) => (cur === null ? null : markStartItem(cur, VISION_DEEPEN))).catch(() => {});
      state.skipped.delete("vision");
      if (seq !== this.seq) return;
    }
    this.drawState(step, state, true);
  }

  private drawState(step: StepId, state: StartState, focus: boolean, keepBody = false) {
    this.done = state.done;
    this.skipped = state.skipped;
    this.hasList = state.hasList;
    this.drawNav();
    this.drawFoot();
    if (keepBody) return;
    this.body.empty();
    // 当前一步在上面那排步骤里已经加深，正文不再重复写步骤名
    const panel = this.body.createDiv({ attr: { "aria-label": STEPS[stepIndex(step)].name } });
    // 换了一步：后面的从右边、前面的从左边滑进来（ui/slide.ts）；同一步重画不动
    const dir = this.shown && this.shown !== step ? Math.sign(stepIndex(step) - stepIndex(this.shown)) : 0;
    this.shown = step;
    slideIn(panel, dir, "wizard-step");
    ({ demo: this.demo, ai: this.aiStep, calendar: this.calendar, import: this.importStep, quick: this.quick, portrait: this.portraitStep, vision: this.visionStep, routines: this.routinesStep })[step].call(this, panel, focus);
    if (!focus) return;
    const target = this.done[step] ? this.foot.querySelector<HTMLElement>(".ls-btn-primary") : this.body.querySelector<HTMLElement>("button:not(.lh-info)");
    this.focusContent(target ?? undefined);
  }

  /** 这一步做完没做完变了（登录查完、日历连上）：步骤条和底栏跟着变 */
  private setDone(ok: boolean) {
    if (this.done[this.step] === ok) return;
    this.done[this.step] = ok;
    this.drawNav();
    this.drawFoot();
  }

  private drawNav() {
    this.nav.empty();
    const skipped = this.skipped;
    STEPS.forEach(({ id, name }, i) => {
      const li = this.nav.createEl("li", { cls: "lh-wizard-step" });
      li.toggleClass("is-current", id === this.step);
      li.toggleClass("is-done", this.done[id]);
      const b = li.createEl("button", { cls: "lh-wizard-step-btn", attr: { type: "button", "aria-label": name, ...(id === this.step ? { "aria-current": "step" } : {}) } });
      const mark = b.createSpan({ cls: "lh-onboarding-mark" });
      // 做完打勾；跳过的画一条横线（读屏写「跳过了」），不在名字后面再加字，免得一排放不下
      if (this.done[id]) setIcon(mark, "check");
      else if (skipped.has(id)) { setIcon(mark, "minus"); li.addClass("is-skipped"); b.setAttr("aria-label", WIZARD.skippedLabel(name)); }
      else mark.setText(String(i + 1));
      b.createSpan({ cls: "lh-wizard-step-name", text: name });
      if (id !== this.step) tooltip(b, WIZARD.stepTip(i, name));
      b.onclick = () => void this.go(id);
    });
  }

  private drawFoot() {
    this.foot.empty();
    const i = stepIndex(this.step);
    const last = i === STEPS.length - 1;
    const next = () => (last ? this.close() : void this.go(STEPS[i + 1].id));
    if (this.done[this.step]) {
      const editing = this.step === "calendar" && this.changingAccount;
      this.foot.createEl("button", { cls: editing ? "ls-btn" : "ls-btn-primary", text: last ? WIZARD.finish : WIZARD.next, attr: { type: "button" } }).onclick = next;
      return;
    }
    this.foot.createEl("button", { cls: "ls-btn-text", text: WIZARD.skip, attr: { type: "button" } }).onclick = async () => {
      await this.skip(this.step).catch((e) => new Notice(WIZARD.skipFailed + (e as Error).message));
      next();
    };
  }

  /** 跳过一步：清单里有这一行的写 [-]（AI 技能和季度回顾也读），其余存跨设备状态 */
  private async skip(step: StepId) {
    const item = step === "quick" ? { name: FIRST_PROJECT, key: FIRST_PROJECT, legacy: LEGACY_FIRST } : DEEPEN.find((d) => d.id === step);
    if (item && this.hasList) {
      await this.ctx.store.update(F.status, (cur) => (cur === null ? null : skipStartItem(cur, item)));
      return;
    }
    await saveOnboarding(this.app, (cur) => ({ ...cur, skipped: [...new Set([...(cur.skipped ?? []), step])] }), this.readOnly());
  }

  // ── 1 看示例库 ──

  private demo(el: HTMLElement) {
    const t = WIZARD.demo;
    const done = this.done.demo;
    stepLead(el, done ? t.done : t.todo, done ? "done" : "todo");
    stepButton(stepActions(el), done ? t.again : t.open, () => { this.close(); void this.ctx.plugin.open("guide:today"); }, done ? "secondary" : "primary");
  }

  // ── 2 检查 AI 登录：同设置页 AI 一组（aiPicker.ts） ──

  private aiStep(el: HTMLElement) {
    const seq = this.seq;
    drawAiPicker(el, this.ctx, { live: () => seq === this.seq, onStop: (f) => this.stops.push(f), setDone: (ok) => this.setDone(ok) });
  }

  // ── 3 同步日历 ──

  private calendar(el: HTMLElement) {
    const t = WIZARD.calendar;
    const saved = readCreds(keychain(this.app.secretStorage));
    if (saved && !this.changingAccount) {
      stepLead(el, t.done, "done");
      const { end } = stepRow(stepRows(el), saved.user, { meta: t.connected });
      stepButton(end, t.change, () => { this.changingAccount = true; void this.go("calendar"); }, "text");
      if (Platform.isDesktopApp) stepButton(stepActions(el), t.pair, () => copyPairCode(this.app, el));
      return;
    }
    const btns = stepActions(el);
    // 换账号时旧连接留着，新账号连通才替换；calendarForm 会把 btns 放到 Apple ID 表单正下方
    calendarForm(el, btns, this.ctx, {
      onConnected: () => { this.changingAccount = false; void this.go("calendar"); },
      onCancel: saved ? () => { this.changingAccount = false; void this.go("calendar"); } : undefined,
    });
  }

  // ── 4 导入旧材料（和单独的导入弹窗同一份，见 import/importUi.ts） ──

  private importStep(el: HTMLElement) {
    const seq = this.seq;
    this.stops.push(drawImportPanel(el, this.ctx, { leave: () => this.leave(), done: this.done.import, live: () => seq === this.seq }));
  }

  // ── 5 第一个项目 ──

  private quick(el: HTMLElement) {
    const t = WIZARD.quick;
    if (this.done.quick) return void stepLead(el, t.done, "done");
    const text = stepLead(el, t.todo(null));
    void fixedQuestionCount(this.ctx.store, true).then((n) => text.setText(t.todo(n))).catch(() => {});
    const b = stepActions(el);
    startButton(b, this.ctx, true, () => this.leave(), false);
    chatPromptButton(b, this.app, quickPrompt);
  }

  // ── 6 价值观问卷：插件出题、计分，不叫 AI ──

  private portraitStep(el: HTMLElement) {
    const t = WIZARD.portrait;
    if (this.done.portrait) return void stepLead(el, t.done, "done");
    stepLead(el, t.todo);
    stepMeta(el, t.meta);
    stepButton(stepActions(el), t.start, () => { this.leave(); return openPortraitScale(this.ctx, "画像"); }, "primary");
  }

  // ── 7 愿景：列出领域，没聊过的点「聊聊」答第一轮固定题（同方向页），答完回到这一步 ──

  private visionStep(el: HTMLElement, focus: boolean) {
    const t = WIZARD.vision;
    const seq = this.seq;
    const draw = async () => {
      const { prefText, rows, locked } = await visionState(this.ctx);
      if (seq !== this.seq) return;
      const answered = visionAnswered(this.app);
      stepLead(el, this.done.vision ? t.done : t.todo, this.done.vision ? "done" : "todo");
      snapList(stepRows(el), rows, (p, r) => {
        const chatted = r.state !== "还没聊过" || answered.has(r.domain);
        const { end } = stepRow(p, r.domain, { meta: chatted ? t.chatted : "" });
        if (!chatted) stepButton(end, t.chat, () => this.chat(r.domain), "text").setAttr("aria-label", t.chatLabel(r.domain));
      });
      // 「调整领域」叠在开始弹窗上面，存完回到这一步重画
      const adjust = stepButton(stepActions(el), t.adjust, () => openDomains(adjust, this.ctx, prefText, locked, () => void this.go("vision")));
      if (focus) this.focusContent(this.done.vision ? this.foot.querySelector<HTMLElement>(".ls-btn-primary") : el.querySelector<HTMLElement>(".lh-step-row-end button"));
    };
    void draw().catch((e) => stepLead(el, t.readFailed, "warn", (e as Error).message));
  }

  /** 聊聊：关掉开始弹窗（不刷新主页），打开这个领域的第一轮固定题；答题面板关掉后回到第 7 步。
   *  答完了提示已交给 AI 起草，开始清单「愿景」这一行当场勾上 */
  private async chat(domain: string) {
    const { ctx } = this;
    const r = await ensureVisionAsk(ctx.store, domain, ctx.today);
    this.leave();
    const back = () => new StartWizard(ctx, "vision").open();
    if (!("path" in r)) return back();
    const path = r.path;
    openAsk(ctx.app, ctx.store, path, () => void (async () => {
      // AI 批改得快时，这一轮在答题面板关掉前就移进了 询问/归档/；当场跳完整轮的会被删掉（不算答完）
      const text = await ctx.store.read(path).catch(() => null);
      const status = text === null ? "" : unquote(parseFrontmatter(text).fm["状态"] ?? "");
      const archived = text === null && (await ctx.store.read(path.replace(/\/([^/]+)$/u, "/归档/$1")).catch(() => null)) !== null;
      if (archived || status === "已答" || status === "已结论") {
        new Notice(WIZARD.vision.handedOff);
        if (!this.readOnly()) await ctx.store.update(F.status, (cur) => (cur === null ? null : markStartItem(cur, VISION_DEEPEN))).catch(() => {});
      }
      back();
    })(), (a, p) => ctx.ai(a, p));
  }

  // ── 8 例行：「习惯」「提醒」各开例行页同一个编辑面板（新库的例行表自带几条示例）；保存成功插件勾上这一行 ──

  private routinesStep(el: HTMLElement) {
    const t = WIZARD.routines;
    const done = this.done.routines;
    stepLead(el, done ? t.done : t.todo, done ? "done" : "todo");
    const { ctx } = this;
    const open = (kind: "habit" | "reminder") => () => {
      this.leave();
      new RoutineEditor(ctx.app, routineService(ctx.store), ctx.today, () => {
        ctx.refresh("onboarding");
        ctx.refresh("routines-habits");
        ctx.refresh("routines-today");
      }, kind, {
        // 例行表保存后非空才勾（示例全删光再「完成」不算定好了例行）
        onSaved: async () => {
          if (!parseTable((await ctx.store.read(F.routineTable)) ?? "").routines.length) return;
          await ctx.store.update(F.status, (cur) => (cur === null ? null : markStartItem(cur, ROUTINES_DEEPEN)));
        },
      }).open();
    };
    const b = stepActions(el);
    stepButton(b, t.habits, open("habit"), done ? "secondary" : "primary");
    stepButton(b, t.reminders, open("reminder"), "secondary");
  }
}

export async function openStartWizard(ctx: CardContext, step?: StepId, trigger?: HTMLElement | null) {
  // 都过了（如全跳过了还没有项目，从空工作台点开）：落在第一个项目
  new StartWizard(ctx, step ?? (await nextStep(ctx)) ?? "quick").open(trigger);
}
