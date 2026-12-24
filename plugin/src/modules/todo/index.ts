import { emptyState } from "../../ui/info";
import { slashDate } from "../../day";
import { disclosure } from "../../ui/disclosure";
// 待办：首页「今天」里一次性的事。标题行的小铅笔弹窗加一条，可以带备注（最后写「明天」「周五」「11/20」就是 📅，参考 Todoist），
// 下面是现在要做的（过期的标红，放在会吸附的小窗里，勾掉的排在后面），日子没到的折叠在「以后」。打勾就结束（参考 Things：今天做完的留着打勾的样子，第二天消失）。
// 划掉的再点一下就取消勾，反着播一下动画。
import type { CardContext, HomeModule } from "../../cards";
import { mustBeLocal } from "../../store";
import { checkRow } from "../../ui/check";
import { noteFold } from "../../ui/noteFold";
import { HOLD, settler } from "../../ui/settle";
import { snapWindow } from "../../ui/snapWindow";
import { todayLists } from "../../todayLists";
import { TODO_PATH, setTodoDone, setTodoNote, todoDay, type Todo } from "./todofile";
import { TodoEditor } from "./editor";
import { isProjectFile } from "../projects/projfile";
import { P } from "../../paths";

let laterOpen = false;

/** 点开着备注的待办（按原文记）：卡片重画后还开着 */
const notesOpen = new Set<string>();

/** 待办行尾的备注图标：点开在行下面看和写（ui/noteFold.ts）；待办卡和今天的日程共用 */
export function todoNote(row: HTMLElement, ctx: CardContext, t: Pick<Todo, "raw" | "text" | "note">) {
  noteFold(row, {
    name: t.text, value: t.note, open: notesOpen.has(t.raw),
    onOpen: (open) => void (open ? notesOpen.add(t.raw) : notesOpen.delete(t.raw)),
    save: async (note) => {
      await mustBeLocal(ctx.store, TODO_PATH, "iCloud 文件还没下载下来");
      await ctx.store.update(TODO_PATH, (cur) => (cur === null ? null : setTodoNote(cur, t.raw, note)));
    },
  });
}

/** 加了、改了待办：日程和日历里的时间块也跟着变（自己写的文件不触发别的卡重画） */
function refreshTimed(ctx: CardContext) {
  ctx.refresh();
  ctx.refresh("today-time");
  ctx.refresh("calendar");
}

function row(parent: HTMLElement, ctx: CardContext, t: Todo, order: number, settle?: (row: HTMLElement, done: boolean) => void) {
  const d = todoDay(t);
  const extra = d ? slashDate(d) : "";
  const at = t.block.date === ctx.today && t.block.start ? `${t.block.start} ` : ""; // 排了时间的写上几点
  const r = checkRow(parent, at + t.text, t.done, async (done) => {
    await mustBeLocal(ctx.store, TODO_PATH, "iCloud 文件还没下载下来");
    await ctx.store.update(TODO_PATH, (cur) => (cur === null ? null : setTodoDone(cur, t.raw, done, ctx.today)));
    settle?.(r, done);
  }, extra);
  r.dataset.order = String(order);
  if (!t.done && d && d < ctx.today) r.addClass("is-late");
  todoNote(r, ctx, t);
  return r;
}

async function render(el: HTMLElement, ctx: CardContext) {
  const { todos, later } = await todayLists(ctx); // 日程、到期提醒里已有的不显示

  // 编辑待办：标题行只有一个铅笔，上面加一条、下面改已有的（和编辑提醒、编辑日程同一种弹窗）
  const edit = (btn: HTMLElement) => new TodoEditor(ctx.app, ctx.store, ctx.today, () => refreshTimed(ctx)).open(btn);
  ctx.action("pencil", "编辑待办", edit);

  // 原来的顺序：排了今天几点的在前面、按时间；别的照文件里的顺序。勾掉的按这个顺序排在小窗后面
  const timed = todos.filter((t) => t.block.date === ctx.today && t.block.start).sort((a, b) => a.block.start!.localeCompare(b.block.start!));
  const ordered = [...timed, ...todos.filter((t) => !timed.includes(t))];
  const empty = emptyState(el, "今天没有待办", { art: "list", action: { label: "加待办", run: edit } }); // 日子没到的在下面「以后」
  // 今天的放进会吸附的小窗（ui/snapWindow.ts）：没勾的在前、勾掉的在后，都按原来的顺序；勾完停 1.5 秒再排到后面（ui/settle.ts）
  const win = snapWindow(el, "todo", 180);
  const list = win.content.createDiv({ cls: "lh-list lh-todos" });
  const doneBox = win.content.createDiv({ cls: "lh-list lh-todos" });
  // 日子没到的收在下面的折叠「以后 N 条」，展开后也放进吸附小窗，不把卡片拉得很长
  if (later.length) {
    disclosure(el, later.length, (inner) => {
      const box = snapWindow(inner, "todo-later", 180).content.createDiv({ cls: "lh-list lh-todos" });
      later.forEach((t, i) => row(box, ctx, t, ordered.length + i));
    }, { fit: false, open: laterOpen, onToggle: (open) => { laterOpen = open; }, label: `以后 ${later.length} 条` });
  }
  const count = () => {
    const open = list.querySelectorAll(".lh-item").length;
    empty.toggleClass("is-hidden", open > 0);
    empty.toggleClass("is-line", !!doneBox.childElementCount); // 今天的都勾完了：只留一句话，下面是划掉的
    list.toggleClass("is-hidden", !open);
    win.fit();
  };
  const settle = settler(el, { open: list, done: doneBox, hold: HOLD, before: win.freeze, after: count });
  ordered.forEach((t, i) => row(t.done ? doneBox : list, ctx, t, i, settle));
  count();
}

export const todo: HomeModule = {
  id: "todo",
  // 按需出现（ADR-0007）：待办.md 里有了第一条才出现
  cards: [{ id: "todo", column: "todo", order: 12, watches: (p) => p === TODO_PATH || isProjectFile(p) || p.startsWith(`${P.routines}/`), render }],
};
