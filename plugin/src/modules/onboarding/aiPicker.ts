// AI 登录和选用：开始弹窗第 2 步和设置页「AI」一组是同一份（三家一起查登录，不花额度；已登录的能选成默认；
// 选中那家行尾「模型」原地展开模型和思考强度；最后一行「自定义命令」，选中后下面写命令模板）。
import { Notice, Platform, setIcon, type App } from "obsidian";
import type { CardContext } from "../../cards";
import { DEFAULT_TEMPLATE } from "../../ai/command";
import { EFFORT_LABEL, ENGINES, effortsFor, loginCmd, type BuiltinId, type Engine, type ModelInfo } from "../../ai/engines";
import type { LoginState } from "../../ai/doctor";
import { execCommand } from "../../desktopCommand";
import { AI_LOGIN_OK_KEY } from "../../deviceState";
import { copyText } from "../../ui/ownerWindow";
import { tooltip } from "../../ui/tooltip";
import { stepActions, stepButton, stepLead, stepMeta, stepRow, stepRows } from "../../ui/stepParts";
import { WIZARD } from "./copy";

type Ctx = Pick<CardContext, "app" | "plugin">;

export const readLoginOk = (app: App): string | undefined => {
  const v = app.loadLocalStorage(AI_LOGIN_OK_KEY);
  return typeof v === "string" && v ? v : undefined;
};
const writeLoginOk = (app: App, v: string | null) => app.saveLocalStorage(AI_LOGIN_OK_KEY, v);
const loginKey = (ctx: Ctx) => {
  const st = ctx.plugin.settings;
  return st.aiEngine === "custom" ? `custom:${st.aiTemplate}` : st.aiEngine;
};
/** 认证过一次就记下来，下次打开不再跑命令；主页 AI 报「没登录」时不算。留在本机，不跨设备 */
export const loginRemembered = (ctx: Ctx) => readLoginOk(ctx.app) === loginKey(ctx) && ctx.plugin.ai.health?.kind !== "login";
const rememberLogin = (ctx: Ctx, ok: boolean) => writeLoginOk(ctx.app, ok ? loginKey(ctx) : null);

/** AI 表里一行的状态 */
type Row = { s: keyof typeof WIZARD.ai.row; detail?: string };
const rowOf = (l: LoginState): Row =>
  l.state === "ok" ? { s: "ok" }
  : l.state === "loggedOut" ? { s: "loggedOut", detail: l.detail }
  : l.state === "noCommand" ? { s: "missing", detail: l.detail }
  : { s: "failed", detail: l.detail };

/** 一行可复制的命令 */
function command(parent: HTMLElement, cmd: string) {
  const row = parent.createDiv({ cls: "lh-wizard-cmd" });
  row.createEl("code", { text: cmd });
  const copy = row.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": WIZARD.ai.copy } });
  setIcon(copy, "copy");
  copy.onclick = () => void copyText(copy, cmd).then(() => new Notice(WIZARD.ai.copied));
}

/** o.live：画面还在（弹窗没翻页、设置页没重画）；o.onStop：关掉时要停的计时器；o.setDone：这一步算不算做完 */
export function drawAiPicker(el: HTMLElement, ctx: Ctx, o: { live: () => boolean; onStop: (f: () => void) => void; setDone?: (ok: boolean) => void }) {
  const t = WIZARD.ai;
  if (!Platform.isDesktopApp) return void stepLead(el, t.desktopOnly);
  const { ai, settings } = ctx.plugin;
  const rows = new Map<BuiltinId | "custom", Row>();
  let guide: BuiltinId | null = null;
  let tuning = false;
  const head = el.createDiv({ cls: "lh-wizard-stack" });
  const table = stepRows(el);
  const tune = el.createDiv();
  const btns = stepActions(el);
  const current = () => settings.aiEngine;
  const live = o.live;
  const activeEngine = () => {
    const e = ENGINES.find((x) => x.id === current());
    return e && rows.get(e.id)?.s === "ok" ? e : null;
  };

  const drawHead = () => {
    const cur = rows.get(current());
    const name = ENGINES.find((e) => e.id === current())?.label ?? t.custom;
    head.empty();
    if (current() !== "custom" && [...rows.values()].some((r) => r.s === "checking")) stepLead(head, t.checking, "state");
    else if (cur?.s === "ok") stepLead(head, t.using(name), "done");
    else if (cur?.s === "verifying") stepLead(head, t.confirming(name), "state");
    else if (current() === "custom") stepLead(head, cur?.s === "failed" ? t.customOff : t.customTodo, "state");
    // 原来选的是 Gemini CLI：说清换成了什么、要做什么，不自动换成别家
    else if (settings.fromGemini) stepLead(head, t.fromGemini, "state");
    // 选的那家没登录、别家能用：说清是哪家（不说「还没登录 AI」）
    else if (ENGINES.some((e) => rows.get(e.id)?.s === "ok")) stepLead(head, t.notLoggedIn(name), "state");
    else stepLead(head, ENGINES.every((e) => rows.get(e.id)?.s === "missing") ? t.noneInstalled : t.noneLoggedIn, "state");
    const e = activeEngine();
    if (e) {
      const model = settings.aiModel[e.id] || t.default;
      stepMeta(head, t.modelLine(model));
    }
  };

  const paint = () => {
    if (!live()) return;
    const cur = rows.get(current());
    if (!activeEngine()) tuning = false;
    drawHead();
    table.empty();
    for (const e of ENGINES) drawRow(e);
    drawCustom();
    drawTune();
    o.setDone?.(cur?.s === "ok");
  };

  const drawRow = (e: Engine) => {
    const st = rows.get(e.id) ?? { s: "checking" };
    const enabled = st.s === "ok";
    const { end } = stepRow(table, e.label, {
      meta: t.row[st.s], tip: st.s === "failed" ? st.detail : undefined,
      radio: { group: "lh-wizard-ai", checked: current() === e.id && enabled, disabled: !enabled, onChange: () => void choose(e.id) },
    });
    // 行尾最多一个文字按钮：选中且能用的那家是「模型」（原地展开模型和思考强度）
    if (st.s === "ok" && activeEngine()?.id === e.id) {
      const b = end.createEl("button", { cls: "ls-btn-text", text: tuning ? t.tuneClose : t.tune, attr: { type: "button", "aria-expanded": String(tuning), "aria-label": t.tuneLabel } });
      b.onclick = () => { tuning = !tuning; paint(); };
    } else if (st.s === "loggedOut" && Platform.isMacOS) stepButton(end, t.login, () => login(e), "text");
    else if (st.s === "missing" || st.s === "loggedOut") {
      const b = end.createEl("button", { cls: "ls-btn-text", text: st.s === "missing" ? t.howInstall : t.howLogin, attr: { type: "button", "aria-expanded": String(guide === e.id) } });
      b.onclick = () => { guide = guide === e.id ? null : e.id; paint(); };
    } else if (st.s === "failed") stepButton(end, t.retry, () => (current() === e.id ? verify() : recheck(e)), "text");
    else if (st.s === "waiting") stepButton(end, t.loggedIn, () => loggedIn(e), "text");
    if (guide === e.id && (st.s === "missing" || st.s === "loggedOut")) drawGuide(table, e, st.s === "missing");
    // 终端已经打开、等登录：下面一行写在终端里怎么做（各家说法在 engines.ts 的 loginHint）
    if (st.s === "waiting") table.createEl("ol", { cls: "lh-wizard-guide" }).createEl("li", { text: t.waiting(e.loginHint) });
  };

  /** 小引导：打开终端 → 装 → 登录，命令都能复制；装好登录完回来点「重新检查」 */
  const drawGuide = (parent: HTMLElement, e: Engine, install: boolean) => {
    const box = parent.createEl("ol", { cls: "lh-wizard-guide" });
    const li1 = box.createEl("li");
    if (Platform.isMacOS) stepButton(li1, t.openTerminal, () => execCommand("/usr/bin/open", ["-a", "Terminal"]), "text");
    else li1.setText(t.openTerminal);
    if (install) {
      const li = box.createEl("li");
      tooltip(li.createSpan({ text: t.runInstall(e.note) }), t.otherInstall(e.installUrl));
      command(li, e.installCmd);
    }
    const li3 = box.createEl("li");
    tooltip(li3.createSpan({ text: t.runLogin }), e.loginHint);
    command(li3, loginCmd(e));
    box.createEl("li", { text: t.guideDone });
  };

  /** 最后一行「自定义命令」：选中后下面一个命令框（在库目录里运行，{prompt}、{tools} 会被替换），改完点「测试」 */
  const drawCustom = () => {
    const on = current() === "custom";
    const st = rows.get("custom") ?? { s: "pending" };
    const { end } = stepRow(table, t.custom, {
      meta: on ? t.row[st.s] : undefined, tip: on && st.s !== "ok" ? st.detail : undefined,
      radio: { group: "lh-wizard-ai", checked: on, onChange: () => void choose("custom") },
    });
    if (!on) return;
    if (st.s !== "ok" && st.s !== "verifying") tooltip(stepButton(end, t.test, () => verify(), "text"), t.testTip);
    const box = table.createDiv({ cls: "lh-wizard-form lh-wizard-tune-form lh-wizard-custom" });
    const ta = box.createEl("textarea", { attr: { rows: "3", spellcheck: "false", "aria-label": t.custom } });
    ta.value = settings.aiTemplate;
    ta.onchange = async () => {
      settings.aiTemplate = ta.value.trim() || DEFAULT_TEMPLATE;
      await ctx.plugin.saveSettings();
      rows.set("custom", { s: "pending" });
      paint();
    };
    box.createDiv({ cls: "lh-meta", text: t.customHint });
  };

  const models = new Map<BuiltinId, ModelInfo[]>();
  /** 模型、思考强度展开区（点选中那家行尾的「模型」原地展开，完整选项在设置页） */
  const drawTune = () => {
    tune.empty();
    const e = activeEngine();
    if (!e || !tuning) return;
    const form = tune.createDiv({ cls: "lh-wizard-form lh-wizard-tune-form" });
    const save = async (field: "aiModel" | "aiEffort", v: string) => {
      settings[field] = { ...settings[field], [e.id]: v.trim() };
      await ctx.plugin.saveSettings();
      drawHead();
      drawTune();
    };
    // 模型列表从本机命令行读（Codex、agy 要一会儿）：读到之前下拉只有「默认」和已选的，读完再画一遍
    const list = models.get(e.id) ?? null;
    if (!list && !e.models.length) void ai.listModels(e).then((l) => { models.set(e.id, l); if (tuning && live()) drawTune(); });
    const known = list ?? e.models.map((id) => ({ id }));
    const m = form.createEl("label", { text: t.model });
    const cur = settings.aiModel[e.id] ?? "";
    const msel = m.createEl("select", { cls: "dropdown" });
    for (const v of new Set(["", ...known.map((x) => x.id), cur])) msel.createEl("option", { value: v, text: v || t.default });
    msel.value = cur;
    msel.onchange = () => {
      // 换了模型，原来的思考强度它不支持就退回默认
      const ok = effortsFor(e, msel.value, list).includes(settings.aiEffort[e.id] ?? "");
      if (!ok) settings.aiEffort = { ...settings.aiEffort, [e.id]: "" };
      void save("aiModel", msel.value);
    };
    if (!e.efforts.length) return;
    const f = form.createEl("label", { text: t.effort });
    const sel = f.createEl("select", { cls: "dropdown" });
    // 弹窗里只给常用四档（这个模型支持的），设置页给全；设置页选过别的照样显示出来
    const curE = settings.aiEffort[e.id] ?? "";
    const can = effortsFor(e, cur, list);
    for (const v of new Set(["", ...["low", "medium", "high"].filter((x) => can.includes(x)), curE])) sel.createEl("option", { value: v, text: v ? EFFORT_LABEL[v] ?? v : t.default });
    sel.value = curE;
    sel.onchange = () => void save("aiEffort", sel.value);
  };

  /** 选成默认：存进设置；还没确认能用的发一次短请求 */
  const choose = async (id: BuiltinId | "custom") => {
    settings.aiEngine = id;
    delete settings.fromGemini;
    await ctx.plugin.saveSettings();
    if (rows.get(id)?.s === "ok") rememberLogin(ctx, true);
    // 自定义命令先让人写好命令，点「测试」才发请求
    else if (id !== "custom") await verify();
    paint();
  };

  const verify = async () => {
    const id = current();
    rows.set(id, { s: "verifying" });
    paint();
    const r = await ai.check();
    const ok = r.kind === "ok";
    rows.set(id, ok ? { s: "ok" } : r.kind === "login" && id !== "custom" ? { s: "loggedOut", detail: r.text } : { s: "failed", detail: r.raw ? `${r.text}（报错原文：${r.raw}）` : r.text });
    rememberLogin(ctx, ok);
    paint();
  };

  const recheck = async (e: Engine) => {
    rows.set(e.id, { s: "checking" });
    paint();
    rows.set(e.id, rowOf(await ai.loginStatus(e)));
    paint();
  };

  /** 登好了：再查一次，能用了而默认的不能用就选它 */
  const loggedIn = async (e: Engine) => {
    await recheck(e);
    if (rows.get(e.id)?.s === "ok" && rows.get(current())?.s !== "ok") await choose(e.id);
  };

  /** 去登录：终端里打开这一家的登录；每 5 秒查一次（不花额度），登好了没有默认可用的就选它 */
  const login = async (e: Engine) => {
    await ai.openLogin(false, e);
    rows.set(e.id, { s: "waiting" });
    paint();
    const started = Date.now();
    const timer = window.setInterval(async () => {
      if (!live() || Date.now() - started > 5 * 60_000) return void window.clearInterval(timer);
      const l = await ai.loginStatus(e);
      if (l.state !== "ok") return;
      window.clearInterval(timer);
      rows.set(e.id, { s: "ok" });
      if (rows.get(current())?.s !== "ok") await choose(e.id);
      else paint();
    }, 5000);
    o.onStop(() => window.clearInterval(timer));
  };

  const check = async () => {
    guide = null;
    rows.clear();
    for (const e of ENGINES) rows.set(e.id, { s: "checking" });
    if (current() === "custom") rows.set("custom", loginRemembered(ctx) ? { s: "ok" } : { s: "pending" });
    paint();
    // 三家合着找命令（每种 shell 只起一次），再各查各的登录
    await ai.locate(ENGINES.map((e) => e.bin)).catch(() => null);
    await Promise.all(ENGINES.map(async (e) => {
      rows.set(e.id, rowOf(await ai.loginStatus(e)));
    }));
    if (!live()) return;
    const cur = current();
    // 默认的那个不能用、别家登录着：按 Claude → Codex → agy 换成第一家能用的；自定义命令是用户自己写的，不换；
    // 原来选 Gemini CLI 的由用户自己决定装 agy 还是换别家，也不换
    if (cur !== "custom" && !settings.fromGemini && rows.get(cur)?.s !== "ok") {
      const pick = ENGINES.find((e) => rows.get(e.id)?.s === "ok");
      if (pick) return void choose(pick.id);
    }
    if (rows.get(cur)?.s === "ok") {
      rememberLogin(ctx, true);
      if (cur !== "custom" && settings.fromGemini) { delete settings.fromGemini; await ctx.plugin.saveSettings(); }
    } else if (![...rows.values()].some((r) => r.s === "ok" || r.s === "pending" || (r.s === "loggedOut" && Platform.isMacOS))) {
      // 一个能用的都没有、也没有能一键去登录的：展开第一家的小引导
      guide = ENGINES.find((e) => { const s = rows.get(e.id)?.s; return s === "missing" || (s === "loggedOut" && !Platform.isMacOS); })?.id ?? null;
    }
    paint();
  };

  stepButton(btns, t.recheck, () => check(), "secondary");
  void check().catch((e) => { if (live()) { head.empty(); stepLead(head, t.checkFailed, "warn", (e as Error).message); } });
}
