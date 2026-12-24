// 今天页四张卡（日程 → 提醒 → 待办 → 项目）去重的唯一入口：读出每张卡的候选，交给 dedupToday。
// 提醒卡、待办卡、项目卡都从这里拿自己要显示的，不各自拼 claimed。日程里的苹果日历事件用日程卡上次画出来的（AUD-13）。
import type { Store } from "./store";
import { dedupToday, primeScheduleEvents, scheduledToday, scheduleEventsShown } from "./today";
import { routineDotsOn } from "./modules/calendar/layout";
import { currentStage } from "./modules/projects/projfile";
import { projectService } from "./modules/projects/service";
import { stateFor } from "./modules/routines/service";
import { TODO_PATH, parseTodos, todoView } from "./modules/todo/todofile";

export async function todayLists(ctx: { store: Store; today: string }) {
  const today = ctx.today;
  const [st, , todoText, projects] = await Promise.all([
    stateFor(ctx, false).catch(() => null),
    primeScheduleEvents(ctx),
    ctx.store.read(TODO_PATH).catch(() => null),
    projectService(ctx.store).load(),
  ]);
  const rs = st && !st.error ? st : null;
  const all = parseTodos(todoText);
  // 日程里有的：写了几点的习惯和提醒、排进时间轴的例行、今天排了时间的待办和在做项目当前阶段的行动
  const actions = [];
  for (const { project } of projects.doing) actions.push(...(currentStage(project)?.actions ?? []));
  const scheduled = [
    ...(rs ? routineDotsOn(rs.routines, rs.records, today, today).map((d) => d.name) : []),
    ...all.filter((t) => t.fromRoutine && t.block.date === today && t.block.start && t.block.end).map((t) => t.fromRoutine!),
    ...scheduledToday(all, today),
    ...scheduledToday(actions, today),
    ...scheduleEventsShown(ctx.store, today),
  ];
  const habits = new Set(rs?.routines.filter((r) => r.habit).map((r) => r.name));
  const reminders = rs ? rs.items.filter((i) => !habits.has(i.name)).map((i) => i.name) : [];
  const v = todoView(all, today);
  const slots = all.filter((t) => t.fromRoutine && t.block.date === today);
  return { ...dedupToday({ scheduled, reminders, todos: v.now }), later: v.later, slots };
}
