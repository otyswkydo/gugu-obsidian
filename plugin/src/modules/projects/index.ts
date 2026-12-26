import { segSlide, swapContent } from "../../ui/segSlide";
import { openPath } from "../../ui/open";
import { showTooltip, tooltip } from "../../ui/tooltip";
import { popup } from "../../ui/popup";
// 项目在主页上的卡片：
//   首页「今天 · 项目」和工作台「在做」用同一张项目卡（projectCard）：宽屏 3 列、平板 2、手机 1；颜色条、名字、逾期、记一笔、
//         当前阶段和进度、行动小窗（一次翻一条、窗高放 2–3 条）、「12/5 截止」；有逾期 →「重排逾期」；全勾完 →「规划下一阶段」。
//         今天页按排的时间先后排，别的卡已经列出的行动不重复。
//   路线图：横轴月份，每个项目一行，阶段色块（短名，悬停看全名、起止、进度），今天一条竖线（目标不画，见 roadmap.ts）
import { Notice, setIcon } from "obsidian";
import type { CardContext, HomeModule } from "../../cards";
import { checkRow } from "../../ui/check";
import { HOLD, settler } from "../../ui/settle";
import { snapWindow } from "../../ui/snapWindow";
import { progressBar } from "../../ui/progress";
import { vaultBase } from "../../desktopCommand";
import { projectHandoff } from "../../ai/handoff";
import { openCopyPreview } from "../../ui/copyPreview";
import { slashDate } from "../../day";
import { colorOf, currentStage, projectProgress, queueSummary, stageLine, stageSummary, isOverdue, isArchivedProjectFile, isProjectFile, isProjectPath, overdueActions, projectAiParam, shortName, type Action, type Project, dueShort } from "./projfile";
import { checkProjectAction, finishProject, projectService } from "./actionUi";
import { roadmap } from "./roadmap";
import { leave, stay } from "../../ui/leave";
import { drawTimeline, todayButton } from "./timelineUi";
import { aiButton } from "../../ui/aiButton";
import { TODO_PATH } from "../todo/todofile";
import { newProjectButton } from "./newUi";
import { fixedQuestionCount } from "./planAsk";
import { planProject } from "./planUi";
import { stepIndex } from "../onboarding/copy";
import { nextStep, openStartWizard } from "../onboarding/wizard";
import { startProjectWithSwap } from "./startAction";
import { CAP } from "./service";
import { F, P } from "../../paths";

const watches = (p: string) => isProjectPath(p) || isArchivedProjectFile(p) || p === F.queue;
let roadmapAll = false;
/** 截止日小标签（照 shadcn/ui Badge：只有一种尺寸，变体只换颜色）：带 alarm-clock 图标（Lucide 图标，不算 emoji）；
 *  没逾期是灰底灰字，逾期换成红色语义。「逾期」和「12/5 截止」是同一种标签，字号、高度、内边距、图标一样 */
/** 「逾期」小标签：日期不写 */
function lateTag(parent: HTMLElement, cls: string) {
  return dueTag(parent, cls, "逾期", true);
}
function dueTag(parent: HTMLElement, cls: string, text: string, late: boolean) {
  const el = parent.createSpan({ cls: cls + (late ? " is-late lh-tag-late ls-tag ls-tag-alert" : " ls-tag"), attr: late ? { "aria-label": `已逾期 ${text}` } : {} });
  setIcon(el.createSpan({ cls: "lh-tag-icon" }), "alarm-clock");
  el.createSpan({ text });
  return el;
}

const state = (ctx: CardContext) => projectService(ctx.store).load();

/** 在做的项目（和项目卡同一来源）：路径 + 卡上的短名；记一笔的去向圆圈用 */
export async function doingProjects(ctx: CardContext): Promise<{ id: string; label: string }[]> {
  return (await state(ctx)).doing.map((d) => ({ id: d.path, label: shortName(d.project.title) }));
}

/** 阶段：「搭首页」+ 一排点（做完 / 现在 / 以后）；鼠标停在点上（手机上点一下）看那一段的名字和月份 */
/** 当前阶段不是第一段：前面的阶段做完了（自动 ✓），后面这段还没写行动 */
const rolled = (p: Project) => p.stages.some((s) => s.done);
const span = (st: { from: string; to: string }) => `${st.from}～${st.to}`;
function phaseLine(parent: HTMLElement, p: Project, cls = "") {
  const sum = stageSummary(p);
  const wrap = parent.createDiv({ cls: "lh-phase " + cls });
  if (!sum) return wrap;
  wrap.createSpan({ cls: "lh-phase-name", text: sum.name });
  const dots = wrap.createDiv({ cls: "lh-phase-dots" });
  p.stages.forEach((st, j) => {
    const state = sum.dots[j];
    const tip = [`第 ${j + 1} 段　${st.name}`, span(st), state === "done" ? "已完成" : state === "now" ? "进行中" : ""].filter(Boolean).join("\n");
    const d = dots.createSpan({ cls: `lh-phase-dot is-${state}`, attr: { "aria-label": tip, tabindex: "0" } });
    tooltip(d, tip);
    d.onclick = (e) => { e.stopPropagation(); showTooltip(d, tip); };
  });
  return wrap;
}

/** 首页「今天 · 项目」：和工作台「在做」同一张项目卡、同一个顺序、同样的行（不和日程去重） */
async function steps(el: HTMLElement, ctx: CardContext) {
  const st = await state(ctx);
  if (!st.doing.length) return; // 卡片空着：显示区块的「没有在做的项目」
  const grid = projectGrid(el, st.doing.length);
  for (const { path, project } of st.doing) projectCard(grid, ctx, path, project);
}

/** 今天、工作台共用的项目卡：颜色条、名字（点了直接打开 项目.md）、逾期标签、「记一笔」；流程步骤小标签；
 *  项目进度（整个项目的百分比，和周报、方向页同一个数）；当前阶段名 + 每段一个点 +「本段 x/y」；行动放进会吸附的小窗：没勾的在前（排了今天几点的带时间，有截止写「12/5 截止」，逾期标红），
 *  这一阶段勾掉的在后；按阶段状态给规划按钮；有逾期 → 卡底「重排逾期」。卡片上不放任何表情符号。
 */
function projectCard(parent: HTMLElement, ctx: CardContext, path: string, p: Project) {
  const card = parent.createDiv({ cls: "lh-proj" });
  card.style.setProperty("--lh-proj", `var(--lh-c-${colorOf(p)}, var(--lh-accent))`);
  const head = card.createDiv({ cls: "lh-proj-head" });
  head.createSpan({ cls: "ls-cat-dot lh-proj-dot", attr: { "aria-hidden": "true" } });
  const title = head.createEl("button", { cls: "lh-tile-title lh-link-text", text: p.title, attr: { type: "button", "aria-label": `打开项目文件：${p.title}` } });
  title.onclick = () => openPath(ctx.app, path);
  const late = overdueActions(p, ctx.today);
  // 记一笔：打开侧栏同一个弹窗，去向自动选好这个项目；保存后追加进项目的 日志.md
  const note = head.createEl("button", { cls: "ls-btn-text lh-proj-log", attr: { type: "button", "aria-label": `给「${p.title}」记一笔` } });
  setIcon(note.createSpan(), "pencil-line");
  note.createSpan({ text: "记一笔" });
  note.onclick = () => ctx.capture(path);
  // ⋯：按记录调整计划、复制给 AI（只说库在哪、先读哪几个文件）
  const more = head.createEl("button", { cls: "ls-btn-icon lh-proj-more", attr: { type: "button", "aria-label": `「${p.title}」的更多操作`, "aria-haspopup": "dialog" } });
  setIcon(more, "ellipsis");
  more.onclick = () => popup(more, "lh-oq-pop", "更多", (el, close) => {
    const adjust = el.createEl("button", { cls: "ls-btn-text", text: "按记录调整计划", attr: { type: "button" } });
    tooltip(adjust, "按项目日志更新行动，改阶段或日期先问你");
    adjust.onclick = () => { close(); void ctx.ai("调整计划", projectAiParam(path, p)); };
    const finish = el.createEl("button", { cls: "ls-btn-text", text: "办完了", attr: { type: "button" } });
    tooltip(finish, "没勾的行动不用管，直接完成并归档，可以撤销");
    const end = async (status: "完成" | "放弃") => {
      close(false);
      await leave(card); // 先播离开动画再改文件；没改成就放回来
      try { await finishProject(ctx, path, status); }
      catch (e) { stay(card); new Notice("没改成：" + (e as Error).message); }
    };
    finish.onclick = () => void end("完成");
    const drop = el.createEl("button", { cls: "ls-btn-text", text: "放弃", attr: { type: "button" } });
    tooltip(drop, "不做了，移进归档，可以撤销");
    drop.onclick = () => void end("放弃");
    const copy = el.createEl("button", { cls: "ls-btn-text", text: "复制给 AI", attr: { type: "button" } });
    copy.onclick = () => {
      close(false);
      openCopyPreview(more, { title: "复制给 AI", text: projectHandoff(path, p.title, vaultBase(ctx.app)), notice: "已复制，贴给 AI 就能接着做这个项目", alignEnd: true });
    };
  }, { alignEnd: true });
  // 阶段标题写得不对（日期只写到月）：提示用户去改，不叫 AI 重写
  p.badStages.forEach((m) => card.createDiv({ cls: "lh-meta lh-proj-bad", text: m }));
  const plan = (label: string, action: string, cta = false) => {
    if (p.badStages.length) return;
    const hints: Record<string, string> = { "写下一步": "为项目当前阶段写出行动", "规划下一阶段": "按项目进度规划下一阶段" };
    aiButton(card, label, hints[action] ?? "按项目现状规划下一步", () => ctx.ai(action, projectAiParam(path, p)), { className: (cta ? "ls-btn-primary" : "ls-btn-text") + " lh-proj-plan" });
  };
  const stage = currentStage(p);
  if (!stage) {
    // 阶段都 ✓ 了 = 项目已完成（旧文件仍可能是在做）；一个阶段都没有才是还没规划
    if (p.stages.length) { card.createDiv({ cls: "lh-meta lh-proj-finished", text: "项目已完成" }); return; }
    if (!p.badStages.length) card.createEl("button", { cls: "ls-btn-text lh-proj-plan", text: "规划项目", attr: { type: "button" } }).onclick = () => void planProject(ctx, path, p.title);
    return;
  }
  const total = stage.actions.length;
  const doneCount = stage.actions.filter((a) => a.done).length;
  const pct = projectProgress(p);
  if (pct !== null) {
    const kpi = card.createDiv({ cls: "lh-proj-kpi" });
    const num = kpi.createDiv({ cls: "lh-proj-pct" });
    num.appendText(String(pct));
    num.createSpan({ text: "%" });
    progressBar(kpi, pct, { cls: "lh-proj-prog", label: `${p.title} ${pct}%` });
  }
  const line = card.createDiv({ cls: "lh-proj-stage" });
  phaseLine(line, p);
  // 前一阶段做完自动 ✓ 后，这一阶段还没写行动（滚动规划）：按钮调「规划下一阶段」
  if (!total) return rolled(p) ? plan("规划本阶段", "规划下一阶段", true) : plan("写这一阶段的行动", "写下一步", true);
  line.createSpan({ cls: "lh-meta lh-proj-count", text: stageLine(doneCount, total) });
  if (late.length) lateTag(line, "lh-proj-due");
  const row = (parent: HTMLElement, a: Action) => {
    const at = a.block.date === ctx.today && a.block.start ? `${a.block.start} ` : "";
    const r = checkRow(parent, at + a.text, a.done, async (done) => {
      await checkProjectAction(ctx, path, a.raw, done);
      settle(r, done);
    }, !a.done && !a.due && !at && a.scheduled ? slashDate(a.scheduled) : ""); // 计划哪天做；写了几点或截止的不重复
    r.dataset.order = String(stage.actions.indexOf(a));
    if (a.due && !a.done) {
      const label = r.querySelector(".lh-item-label") ?? r;
      dueTag(label as HTMLElement, "lh-due", `${dueShort(a.due)} 截止`, isOverdue(a.due, ctx.today));
    }
  };
  // 行动放进会吸附的小窗（ui/snapWindow.ts）：没勾的在前、勾掉的在后，都按原来的顺序；
  // 勾完停 1.5 秒（误触来得及取消）再滑到最后，取消勾的回到原位（ui/settle.ts）
  const win = snapWindow(card, path, 220);
  const list = win.content.createDiv({ cls: "lh-list lh-proj-acts" });
  const doneBox = win.content.createDiv({ cls: "lh-list lh-proj-done" });
  const settle = settler(card, { open: list, done: doneBox, hold: HOLD, before: win.freeze, after: win.fit });
  stage.actions.forEach((a) => row(a.done ? doneBox : list, a));
  if (!stage.actions.some((a) => !a.done)) plan("规划下一阶段", "规划下一阶段", true);
  if (late.length) {
    aiButton(card.createDiv({ cls: "lh-btns lh-proj-foot" }), "重排逾期", "先减范围，再调日期", () => ctx.ai("重排逾期", projectAiParam(`${path}；逾期的行动：${late.map((a) => `「${a.text}」（截止 ${a.due}）`).join("、")}`, p)), { className: "ls-btn lh-proj-replan" }).setAttr("aria-label", "重排逾期");
  }
}

/** 项目卡的格子：宽屏一行最多 3 张，按张数平分 */
function projectGrid(el: HTMLElement, count: number) {
  const grid = el.createDiv({ cls: "lh-proj-grid" });
  const n = Math.max(1, count);
  grid.style.setProperty("--n", String(Math.min(CAP, n)));
  grid.style.setProperty("--n2", String(Math.min(2, n)));
  return grid;
}

async function projects(el: HTMLElement, ctx: CardContext) {
  if (!ctx.store.allPaths().some(isProjectFile)) {
    const empty = el.createDiv({ cls: "lh-work-start ls-card-soft ls-empty lh-empty-state" });
    empty.createDiv({ cls: "lh-empty-line", text: "还没有项目" });
    // 第一个项目那步过了（做过、跳过，或项目后来删了）：开始弹窗里建不出新项目，直接给「＋ 新项目」
    const next = await nextStep(ctx);
    if (!next || stepIndex(next) > stepIndex("quick")) return void newProjectButton(empty.createDiv({ cls: "lh-work-start-btns" }), ctx);
    // 和今天页开始卡同一个动作：打开开始弹窗，落在下一步没做的（没登录 AI 先停在第 1 步）
    const b = empty.createDiv({ cls: "lh-work-start-btns" }).createEl("button", { cls: "ls-btn-primary", text: "开始", attr: { type: "button" } });
    b.onclick = () => void openStartWizard(ctx, undefined, b);
    return;
  }
  const st = await state(ctx);
  ctx.badge(`${st.doing.length}/${CAP}`);
  const grid = projectGrid(el, st.doing.length);
  for (const { path, project } of st.doing) projectCard(grid, ctx, path, project);
  // later 已按 排队.md 的顺序排好：取第一件能直接开始的，没有就取第一件去规划（暂停的不提）
  const next = st.later.find((x) => canStart(x.project)) ?? st.later.find((x) => x.project.status === "想做");
  if (st.doing.length < CAP && next) {
    const b = el.createEl("button", { cls: "ls-btn-text lh-hint-line", text: `有空名额，${laterVerb(next.project)}「${next.project.title}」` });
    b.onclick = () => laterAction(ctx, next.path, next.project, b);
  }
  // 新项目先是「想做」，写完计划排队，用户确认后才进在做；名额满了 AI 会问替换还是排队。
  // 放在「在做 3/3」那一行右边：手机上不用滑过三张卡
  ctx.headerSlot((bar) => newProjectButton(bar, ctx));
}

/** 想做和排队每行的按钮：排队（都已写完计划）=「开始做」（插件直接改在做），想做 =「规划」（先答插件写的规划询问） */
const canStart = (p: Project) => p.status === "排队";
const laterVerb = (p: Project) => (canStart(p) ? "开始做" : "规划");
async function laterAction(ctx: CardContext, path: string, p: Project, trigger?: HTMLElement) {
  if (!canStart(p)) return planProject(ctx, path, p.title);
  await startProjectWithSwap(
    {
      app: ctx.app,
      store: ctx.store,
      refresh: () => {
        for (const id of ["projects", "queue", "project-steps", "roadmap", "vision", "onboarding"]) ctx.refresh(id);
      },
    },
    path,
    p.title,
    trigger,
  );
}

/** 想做和排队：自己一张卡片（按 整理/23 项目/排队.md 的顺序），点了打开 */
async function queueCard(el: HTMLElement, ctx: CardContext) {
  const st = await state(ctx);
  // 不放总数徽标：下面「排队 N · 想做 N」已经写了（不重复说明）
  if (!st.later.length) return;
  el.createDiv({ cls: "lh-meta lh-later-sum", text: queueSummary(st.later) });
  const list = el.createDiv({ cls: "lh-later" });
  const count = await fixedQuestionCount(ctx.store, false);
  for (const { path, project } of st.later) {
    const row = list.createDiv({ cls: "lh-later-row lh-link-text" });
    row.style.setProperty("--lh-proj", `var(--lh-c-${colorOf(project)}, var(--lh-accent))`);
    row.createSpan({ cls: "lh-later-dot" });
    row.createSpan({ text: project.title });
    row.createSpan({ cls: "lh-pill ls-tag", text: project.status ?? "" });
    row.onclick = () => openPath(ctx.app, path);
    if (project.status === "暂停") continue; // 只带「暂停」标记，点行打开项目
    if (canStart(project)) {
      const b = row.createEl("button", { cls: "ls-btn-text lh-later-act", text: "开始做", attr: { type: "button" } });
      b.onclick = (e) => { e.stopPropagation(); void laterAction(ctx, path, project, b); };
    } else {
      const b = row.createEl("button", { cls: "ls-btn-text lh-later-act", text: "规划", attr: { type: "button" } });
      tooltip(b, `先答 ${count} 道题，再由 AI 写阶段和第一步`);
      b.onclick = (e) => { e.stopPropagation(); void planProject(ctx, path, project.title); };
    }
  }
}

async function roadmapCard(el: HTMLElement, ctx: CardContext) {
  const st = await state(ctx);
  const all = [...st.doing, ...st.later, ...st.done];
  if (!all.length) return;
  const bar = el.createDiv({ cls: "lh-rm-toggle lh-seg", attr: { role: "tablist", "aria-label": "路线图范围" } });
  const body = el.createDiv({ cls: "lh-rm-body" });
  let toToday = () => {};
  const draw = () => {
    body.empty();
    const items = roadmapAll ? all : st.doing;
    if (!items.length) return void body.createDiv({ cls: "lh-meta", text: "没有在做的项目" });
    toToday = drawTimeline(body, roadmap(items, ctx.today), { name: "路线图时间轴", open: (path) => openPath(ctx.app, path), scrollTo: "today", names: true }).toToday;
  };
  // 「只看在做 / 全部」原地换：滑块滑过去，时间轴高度顺滑变（不重画整张卡）
  const btns: HTMLButtonElement[] = [];
  for (const [label, v] of [["只看在做", false], ["全部", true]] as const) {
    const on = roadmapAll === v;
    const b = bar.createEl("button", { text: label, cls: on ? "is-on" : "", attr: { type: "button", role: "tab", "aria-selected": String(on) } });
    btns.push(b);
    b.onclick = () => {
      if (roadmapAll === v) return;
      const dir = v ? 1 : -1; // 「全部」在右边
      roadmapAll = v;
      btns.forEach((x) => {
        x.toggleClass("is-on", x === b);
        x.setAttribute?.("aria-selected", String(x === b));
      });
      place();
      swapContent(body, draw, dir);
    };
  }
  const place = segSlide(bar);
  draw();
  todayButton(ctx, () => toToday());
}

export const projectsModule: HomeModule = {
  id: "projects",
  cards: [
    { id: "project-steps", column: "doing-today", order: 5, watches: (p) => watches(p) || p === TODO_PATH || p.startsWith(`${P.routines}/`), render: steps },
    { id: "projects", column: "doing", order: 10, watches, render: projects },
    { id: "roadmap", column: "roadmap", order: 10, watches, render: roadmapCard },
    { id: "queue", column: "queue", order: 10, watches, render: queueCard },
  ],
};
