// 「＋ 新项目」：写记录弹窗只问想做什么，建 状态: 想做 的项目文件，插件写好规划询问的 5 题直接打开作答（2b Q19）。
// 电脑上底栏另有「复制 AI 指令」：带上自动标题和原话，到 AI 对话里规划，不建项目文件。
import type { CardContext } from "../../cards";
import { openRecord } from "../../ui/recordModal";
import { projectService } from "./actionUi";
import { projectName } from "./projfile";
import { planProject } from "./planUi";
import { projectPrompt } from "../../ai/chatPrompt";
import { chatPromptButton } from "../../ui/chatPromptButton";

/** 工作台「在做」标题行右边的「＋ 新项目」（还没有项目时在空状态里） */
export function newProjectButton(parent: HTMLElement, ctx: CardContext) {
  const btn = parent.createEl("button", { cls: "ls-btn lh-proj-new", text: "＋ 新项目", attr: { type: "button" } });
  btn.onclick = () => {
    // 项目建好了、打开答题失败时只重试打开答题，不再建一个同名项目
    let made: { path: string; name: string } | null = null;
    openRecord(ctx.app, {
      title: "新项目",
      info: "建好后答几道题，拆出阶段和行动",
      placeholder: "想做什么，如：搭个人网站",
      ok: "新建并规划",
      draftKey: "project:new",
      extra: (foot, read) => void chatPromptButton(foot, ctx.app, (base) => {
        const text = read().text.trim();
        return projectPrompt(base, text ? projectName(text, ctx.store.allPaths()) : "", text);
      }),
      submit: async (why, ui) => {
        if (!made) {
          const name = projectName(why, ctx.store.allPaths());
          made = { path: await projectService(ctx.store).create(name, why, ctx.today), name };
          ctx.refresh("projects");
          ctx.refresh("queue");
        }
        try {
          await planProject(ctx, made.path, made.name);
        } catch (e) {
          ui.setOk("去规划");
          throw new Error(`项目已建，没能打开答题：${(e as Error).message}`);
        }
      },
    }, btn);
  };
  return btn;
}
