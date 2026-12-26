import { openFile, openPath } from "../../ui/open";
import { TransientModal } from "../../ui/modal";
import { disclosure } from "../../ui/disclosure";
import { pop } from "../../ui/leave";
import { noticeButton } from "../../ui/noticeButton";
import { editLine } from "../../blocks";
import { snapList } from "../../ui/snapWindow";
import { openAsk } from "../ask";
import { hideTooltip, labelSvg, tooltip, tooltipScope } from "../../ui/tooltip";
// 复盘页（复盘四块）：把每周回顾写的周报（整理/41 复盘/周报/YYYY-Www.md）画成四张卡片。
//   计划和实际（每个项目：打算 → 实际，差得多时一句原因；进度条 = 这份的周末进度对上一份的）· 学到一条 · 调整（开始 / 停止 / 继续）
//   · 下周最重要的 3 件（点行尾的图标排进日历 → 项目的行动就在那一行加 ⏳（不加 🕐，通知里能「撤销」），待办里有的在那一条上加，都没有就在 整理/21 日程/待办.md 加一条链回周报；排好后图标点了去日历那天，从待排里拖进时间块）。
//   这周的周报还没写：显示最近一份（「最近周报（Wnn）」）。顶部是每周回顾一条、需要处理时的提示条和一行小字链接（reportHead）。
import type { Store } from "../../store";
import { TFile, Platform, setIcon, type App } from "obsidian";
import { F, P, under } from "../../paths";
import type { CardContext, HomeModule } from "../../cards";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { readDeviceState } from "../../deviceState";
import { popup } from "../../ui/popup";
import { progressBar } from "../../ui/progress";
import { isProjectFile, setScheduled, undoScheduled, withScheduled } from "../projects/projfile";
import { projectService } from "../projects/service";
import { TODO_PATH, addTodo, parseTodos, removeTodo } from "../todo/todofile";
import { confirmWeeklyReport } from "../todo/archive";
import { Notice } from "obsidian";
import { ADJUST_LABELS, REPORT_DIR, linkName, parseReport, progressOf, reportPath, type Report } from "./report";
import { matchTop3, type Top3Match } from "./top3";
import { openCalendarDay } from "../calendar";
import { aiButton } from "../../ui/aiButton";
import { parseTable } from "../routines/engine";
import { parseJoins, parseMonth } from "../routines/records";
import { linkedProjects } from "../routines/projects";
import { LOAD_LOG_PATH, collectRoutineRecords, collectLoad, loadMonthWindow, parseLoadThresholds, type LoadReport } from "./load";
import { reviewParam, selfcheckState, weeklyState, type ReviewState } from "./cycle";
import { openRecord } from "../../ui/recordModal";
import { confirmQuarterReport, quarterParam, quarterReportPath, quarterState } from "./quarter";
import { SelfcheckLocalModal } from "./selfcheckModal";
import {
  isAiUnavailable,
  pickPrimarySlot,
  resolveQuarterBar,
  resolveSelfcheckBar,
  resolveWeeklyBar,
  triggerManualQuarter,
  triggerManualWeekly,
  type ReviewBarView,
} from "./autoReview";
import { ADJUST_TONE, CHART, backlogY, chartMax, historyGroups, loadNote, moodSegments, moodY, overLine, weekTip, weekX } from "./view";
import { QUARTER_DIR } from "./cycle";
import { addDays, weekStart, isoWeek, mondayOf, shortDate, slashDate } from "../../day";

interface WeekData {
  monday: string;
  week: string;
  /** 这周或最近的一份周报 */
  report: Report | null;
  reportFile: TFile | null;
  /** 最新一份周报是不是草稿（跨周草稿也挂「草稿」标签） */
  reportDraft: boolean;
  /** 历次周报（新 → 旧） */
  reports: TFile[];
  isCurrent: boolean;
  prev: Report | null;
}

// 几张卡片同时画，读一次就够（半秒内复用）
let memo: { store: unknown; at: number; key: string; data: Promise<WeekData> } | null = null;
function weekData(ctx: CardContext): Promise<WeekData> {
  const key = ctx.today;
  if (memo && memo.store === ctx.store && memo.key === key && Date.now() - memo.at < 500) return memo.data;
  memo = { store: ctx.store, at: Date.now(), key, data: loadWeek(ctx) };
  return memo.data;
}

async function loadWeek(ctx: CardContext): Promise<WeekData> {
  const monday = weekStart(ctx.today);
  const week = isoWeek(monday);
  // 周报：这周或最近一份；上一份 = 比它早的最近一份
  const files = ctx.app.vault
    .getMarkdownFiles()
    .filter((f) => f.path.startsWith(REPORT_DIR + "/") && /^\d{4}-W\d{2}$/.test(f.basename) && f.basename <= week)
    .sort((a, b) => b.basename.localeCompare(a.basename));
  const raw0 = files[0] ? await ctx.app.vault.cachedRead(files[0]) : null;
  const raw1 = files[1] ? await ctx.app.vault.cachedRead(files[1]) : null;
  const reportFile = files[0] ?? null;
  const reportDraft = raw0 !== null && unquote(parseFrontmatter(raw0).fm["状态"] ?? "") === "草稿";
  return {
    monday,
    week,
    report: raw0 !== null && files[0] ? parseReport(raw0, files[0].basename) : null,
    reportFile,
    reportDraft,
    reports: files,
    isCurrent: reportFile?.path === reportPath(week),
    prev: raw1 !== null && files[1] ? parseReport(raw1, files[1].basename) : null,
  };
}

const short = (w: string) => w.replace(/^\d{4}-/, "");

/** 周报、季报草稿：「确认」插件直接改 已确认，不叫 AI；「修改」写一句交给 AI（2b Q10、ADR-0010）。看草稿点周报标题或季报提示条的标题 */
interface Draft { path: string; name: string; placeholder: string; confirm: () => Promise<void>; revise: (text: string) => Promise<void> | void }
const weeklyDraft = (ctx: CardContext, w: ReviewState): Draft => {
  const path = reportPath(w.week);
  return {
    path, name: "周报", placeholder: "要改什么，如：第二件换成交初稿",
    confirm: async () => {
      await confirmWeeklyReport(ctx.store, path);
      ctx.refresh("todo");
      ctx.plugin.checkAutoReview?.();
    },
    revise: (text) => ctx.ai("每周回顾", `${reviewParam(w, ctx.today)}\n用户对周报草稿 ${path} 的修改意见（照改，改完保持 状态: 草稿，不出新一轮）：${text}`),
  };
};
const quarterDraft = (ctx: CardContext, quarter: string): Draft => {
  const path = quarterReportPath(quarter);
  return {
    path, name: "季报", placeholder: "要改什么，如：舒适与生长里漏了换实习",
    confirm: async () => {
      await confirmQuarterReport(ctx.store, path);
      ctx.plugin.checkAutoReview?.();
    },
    revise: (text) => ctx.ai("季度回顾", `${quarterParam(quarter, ctx.today)}\n用户对季报草稿 ${path} 的修改意见（照改，改完保持 状态: 草稿，不出新一轮）：${text}`),
  };
};

/**
 * 复盘页顶部：
 *   三格等宽并排（窄屏一列上下叠）：每周回顾｜季度回顾｜自检。
 *   每条左边标题在上、状态在下（只写一个），右边按钮区（可折行）；无进行中轮次且未完成时按钮区左边放 ⋯ →「现在出题」。
 *   主按钮只给优先级最高的第一个要处理动作（草稿确认 > 每周继续 > 季度继续 > 自检继续），其余全用次按钮。
 *   下面是周报标题（草稿挂「草稿」标签）和右边的「系统总结」「历次报告」。
 * 每条的标题是 .lh-rp-k、外层是 .lh-rp-cell：指南按标题找它高亮（src/guide/ui.ts findCard）。
 */
async function reportHead(el: HTMLElement, ctx: CardContext, d: WeekData) {
  const [w, qs, sc, devState] = await Promise.all([
    weeklyState(ctx.store, ctx.today),
    quarterState(ctx.store, ctx.today),
    selfcheckState(ctx.store),
    readDeviceState(ctx.app, { readOnly: true }),
  ]);
  const jobs = ctx.plugin.ai?.queue?.jobs ?? [];
  const resolveOpts = {
    today: ctx.today,
    autoReview: ctx.plugin.settings?.autoReview ?? true,
    isDesktop: Platform.isDesktopApp,
    aiUnavailable: isAiUnavailable(ctx.plugin.ai),
    jobs,
    state: devState.autoReview,
  };
  const weeklyBar = resolveWeeklyBar(w, resolveOpts);
  const quarterBar = resolveQuarterBar(qs, resolveOpts);
  const selfcheckBar = resolveSelfcheckBar(sc, jobs);
  const primarySlot = pickPrimarySlot({ weekly: weeklyBar, quarter: quarterBar, selfcheck: selfcheckBar });

  const head = el.createDiv({ cls: "lh-rp-head" });

  const makeBar = (
    title: string,
    view: ReviewBarView,
    opts: { onTitle?: () => void; onMoreNow?: () => void | Promise<void>; onMoreMenu?: (box: HTMLElement, close: () => void) => void },
  ) => {
    const b = head.createDiv({ cls: "lh-rp-bar lh-rp-cell" });
    if (view.muted) b.addClass("is-muted");
    const text = b.createDiv({ cls: "lh-rp-bar-text" });
    const top = text.createDiv({ cls: "lh-rp-bar-top" });
    if (view.clickableTitle && opts.onTitle) {
      const t = top.createEl("button", { cls: "lh-rp-k lh-link-text", text: title, attr: { type: "button" } });
      t.onclick = opts.onTitle;
    } else {
      top.createSpan({ cls: "lh-rp-k", text: title });
    }
    text.createSpan({ cls: "lh-rp-bar-status", text: view.status });
    // 和右边的按钮同一条中线
    if ((view.showMore && opts.onMoreNow) || opts.onMoreMenu) {
      const more = b.createEl("button", { cls: "ls-btn-icon lh-rp-more", attr: { type: "button", "aria-label": `${title}更多`, "aria-haspopup": "dialog" } });
      setIcon(more, "more-horizontal");
      tooltip(more, "更多");
      more.onclick = () => popup(more, "lh-oq-pop", "更多", (box, close) => {
        if (opts.onMoreMenu) {
          opts.onMoreMenu(box, close);
          return;
        }
        const now = box.createEl("button", { cls: "ls-btn-text", text: "现在出题", attr: { type: "button" } });
        now.onclick = () => {
          close();
          void opts.onMoreNow?.();
        };
      });
    }
    return b.createDiv({ cls: "lh-btns" });
  };

  const answerBtn = (row: HTMLElement, path: string, isPrimary: boolean) => {
    const button = row.createEl("button", { cls: isPrimary ? "ls-btn-primary" : "ls-btn", text: "继续", attr: { type: "button" } });
    button.onclick = () => openAsk(ctx.app, ctx.store, path, () => ctx.refresh(), undefined, button);
  };

  const draftButtons = (row: HTMLElement, dr: Draft, isPrimary: boolean) => {
    const fix = row.createEl("button", { cls: "ls-btn", text: "修改", attr: { type: "button" } });
    fix.onclick = () => openRecord(ctx.app, {
      title: `修改${dr.name}`,
      placeholder: dr.placeholder,
      ok: "交给 AI",
      draftKey: `revise:${dr.path}`,
      submit: async (text) => dr.revise(text),
    }, fix);
    const ok = row.createEl("button", { cls: isPrimary ? "ls-btn-primary" : "ls-btn", text: "确认", attr: { type: "button" } });
    ok.onclick = async () => {
      ok.disabled = true;
      try {
        await dr.confirm();
        ctx.refresh();
      } catch (e) {
        ok.disabled = false;
        new Notice("确认失败：" + (e as Error).message);
      }
    };
  };

  // 1. 每周回顾
  const runWeeklyNow = async () => {
    await triggerManualWeekly(ctx.app, ctx.store, w, ctx.today, (a, p) => ctx.ai(a, p));
    ctx.refresh();
  };
  const retryWeekly = async () => {
    if (weeklyBar.failedJobId !== undefined && ctx.plugin.ai?.retryJob) ctx.plugin.ai.retryJob(weeklyBar.failedJobId);
    else await runWeeklyNow();
  };
  const wr = makeBar("每周回顾", weeklyBar, {
    onTitle: () => void openPath(ctx.app, reportPath(w.week), false),
    onMoreNow: runWeeklyNow,
  });
  if (weeklyBar.action === "draft") {
    draftButtons(wr, weeklyDraft(ctx, w), primarySlot === "weekly");
  } else if (weeklyBar.action === "continue" && w.roundPath) {
    answerBtn(wr, w.roundPath, primarySlot === "weekly");
  } else if (weeklyBar.action === "retry") {
    aiButton(wr, "重试", "重新生成本周回顾题目", retryWeekly, { className: "ls-btn" });
  } else if (weeklyBar.action === "start") {
    aiButton(wr, "开始", "问你几句这周的事，写成这周的周报", runWeeklyNow, { className: "ls-btn" });
  }

  // 2. 季度回顾
  const runQuarterNow = async (trigger?: HTMLElement | null) => {
    const { scalePath } = await triggerManualQuarter(ctx.app, ctx.store, qs, ctx.today, (a, p) => ctx.ai(a, p), Platform.isDesktopApp);
    ctx.refresh();
    if (scalePath) openAsk(ctx.app, ctx.store, scalePath, () => ctx.refresh(), undefined, trigger);
  };
  const retryQuarter = async () => {
    if (quarterBar.failedJobId !== undefined && ctx.plugin.ai?.retryJob) ctx.plugin.ai.retryJob(quarterBar.failedJobId);
    else await ctx.ai("季度回顾", quarterParam(qs.quarter, ctx.today));
  };
  const qr = makeBar("季度回顾", quarterBar, {
    onTitle: () => void openPath(ctx.app, quarterReportPath(qs.quarter), false),
    onMoreNow: () => runQuarterNow(null),
  });
  if (quarterBar.action === "draft") {
    draftButtons(qr, quarterDraft(ctx, qs.quarter), primarySlot === "quarter");
  } else if (quarterBar.action === "continue") {
    const path = qs.scalePending?.path ?? qs.round?.path ?? qs.scaleAnsweredPath;
    if (path) answerBtn(qr, path, primarySlot === "quarter");
  } else if (quarterBar.action === "retry") {
    aiButton(qr, "重试", "重新生成本季回顾题目", retryQuarter, { className: "ls-btn" });
  } else if (quarterBar.action === "start") {
    aiButton(qr, "开始", "盘点这个季度，写成季报", () => runQuarterNow(null), { className: "ls-btn" });
  }

  // 3. 自检
  const sr = makeBar("自检", selfcheckBar, {
    onMoreMenu: (box, close) => {
      const local = box.createEl("button", { cls: "ls-btn-text", text: "本地自检", attr: { type: "button" } });
      local.onclick = () => {
        close();
        new SelfcheckLocalModal(ctx.app, ctx.store, ctx.today, "all").open();
      };
      if (Platform.isDesktopApp) {
        const dup = box.createEl("button", { cls: "ls-btn-text", text: "重复附件", attr: { type: "button" } });
        dup.onclick = () => {
          close();
          new SelfcheckLocalModal(ctx.app, ctx.store, ctx.today, "duplicates").open();
        };
      }
    },
  });
  if (selfcheckBar.action === "continue" && sc.pendingPath) {
    answerBtn(sr, sc.pendingPath, primarySlot === "selfcheck");
  } else if (selfcheckBar.action === "start") {
    aiButton(sr, "开始", "检查过时、矛盾的内容，出题放进待答", () => ctx.ai("自检", `逻辑日 ${ctx.today}`), { className: "ls-btn" });
  }

  // 周报标题行：左边周报标题（跨周草稿也挂「草稿」标签）或「还没有周报」，右边「系统总结」和「历次报告」
  const summary = `${P.review}/系统总结.md`;
  const hasSummary = !!ctx.app.vault.getFileByPath(summary);
  const meta = el.createDiv({ cls: "lh-rp-last-title" + (d.report ? "" : " ls-empty") });
  if (d.report) {
    const name = meta.createDiv({ cls: "lh-rp-last-name" });
    const showCurrent = d.isCurrent || d.reportFile?.basename === w.week;
    const link = name.createEl("button", { cls: "lh-link-text", text: showCurrent ? `${short(d.report.week)} 周报` : `最近周报（${short(d.report.week)}）`, attr: { type: "button" } });
    link.onclick = () => d.reportFile && openFile(ctx.app, d.reportFile, false);
    if (d.reportDraft) name.createSpan({ cls: "ls-tag", text: "草稿" });
  } else {
    meta.createSpan({ text: "还没有周报" });
  }
  const right = meta.createDiv({ cls: "lh-rp-last-actions" });
  if (hasSummary) {
    const sum = right.createEl("button", { cls: "ls-btn-text lh-rp-summary-link", text: "系统总结", attr: { type: "button" } });
    sum.onclick = () => void openPath(ctx.app, summary, false);
  }
  historyLink(right, ctx, d);
}

/** 周报标题行右边的「历次报告」 */
function historyLink(el: HTMLElement, ctx: CardContext, d: WeekData) {
  if (!d.reports.length) return;
  const b = el.createEl("button", { cls: "lh-review-history-link ls-btn-text", attr: { type: "button" } });
  setIcon(b.createSpan({ cls: "lh-review-history-ic" }), "history");
  b.createSpan({ text: "历次报告" });
  b.onclick = () => new HistoryModal(ctx.app, d.reports, ctx.today).open(b);
}

class HistoryModal extends TransientModal {
  constructor(app: App, private files: TFile[], private today: string) {
    super(app);
  }
  onOpen() {
    this.setTitle("历次报告");
    tooltipScope(this.modalEl);
    const open = (f: TFile | null) => {
      if (!f) return;
      openFile(this.app, f, false);
      this.close();
    };
    const row = (parent: HTMLElement, label: string, date: string | null, f: TFile | null) => {
      const r = parent.createDiv({ cls: "lh-review-history-row" });
      const b = r.createEl("button", { cls: "ls-btn-text lh-review-history-open", attr: { type: "button" } });
      setIcon(b.createSpan({ cls: "lh-review-history-ic" }), "history");
      b.createSpan({ text: label });
      b.onclick = () => open(f);
      if (date) r.createEl("time", { cls: "lh-meta", text: date });
    };
    const byName = new Map(this.files.map((f) => [f.basename, f]));
    const quarters = this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(QUARTER_DIR + "/") && /^\d{4}-Q\d$/.test(f.basename));
    const qByName = new Map(quarters.map((f) => [f.basename, f]));
    historyGroups([...byName.keys()], [...qByName.keys()]).forEach((g, i) => {
      const group = this.contentEl.createDiv({ cls: "lh-review-history-group" });
      group.createEl("h3", { text: g.quarter });
      const fill = (inner: HTMLElement) => {
        if (g.quarterReport) row(inner, `季报 ${g.quarter}`, null, qByName.get(g.quarter) ?? null);
        for (const w of g.weeks) row(inner, `周报 ${w}`, shortDate(mondayOf(w), this.today), byName.get(w) ?? null);
      };
      // 这一季只有 1 份就直接放出来，不收
      const count = g.weeks.length + Number(g.quarterReport);
      if (count === 1) fill(group);
      else disclosure(group, count, fill, { open: i === 0 });
    });
    this.focusContent();
  }
}

// ---- 计划和实际 ----
async function renderEntry(el: HTMLElement, ctx: CardContext) {
  await reportHead(el, ctx, await weekData(ctx));
}

async function renderPlans(el: HTMLElement, ctx: CardContext) {
  const d = await weekData(ctx);
  const r = d.report;
  if (r?.plans.length) {
    const prs = r.plans.map((pl) => progressOf(pl.link, r, d.prev)).filter((x): x is NonNullable<typeof x> => !!x);
    if (prs.length) {
      const avg = Math.round(prs.reduce((sum, x) => sum + x.now, 0) / prs.length);
      ctx.headerSlot((bar) => {
        const kpi = bar.createSpan({ cls: "lh-hero-kpi" });
        kpi.appendText(String(avg));
        kpi.createSpan({ text: "%" });
      });
    }
    const list = el.createDiv({ cls: "lh-list lh-rp-plans" });
    for (const pl of r.plans) {
      const row = list.createDiv({ cls: "lh-item lh-rp-plan-row" });
      const top = row.createDiv({ cls: "lh-rp-plan-top" });
      top.createSpan({ cls: "lh-rp-plan-name", text: linkName(pl.link) });
      const pr = progressOf(pl.link, r, d.prev);
      if (pr) top.createSpan({ cls: "lh-rp-bar-val", text: `${pr.now}%` });
      row.createDiv({ cls: "lh-rp-pa", text: `打算${pl.plan} → 实际${pl.actual}` });
      if (pr) {
        const aria = `${linkName(pl.link)}：${pr.now}%`;
        const track = progressBar(row, pr.now, { cls: "lh-rp-track", indicatorCls: "lh-rp-fill", label: aria });
        tooltip(track, aria);
      }
      if (pl.why) row.createDiv({ cls: "lh-meta lh-rp-why", text: pl.why });
    }
  } else if (r) el.createDiv({ cls: "lh-empty", text: "暂无记录" });
}

// ---- 学到一条 ----
async function renderLearned(el: HTMLElement, ctx: CardContext) {
  const d = await weekData(ctx);
  // 没有周报不画（整张卡不出现，ADR-0007）；有周报没写这一节写一句
  if (d.report?.learned) {
    const grid = el.createDiv({ cls: "lh-rp-learned-grid" });
    grid.createDiv({ cls: "lh-rp-learned", text: d.report.learned });
    const art = grid.createDiv({ cls: "lh-rp-learned-art", attr: { "aria-hidden": "true" } });
    const svg = art.createSvg("svg", { attr: { viewBox: "0 0 88 64", fill: "none" } });
    svg.createSvg("path", { attr: { d: "M12 48c16-4 30-16 42-34", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round" } });
    svg.createSvg("path", { attr: { d: "M24 44c12-10 28-14 48-10", stroke: "currentColor", "stroke-width": "1.2", "stroke-linecap": "round", opacity: "0.55" } });
    svg.createSvg("circle", { attr: { cx: "66", cy: "18", r: "6", stroke: "currentColor", "stroke-width": "1.3", opacity: "0.7" } });
  } else if (d.report) el.createDiv({ cls: "lh-empty", text: "未填写" });
}

// ---- 调整：开始 / 停止 / 继续 / 放下 / 交给别人（带（减负）的加标记） ----
const ADJUST_KEYS = ["start", "stop", "drop", "hand", "keep"] as const;
async function renderAdjust(el: HTMLElement, ctx: CardContext) {
  const d = await weekData(ctx);
  if (!d.report) return;
  const a = d.report.adjust;
  if (!a || !ADJUST_KEYS.some((k) => a[k])) return void el.createDiv({ cls: "lh-empty", text: "本周无调整" });
  // 顺序照原型：开始、停止、放下、交给别人、继续；先露 3 条
  snapList(el, ADJUST_KEYS.filter((k) => a[k]), (el, k) => {
    const v = a[k]!;
    // 末尾的「（因为……）」写在第二行
    const m = /^(.*?)\s*[（(]([^）)]+)[）)]\s*$/.exec(v);
    const row = el.createDiv({ cls: "lh-rp-adj" });
    const tone = ADJUST_TONE[k];
    const variant = tone === "is-go" ? " ls-tag-solid" : tone === "is-stop" ? " ls-tag-alert" : "";
    row.createSpan({ cls: `lh-rp-adj-tag ls-tag${variant} ${tone}`, text: ADJUST_LABELS[k] });
    const body = row.createDiv({ cls: "lh-rp-adj-b" });
    body.createDiv({ cls: "lh-rp-adj-t", text: m ? m[1] : v });
    // 原因和「减负」都写在第二行灰字里，不另起标签
    const why = [...new Set([m?.[2], d.report?.relief.includes(k) ? "减负" : undefined].filter((x): x is string => !!x))];
    if (why.length) body.createDiv({ cls: "lh-rp-adj-why", text: why.join("，") });
  }, { grow: true });
}

// ---- 下周最重要的 3 件 ----
async function renderTop3(el: HTMLElement, ctx: CardContext) {
  const d = await weekData(ctx);
  const r = d.report;
  if (!r) return;
  if (!r.top3.length) return void el.createDiv({ cls: "lh-empty", text: "未填写" });
  // 「下周」= 周报那一周的下一周；已经过去了就从今天开始
  const monday = (() => {
    const m = /^(\d{4})-W(\d{2})$/.exec(r.week);
    if (!m) return addDays(d.monday, 7);
    const jan4 = `${m[1]}-01-04`;
    return addDays(weekStart(jan4), 7 * +m[2]);
  })();
  const day = monday > ctx.today ? monday : ctx.today;
  const reportPath = d.reportFile?.path ?? "";
  const [projects, todos] = await Promise.all([projectService(ctx.store).load(), ctx.store.read(TODO_PATH).catch(() => null).then(parseTodos)]);
  const reportLink = d.reportFile ? `[[${d.reportFile.path.replace(/\.md$/, "")}|${short(r.week)} 周报]]` : "";
  const list = el.createEl("ol", { cls: "lh-rp-top-list", attr: { role: "list" } });
  let firstOpen = true;
  r.top3.forEach((t, idx) => {
    // 周报那一行不打勾：在待办、项目里勾掉的也算做完，取消勾选就变回来
    const hit = matchTop3(t, r.week, projects, todos, reportPath);
    const finished = t.done || !!hit?.done;
    const isNext = !finished && firstOpen;
    if (isNext) firstOpen = false;
    const row = list.createEl("li", { cls: "lh-rp-top" + (finished ? " is-done" : isNext ? " is-next" : "") });
    const dot = row.createSpan({
      cls: "lh-rp-top-dot",
      attr: finished ? { role: "img", "aria-label": "已完成" } : { "aria-hidden": "true" },
    });
    if (finished) setIcon(dot, "check");
    else dot.setText(String(idx + 1));
    // 事情名与理由/来源在左边垂直排布，右边的操作区顶对齐固定
    const main = row.createDiv({ cls: "lh-rp-top-main" });
    main.createSpan({ cls: "lh-rp-top-text", text: t.text });
    if (t.why || t.source) {
      const sub = main.createDiv({ cls: "lh-rp-top-sub" });
      if (t.why) sub.createSpan({ cls: "lh-rp-top-why", text: t.why });
      // 来源以最轻文字紧跟理由后（无理由时单占第二行），悬停看路径
      if (t.source) tooltip(sub.createSpan({ cls: "lh-rp-src", text: linkName(t.source) }), t.source);
    }
    if (finished) return;
    // 右边只有一个圆形图标按钮，两个状态：没排（加号日历，点了排进日历）、排好（打勾日历，点了去日历那一天）。
    // 从行动、待办上的日期认，不另存：排过的再回来还是排好；后来删了变回没排，改了期跟着写新日期
    let on = scheduledOn(hit, ctx.today);
    const b = row.createEl("button", { cls: "ls-btn-icon lh-rp-top-btn", attr: { type: "button" } });
    const tip = () => (on ? `去日历看，已排 ${slashDate(on)}` : `排进日历 ${slashDate(day)} 的待排`);
    const paint = (animate: boolean) => {
      b.empty();
      const icon = b.createSpan({ cls: "lh-rp-top-ic", attr: { "aria-hidden": "true" } });
      setIcon(icon, on ? "calendar-check" : "calendar-plus");
      b.toggleClass("is-set", !!on);
      b.setAttribute("aria-label", tip());
      if (animate) pop(icon);
    };
    paint(false);
    tooltip(b, { label: tip(), cls: "", draw: (el) => el.setText(tip()) });
    let busy = false;
    b.onclick = async () => {
      if (busy) return;
      hideTooltip(b);
      if (on) return void openCalendarDay(ctx, on);
      busy = true;
      try {
        const done = await scheduleTop(ctx, t, r.week, day, reportPath, reportLink);
        if (!done) return ctx.refresh(); // 画完以后在别处做完了
        on = done.on;
        paint(true);
        const { undo } = done;
        if (undo) undoNotice(`已排进日历 ${slashDate(on)} 的待排`, async () => {
          await undo();
          on = null;
          if (b.isConnected) paint(true);
          else ctx.refresh();
        });
      } catch (e) {
        new Notice("排期失败：" + (e as Error).message);
      } finally {
        busy = false;
      }
    };
  });
}

/** 误点了能退回：通知里带「撤销」（和归档项目、删日程同一种） */
function undoNotice(text: string, undo: () => Promise<void>) {
  const message = document.createDocumentFragment();
  message.append(`${text} `);
  const btn = noticeButton(message, "撤销");
  const notice = new Notice(message, 10000);
  btn.onclick = async (e) => {
    e.stopPropagation();
    btn.disabled = true;
    try {
      await undo();
      notice.hide();
    } catch (err) {
      btn.disabled = false;
      new Notice("撤销失败：" + (err as Error).message);
    }
  };
}

/** 这件事排在哪天（对应的行动或待办上的 ⏳）；没排、或者排的那天已经过去是 null */
const scheduledOn = (hit: Top3Match | null, today: string) => (hit?.scheduled && hit.scheduled >= today ? hit.scheduled : null);

/** 下周的一件事 → 有这一条行动的项目：那一行加 ⏳（不加 🕐）；待办里已经有的，在那一条上加 ⏳；都没有：待办里加一条（链回周报）。
 *  返回排在哪天和撤销的办法；已经做完了什么都不写，返回 null */
async function scheduleTop(ctx: CardContext, item: Report["top3"][number], week: string, day: string, reportPath: string, reportLink: string): Promise<{ on: string; undo: (() => Promise<void>) | null } | null> {
  const projects = await projectService(ctx.store).load();
  const hit = matchTop3(item, week, projects, parseTodos(await ctx.store.read(TODO_PATH).catch(() => null)), reportPath);
  if (hit?.done) return null;
  // 画完以后在别处排过了：照那边的日子，不改
  const already = scheduledOn(hit, ctx.today);
  if (already) return { on: already, undo: null };
  const edit = (path: string, fn: (cur: string) => string) => ctx.store.update(path, (cur) => (cur === null ? null : fn(cur)));
  if (hit?.kind === "action") {
    const { path, raw } = hit;
    await edit(path, (cur) => setScheduled(cur, raw, day));
    return { on: day, undo: async () => void (await edit(path, (cur) => undoScheduled(cur, raw, day))) };
  }
  if (hit) {
    const after = withScheduled(hit.raw, day);
    await edit(TODO_PATH, (cur) => editLine(cur, hit.raw, () => after));
    return { on: day, undo: async () => void (await edit(TODO_PATH, (cur) => editLine(cur, after, () => hit.raw))) };
  }
  const line = `${item.text}${reportLink ? `（${reportLink}）` : ""} ⏳ ${day}`;
  await ctx.store.update(TODO_PATH, (c) => addTodo(c, line, null));
  return { on: day, undo: async () => void (await edit(TODO_PATH, (c) => removeTodo(c, line))) };
}

// ---- 最近 8 周：积压柱 + 心情折线（悬停看明细） ----
/** 计算 8 周积压与心情图：只读近 8 周与前 8 周基线所需的月份文件，不扫全部历史 */
export async function loadReportFor(store: Store, today: string): Promise<LoadReport> {
  const read = async (path: string) => store.read(path).catch(() => null);
  const [{ doing }, tableText, joinsText, logText, routineFiles, checkinFiles] = await Promise.all([
    projectService(store).load(),
    read(F.routineTable),
    read(F.routineJoins),
    read(LOAD_LOG_PATH),
    store.list(P.routineRecords),
    store.list(P.checkin),
  ]);
  const routines = parseTable(tableText ?? "").routines;
  const maxInterval = Math.max(0, ...routines.filter((r) => !r.weekdays && !r.habit).map((r) => r.interval));
  const win = loadMonthWindow(today, maxInterval);
  const priorStart = addDays(weekStart(today), -56);
  const joins = parseJoins(joinsText ?? "").joins;
  const needAllRoutineMonths = routines.some((r) => !joins.has(r.name));
  const routineFrom = needAllRoutineMonths ? "0000-00" : win.routineFrom;

  const sortedCheckins = checkinFiles.filter((n) => /^\d{4}-\d{2}\.md$/.test(n) && n.slice(0, 7) >= win.checkinFrom && n.slice(0, 7) <= win.to).sort();
  const allRoutineMonths = routineFiles.filter((n) => /^\d{4}-\d{2}\.md$/.test(n) && n.slice(0, 7) <= win.to).sort();
  const initRoutineMonths = allRoutineMonths.filter((n) => n.slice(0, 7) >= routineFrom);
  const earlierRoutineMonths = allRoutineMonths.filter((n) => n.slice(0, 7) < routineFrom);

  const [projects, checkinTexts, routineTexts] = await Promise.all([
    linkedProjects(routines, read),
    Promise.all(sortedCheckins.map(async (n) => (await read(`${P.checkin}/${n}`)) ?? "")),
    Promise.all(initRoutineMonths.map(async (n) => (await read(`${P.routineRecords}/${n}`)) ?? "")),
  ]);

  // 若有提醒在 priorStart 之前尚无记录，往前按月补读直到找到或越过加入日
  const beforePrior = new Set<string>();
  const scanBefore = (text: string) => {
    for (const [day, names] of parseMonth(text).days) {
      if (day < priorStart) for (const name of names) beforePrior.add(name);
    }
  };
  for (const t of routineTexts) scanBefore(t);
  let earliest = initRoutineMonths[0]?.slice(0, 7) ?? routineFrom;
  const needsMore = () => routines.some((r) => {
    if (r.weekdays || r.habit || beforePrior.has(r.name)) return false;
    const joined = joins.get(r.name);
    return !joined || joined.slice(0, 7) < earliest;
  });
  while (earlierRoutineMonths.length && needsMore()) {
    const prev = earlierRoutineMonths.pop()!;
    const text = (await read(`${P.routineRecords}/${prev}`)) ?? "";
    routineTexts.unshift(text);
    scanBefore(text);
    earliest = prev.slice(0, 7);
  }

  const { shown, records } = collectRoutineRecords(routines, projects, routineTexts, joinsText, today);
  return collectLoad(doing.map(({ project }) => project), checkinTexts, {
    routines: shown, records, log: logText, today,
  });
}

async function loadReport(ctx: CardContext): Promise<LoadReport> {
  return loadReportFor(ctx.store, ctx.today);
}

async function renderLoad(el: HTMLElement, ctx: CardContext) {
  const r = await loadReport(ctx);
  if (!r.hasData) return; // 有数据才出现（ADR-0007）
  const { W, H, start, end } = CHART;
  const line = parseLoadThresholds(await ctx.store.read(LOAD_LOG_PATH).catch(() => null)).cold, max = chartMax(r.series, line);
  const legend = el.createDiv({ cls: "lh-rp-legend lh-rp-chart-legend" });
  for (const [k, t] of [["is-bar", "积压（左）"], ["is-mood", "心情（右）"], ["is-line", "提醒线"], ["is-over", "超线"]] as const) {
    const sp = legend.createSpan();
    sp.createEl("i", { cls: `lh-rp-lg ${k}` });
    sp.appendText(t);
  }
  const wrap = el.createDiv({ cls: "lh-rp-weeks" });
  const NS = "http://www.w3.org/2000/svg";
  const svg = wrap.createSvg("svg", { cls: "lh-rp-load", attr: { viewBox: `0 0 ${W} ${H}`, width: "100%", role: "img" } });
  labelSvg(svg, "最近 8 周的积压与平均心情，积压超过提醒线的周已标色");
  // 图随卡片宽度缩放，字不跟着变：按实际宽度换算，坐标轴文字画出来始终是密集区字号 11px
  const fit = new ResizeObserver(() => {
    if (!svg.isConnected) return fit.disconnect();
    if (svg.clientWidth) svg.style.setProperty("--lbl", `${(11 * W) / svg.clientWidth}px`);
  });
  fit.observe(svg);
  const add = (tag: string, attrs: Record<string, string | number>, cls?: string, text?: string) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    if (cls) n.setAttribute("class", cls);
    if (text !== undefined) n.textContent = text;
    svg.appendChild(n);
    return n;
  };
  for (let n = 0; n <= max; n += max / 4) add("text", { x: 16, y: backlogY(n, max) + 3, "text-anchor": "end" }, "lh-rp-load-lbl", String(Math.round(n)));
  for (const n of [1, 2, 3, 4, 5]) add("text", { x: 302, y: moodY(n) + 3 }, "lh-rp-load-lbl", String(n));
  add("path", { d: `M${start} 20V${CHART.base}H${end}V20` }, "lh-rp-load-axis");
  r.series.forEach((w, i) => {
    if (!w.recorded) return;
    const y = backlogY(w.backlog, max);
    add("rect", { x: weekX(i) - 8, y, width: 16, height: Math.max(CHART.base - y, 1) }, "lh-rp-load-bar" + (overLine(w, line) ? " is-over" : ""));
  });
  add("line", { x1: start, y1: backlogY(line, max), x2: end, y2: backlogY(line, max) }, "lh-rp-load-line");
  for (const g of moodSegments(r.series)) add("polyline", { points: g.join(" ") }, "lh-rp-load-mood");
  r.series.forEach((w, i) => { if (w.mood !== null) add("circle", { cx: weekX(i), cy: moodY(w.mood), r: 2 }, "lh-rp-load-dot"); });
  r.series.forEach((w, i) => add("text", { x: weekX(i), y: 113, "text-anchor": "middle" }, "lh-rp-load-lbl", short(w.week)));
  // 每周一个透明的点击区：悬浮 / 聚焦显示说明，点击打开那周的周报
  r.series.forEach((w, i) => {
    const file = ctx.app.vault.getAbstractFileByPath(reportPath(w.week));
    const lines = weekTip(w);
    const barTop = w.recorded ? backlogY(w.backlog, max) : CHART.base;
    const hit = wrap.createEl("button", { cls: "lh-rp-week-hit", attr: { "aria-label": `${short(w.week)} 周报`, style: `left:${((weekX(i) - 8) / W) * 100}%;width:${(16 / W) * 100}%;top:${barTop / H * 100}%;height:${Math.max(CHART.base - barTop, 6) / H * 100}%` } });
    if (file instanceof TFile) {
      lines.push("点击查看本周周报");
      hit.onclick = () => openFile(ctx.app, file, false);
    } else hit.setAttribute("aria-disabled", "true");
    tooltip(hit, lines.join("\n"));
  });
  if (r.triggered) el.createDiv({ cls: "lh-meta", text: loadNote(r) });
}

const watches = (p: string) =>
  isProjectFile(p) || p === TODO_PATH || under(p, P.review) || under(p, P.routines) || under(p, P.checkin) || under(p, P.flows);

export const week: HomeModule = {
  id: "week",
  cards: [
    { id: "report-entry", column: "report-entry", order: 1, watches, render: renderEntry },
    { id: "report-plans", column: "report-plans", order: 5, watches, render: renderPlans },
    { id: "report-learned", column: "report-learned", order: 5, watches, render: renderLearned },
    { id: "report-adjust", column: "report-adjust", order: 5, watches, render: renderAdjust },
    { id: "report-top3", column: "report-top3", order: 5, watches, render: renderTop3 },
    { id: "report-load", column: "report-load", order: 5, watches, render: renderLoad },
  ],
};
