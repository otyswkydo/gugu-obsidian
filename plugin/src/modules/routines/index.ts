import { saveWith } from "../../ui/busy";
import { openFile } from "../../ui/open";
import { disclosure } from "../../ui/disclosure";
import { snapList } from "../../ui/snapWindow";
import { tooltip } from "../../ui/tooltip";
import { rovingGroup } from "../../ui/focus";
// 例行模块的主页卡片：今天 · 习惯（要坚持的，每条一行：今天打卡、本周周一到周日七格（已过的日子能补打卡）、连续天数）、今天 · 提醒（到期才出现的日常事）。
import type { CardContext, HomeModule } from "../../cards";
import { routineService as svc, stateFor, type RoutineState } from "./service";
import { applyDone, habitStat, streakText, isSample } from "./engine";
import { emptyState } from "../../ui/info";
import { cadenceLabel } from "./table";
import { RoutineEditor } from "./editor";
import { checkRow, checkboxState } from "../../ui/check";
import { HOLD, settler } from "../../ui/settle";
import { snapWindow } from "../../ui/snapWindow";
import { type TAbstractFile } from "obsidian";
import { P } from "../../paths";
import { TODO_PATH } from "../todo/todofile";
import { todayLists } from "../../todayLists";
import { isProjectFile } from "../projects/projfile";
import { weekday, cnDate } from "../../day";

const watches = (path: string) => path.startsWith(P.routines + "/");

function showProblems(el: HTMLElement, st: RoutineState) {
  if (st.error) {
    el.createDiv({ cls: "lh-error", text: "⚠️ " + st.error });
    return true;
  }
  if (st.warnings.length) {
    const w = el.createDiv({ cls: "lh-warnings" });
    // 格式问题全收起，只露一行按钮（用户定：问题长时不占地方）
    disclosure(w, st.warnings.length, (inner) => { for (const t of st.warnings) inner.createDiv({ text: t }); }, { label: `例行表有 ${st.warnings.length} 处写错`, fit: false });
  }
  return false;
}

let showNotDue = false;

/** 提醒挂的项目：名字后面一个小标签（窄的时候跟着换行，不把名字挤成一条），点开项目文件 */
function projectTag(row: HTMLElement, ctx: CardContext, project: string) {
  row.addClass("lh-project-routine");
  const tag = (row.querySelector<HTMLElement>(".lh-item-label") ?? row).createEl("span", { cls: "ls-tag ls-tag-outline lh-routine-project", text: project });
  const file = ctx.app.vault.getFileByPath(`${P.projects}/${project}/项目.md`);
  if (!file) return;
  tag.addClass("is-link");
  tag.setAttr("role", "link");
  tag.setAttr("tabindex", "0");
  const open = (event: Event) => { event.stopPropagation(); openFile(ctx.app, file); };
  tag.onclick = open;
  tag.onkeydown = (event: KeyboardEvent) => { if (event.key === "Enter" || event.key === " ") open(event); };
}

function renderToday(el: HTMLElement, ctx: CardContext, st: RoutineState, slotTimes: Map<string, string>, shown: Set<string>) {
  el.empty();
  if (showProblems(el, st)) return;
  editPencil(ctx, "reminder");
  const s = svc(ctx.store);
  const habits = new Set(st.routines.filter((r) => r.habit).map((r) => r.name));
  const empty = emptyState(el, "今天没有提醒", { art: "bell", action: { label: "加提醒", run: (btn) => openEditor(ctx, "reminder", btn) } }); // 和待办卡同一种；到期的都勾完了也显示
  // 到期的放进会吸附的小窗（ui/snapWindow.ts）：没勾的在前、勾掉的在后，都按原来的顺序；勾完停 1.5 秒再排到后面（ui/settle.ts）
  const win = snapWindow(el, "reminders", 180);
  const list = win.content.createDiv({ cls: "lh-list" });
  const doneBox = win.content.createDiv({ cls: "lh-list" });
  const update = () => {
    const open = list.querySelectorAll(".lh-item").length;
    empty.toggleClass("is-hidden", open > 0);
    empty.toggleClass("is-line", !!doneBox.childElementCount);
    list.toggleClass("is-hidden", !open);
    win.fit();
  };
  const settle = settler(el, { open: list, done: doneBox, hold: HOLD, before: win.freeze, after: update });
  const routineByName = new Map(st.routines.map((r) => [r.name, r]));
  // 按到期先后排（engine.todayItems 已排好）；有常用时间的行首带时间
  const timeOf = (name: string) => routineByName.get(name)?.time ?? slotTimes.get(name);
  // 带时间、已经在今天日程里的提醒不再列（todayLists 去重）
  const items = st.items.filter((i) => !habits.has(i.name) && shown.has(i.name)).map((i) => ({ ...i, project: routineByName.get(i.name)?.project }));
  const labelOf = (name: string) => {
    // 提醒不显示图标（只有习惯用 emoji）
    return timeOf(name) ? `${timeOf(name)} ${name}` : name;
  };
  const notDue = s.notDue().filter((r) => !r.habit);
  // 没到期的收在下面的折叠「之后的提醒 N 条」（展开后在吸附小窗里），勾了原地划掉
  let other: HTMLElement | null = null;
  if (notDue.length) {
    const inner = disclosure(el, notDue.length, () => {}, { fit: false, open: showNotDue, onToggle: (open) => { showNotDue = open; }, label: `之后的提醒 ${notDue.length} 条` }).inner;
    other = snapWindow(inner, "reminders-other", 180).content.createDiv({ cls: "lh-list" }); // 展开后也放进吸附小窗
  }
  const add = (name: string, done: boolean, order: number, extra?: string, project?: string) => {
    const isToday = order < items.length;
    const row = checkRow(isToday ? (done ? doneBox : list) : other!, labelOf(name), done, async (d) => {
      await s.setDone(name, ctx.today, d, ctx.today);
      if (isToday) settle(row, d);
    }, extra);
    row.dataset.order = String(order);
    if (project) projectTag(row, ctx, project);
  };
  items.forEach((it, i) => add(it.name, it.done, i, it.done ? undefined : it.missed > 0 ? `漏做 ${it.missed} 次` : it.since ? `上次 ${it.since} 天前` : undefined, it.project));
  notDue.forEach((r, i) => add(r.name, false, items.length + i, cadenceLabel(r), r.project));
  update();
}

/** 卡片右上角的铅笔：只编辑这一种（习惯 / 提醒） */
function openEditor(ctx: CardContext, kind: "habit" | "reminder", trigger: HTMLElement) {
  new RoutineEditor(
      ctx.app,
      svc(ctx.store),
      ctx.today,
      () => {
        ctx.refresh("routines-habits");
        ctx.refresh("routines-today");
      },
      kind,
    ).open(trigger);
}
function editPencil(ctx: CardContext, kind: "habit" | "reminder") {
  const text = kind === "habit" ? "编辑习惯" : "编辑提醒";
  ctx.action("pencil", text, (btn) => openEditor(ctx, kind, btn));
  ctx.headerSlot((bar) => {
    const edit = bar.querySelector(`button[aria-label="${text}"]`);
    if (edit) tooltip(edit, text);
  });
}

/** 今天 · 习惯：每条一行（参考 Loop Habit Tracker）：大圆圈打卡今天、名字、本周七格（今天和以前的能点）、连续 2 天起写「连续 N 天」。
 *  不管到没到期都在，今天做了就亮。 */
function renderHabits(el: HTMLElement, ctx: CardContext, st: RoutineState) {
  el.empty();
  if (st.error) return;
  const habits = st.routines.filter((r) => r.habit);
  let kpiEl: HTMLElement | null = null;
  const syncKpi = () => {
    if (!kpiEl) return;
    kpiEl.empty();
    if (!habits.length) return;
    const done = habits.filter((r) => habitStat(r, st.records.get(r.name), ctx.today).doneToday).length;
    kpiEl.createEl("strong", { text: String(done) });
    kpiEl.appendText(`/${habits.length}`);
  };
  ctx.headerSlot((bar) => {
    kpiEl = bar.createSpan({ cls: "lh-habit-kpi" });
    syncKpi();
  });
  editPencil(ctx, "habit");
  if (!habits.length) {
    el.createDiv({ cls: "lh-empty lh-habits-empty", text: "还没有习惯" }); // 新建用右上的铅笔
    return;
  }
  const top = el.createDiv({ cls: "lh-habits-top" });
  top.createSpan({ cls: "lh-status-label", text: "习惯" });
  const head = top.createDiv({ cls: "lh-habit-days is-head", attr: { "aria-hidden": "true" } });
  for (const d of habitStat(habits[0], undefined, ctx.today).days) head.createSpan({ cls: "lh-habit-day" + (d.today ? " is-today" : ""), text: d.label });
  const s = svc(ctx.store);
  // 习惯放进吸附小窗，先露 3 个（capRows 不再另收一层）
  const list = el.createDiv({ cls: "lh-habits lh-cap-skip" });
  const renderHabit = (parent: HTMLElement, r: (typeof habits)[number]) => {
    const row = parent.createDiv({ cls: "lh-habit" });
    /** 打勾 / 取消某一天：左边的圆和今天那一格是同一件事；本周已过的格子点了补打卡 / 取消（照 Loop、Habitify 直接点格子） */
    const toggle = (from: HTMLButtonElement, day: string, done: boolean) => {
      // saveWith 一开始就禁用按钮，焦点会掉到 body：先记下是不是键盘焦点在它上面
      const focused = from === document.activeElement;
      return saveWith(from, async () => {
        await s.setDone(r.name, day, done, ctx.today);
        // 这张卡手上的状态可能比服务里的旧（提醒卡后读了一次）：自己也改一下，马上重画
        if (st !== s.current) applyDone(st.records, r.name, day, done, ctx.today);
        paint();
        syncKpi();
        if (day === ctx.today) ctx.refresh("today-time"); // 写了几点的习惯也在今天的日程里
        if (day === ctx.today) row.querySelector(".lh-habit-check")?.addClass(done ? "lh-pop" : "lh-unpop");
        if (focused) row.querySelector<HTMLElement>(from.hasClass("lh-habit-check") ? ".lh-habit-check" : `[data-day="${day}"]`)?.focus();
      });
    };
    const paint = () => {
      const h = habitStat(r, st.records.get(r.name), ctx.today);
      row.empty();
      row.toggleClass("is-done", h.doneToday);
      const btn = row.createEl("button", { cls: "ls-check is-habit lh-habit-check", attr: { type: "button", role: "checkbox", "aria-label": r.name } });
      checkboxState(btn, h.doneToday);
      if (r.icon) btn.setText(r.icon); // 没设图标就是一个纯色圆块，不塞名字的第一个字
      btn.onclick = () => toggle(btn, ctx.today, !h.doneToday);
      const name = row.createDiv({ cls: "lh-habit-name" });
      name.createSpan({ cls: "lh-habit-name-text", text: r.name });
      if (isSample(r, st.records.get(r.name))) name.createSpan({ cls: "ls-tag lh-habit-sample", text: "示例" });
      const days = row.createDiv({ cls: "lh-habit-days" });
      for (const d of h.days) {
        const cls = "lh-habit-day" + (d.done ? " is-on" : "") + (d.today ? " is-today" : "") + (d.future ? " is-future" : "");
        // 以后的日子不能点：只画一个点，不进 Tab 顺序
        if (d.future) {
          days.createSpan({ cls, attr: { "aria-hidden": "true" } }).createSpan({ cls: "lh-habit-dot" });
          continue;
        }
        const cell = days.createEl("button", { cls, attr: { type: "button", role: "checkbox", "aria-label": `${weekday(d.day)} ${r.name}`, "data-day": d.day } });
        checkboxState(cell, d.done);
        cell.createSpan({ cls: "lh-habit-dot" });
        tooltip(cell, `${cnDate(d.day)} ${weekday(d.day)}\n${d.done ? "已完成，点一下取消" : d.today ? "点一下打卡" : "没做，点一下补打卡"}`);
        cell.onclick = () => toggle(cell, d.day, !d.done);
      }
      // 七格整行只占一个 Tab 停靠点，左右键在格子间移动（W3C APG roving tabindex，同分段条）
      rovingGroup(days, { selector: "button.lh-habit-day", isActive: (el) => el.hasClass("is-today") });
      row.createDiv({ cls: "lh-meta lh-habit-streak", text: streakText(h.streak) });
    };
    paint();
  };
  snapList(list, habits, renderHabit, { key: "habits" });
}

export const routines: HomeModule = {
  id: "routines",
  onload(plugin, store) {
    // 日历切天切周读缓存的例行状态（stateFor），例行文件或项目文件（挂项目的例行跟着状态显示）一变就作废
    const affects = (path: string) => watches(path) || isProjectFile(path);
    const forget = (file: TAbstractFile, old?: string) => {
      if (affects(file.path) || (old && affects(old))) svc(store).forget();
    };
    const { vault } = plugin.app;
    plugin.registerEvent(vault.on("create", (f) => forget(f)));
    plugin.registerEvent(vault.on("modify", (f) => forget(f)));
    plugin.registerEvent(vault.on("delete", (f) => forget(f)));
    plugin.registerEvent(vault.on("rename", forget));
  },
  cards: [
    {
      id: "routines-habits",
      column: "hero",
      order: 25,
      watches,
      async render(el, ctx) {
        renderHabits(el, ctx, await stateFor(ctx, false));
      },
    },
    {
      id: "routines-today",
      column: "reminders",
      order: 10,
      watches: (path: string) => watches(path) || path === TODO_PATH || isProjectFile(path), // 临时待办被勾了、项目行动排进日程（去重）、项目状态变了（挂项目的提醒跟着显示 / 隐藏），例行也要刷新
      async render(el, ctx) {
        const st = await stateFor(ctx, false);
        const lists = await todayLists(ctx).catch(() => null);
        const slots = st.error ? [] : (lists?.slots ?? await svc(ctx.store).slotsOn(ctx.today));
        const shown = new Set(lists?.reminders ?? st.items.map((i) => i.name));
        renderToday(el, ctx, st, new Map(slots.filter((t) => t.block.start).map((t) => [t.fromRoutine!, t.block.start!])), shown);
      },
    },
  ],
};
