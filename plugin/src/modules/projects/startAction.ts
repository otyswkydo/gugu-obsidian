// 项目「开工」UI 入口（决定 8）：工作台「开始做」与规划完成通知「开工」按钮共用。
// 走 ProjectService.move 和现有换下弹窗（swapUi.ts），开工后自动归档待答里只含本项目开工确认题的询问轮次，不叫 AI。
import { Notice, type App } from "obsidian";
import type { Store } from "../../store";
import { QueueFullError, projectService } from "./service";
import { archiveStartConfirmAsks, plannedProjectFromLog } from "./startLogic";
import { openSwap } from "./swapUi";

export { plannedProjectFromLog };

export interface StartProjectDeps {
  app: App;
  store: Store;
  refresh: () => void;
}

/** 走 ProjectService.move 开工（名额满弹换下弹窗），成功后自动归档纯开工确认题轮次并刷新页面 */
export async function startProjectWithSwap(
  deps: StartProjectDeps,
  path: string,
  title: string,
  trigger?: HTMLElement | null,
): Promise<boolean> {
  const onStarted = async () => {
    await archiveStartConfirmAsks(deps.store, path).catch((e) => console.error("[咕咕] 归档开工确认题", e));
    new Notice(`「${title}」开始做了`);
    deps.refresh();
  };
  try {
    await projectService(deps.store).start(path);
    await onStarted();
    return true;
  } catch (e) {
    if (e instanceof QueueFullError) {
      openSwap(
        { app: deps.app, store: deps.store },
        path,
        title,
        e.doing,
        () => void onStarted(),
        trigger,
      );
      return false;
    }
    new Notice((e as Error).message);
    return false;
  }
}
