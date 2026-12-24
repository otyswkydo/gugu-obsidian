import { afterSettle, HOLD } from "../../ui/settle";
import { noticeButton } from "../../ui/noticeButton";
import { Notice, type App } from "obsidian";
import type { CardContext } from "../../cards";
import { writeExperienceHandoff } from "../../ai/handoff";
import { vaultBase } from "../../desktopCommand";
import type { Store } from "../../store";
import { openCopyPreview } from "../../ui/copyPreview";
import { archiveProject, suppressProjectAutoArchive, unarchiveProject, unsuppressProjectAutoArchive, type ArchivedProject } from "./archive";
import { hasProjectExperience } from "./experienceFile";
import { captureProjectName } from "./projfile";
import { projectService } from "./service";
import { F } from "../../paths";

export { projectService };

/** 项目完成通知里附带「写经历」按钮（仅当 整理/33 经历/ 还没有这个项目的经历时出现） */
export async function appendWriteExperienceButton(
  message: DocumentFragment,
  getNotice: () => Notice | null,
  deps: { app: App; store: Store },
  projectPath: string,
  projectName: string,
  archivedFolder?: string,
): Promise<boolean> {
  const exists = await hasProjectExperience(deps.store, projectPath, projectName, archivedFolder).catch(() => false);
  if (exists) return false;
  message.append(" ");
  const writeBtn = noticeButton(message, "写经历");
  const targetPath = archivedFolder ? `${archivedFolder}/项目.md` : projectPath;
  writeBtn.onclick = (event) => {
    event.stopPropagation();
    openCopyPreview(writeBtn, { title: "写经历", text: writeExperienceHandoff(targetPath, projectName, vaultBase(deps.app)), notice: "已复制，贴给 AI 就能写经历" });
    getNotice()?.hide();
  };
  return true;
}

const refreshProject = (ctx: CardContext) => {
  for (const id of ["projects", "project-steps", "roadmap", "calendar", "today-time", "vision"]) ctx.refresh(id);
};

export async function checkProjectAction(ctx: CardContext, path: string, raw: string, done: boolean) {
  if (done) suppressProjectAutoArchive(ctx.store, path);
  const queue = await readQueue(ctx);
  let transition: "完成" | "在做" | undefined;
  try {
    transition = await projectService(ctx.store).check(path, raw, done, ctx.today);
  } catch (err) {
    if (done) unsuppressProjectAutoArchive(ctx.store, path);
    throw err;
  }
  if (transition !== "完成") {
    if (done) unsuppressProjectAutoArchive(ctx.store, path);
    afterSettle(() => refreshProject(ctx), HOLD); // 停一会儿（误触能取消）、归位动画放完再重画，不然行会直接跳走
    return;
  }
  await archiveFinished(ctx, path, () => projectService(ctx.store).check(path, raw, false, ctx.today), () => afterSettle(() => refreshProject(ctx), HOLD), queue);
}

/** 项目卡「⋯ → 办完了 / 放弃」：不用逐条勾行动，直接改状态并归档 */
export async function finishProject(ctx: CardContext, path: string, status: "完成" | "放弃") {
  suppressProjectAutoArchive(ctx.store, path);
  const queue = await readQueue(ctx);
  try {
    await projectService(ctx.store).finish(path, ctx.today, status);
  } catch (err) {
    unsuppressProjectAutoArchive(ctx.store, path);
    throw err;
  }
  await archiveFinished(ctx, path, () => projectService(ctx.store).reopen(path), () => refreshProject(ctx), queue, status);
}

const readQueue = (ctx: CardContext) => ctx.store.read(F.queue).catch(() => null);

/** 已经改成完成（放弃）的项目：归档，弹带「撤销」「写经历」的通知。reopen 把状态改回在做；
 *  queueBefore 是动手前的 排队.md：撤销时没人改过它就整份放回去，位置和说明都在 */
async function archiveFinished(ctx: CardContext, path: string, reopen: () => Promise<unknown>, redraw: () => void, queueBefore: string | null, status: "完成" | "放弃" = "完成") {
  const refresh = () => refreshProject(ctx);
  let archived: ArchivedProject | null = null;
  try {
    archived = await archiveProject(ctx.store, path);
  } catch (err) {
    console.error("[咕咕] 自动归档项目", path, err);
  }
  redraw();
  const queueAfter = await readQueue(ctx);

  const projectName = archived?.name ?? captureProjectName(path);
  const message = document.createDocumentFragment();
  message.append(archived ? `项目「${archived.name}」已${status}并归档 ` : `项目已${status} `);
  const undo = noticeButton(message, "撤销");
  let notice: Notice | null = null;
  if (status === "完成") await appendWriteExperienceButton(
    message,
    () => notice,
    { app: ctx.app, store: ctx.store },
    path,
    projectName,
    archived?.toFolder,
  );
  notice = new Notice(message, 10000);
  undo.onclick = async (event) => {
    event.stopPropagation();
    undo.disabled = true;
    try {
      if (archived) await unarchiveProject(ctx.store, archived.toFolder, archived.fromFolder);
      const untouched = queueBefore !== null && (await readQueue(ctx)) === queueAfter;
      await reopen();
      if (untouched) await ctx.store.update(F.queue, () => queueBefore);
      unsuppressProjectAutoArchive(ctx.store, path);
      notice?.hide();
      refresh();
    } catch (err) {
      undo.disabled = false;
      new Notice("撤销失败：" + (err as Error).message);
    }
  };
}
