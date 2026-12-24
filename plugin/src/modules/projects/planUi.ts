// 「规划」「开始」按钮：插件写好固定题后直接打开作答面板（题目在 planAsk.ts）。
import { Notice } from "obsidian";
import type { CardContext } from "../../cards";
import { tooltip } from "../../ui/tooltip";
import { openAsk } from "../ask";
import { ensureProjectPlan, ensureQuickStart, fixedQuestionCount } from "./planAsk";

const open = (ctx: CardContext, path: string) =>
  openAsk(ctx.app, ctx.store, path, () => ctx.refresh(), (a, p) => ctx.ai(a, p));

/** 「规划」按钮：先答插件写的固定题；答过规划询问的（旧项目、AI 上次没写完）才直接叫 AI「规划项目」 */
export async function planProject(ctx: CardContext, projectPath: string, name: string) {
  const r = await ensureProjectPlan(ctx.store, projectPath, name, ctx.today);
  if ("path" in r) open(ctx, r.path);
  else if ("archived" in r) await ctx.ai("规划项目", `项目：${projectPath}｜已答规划询问：${r.archived}`);
}

/** 「开始」卡和空工作台的「开始」：插件写好第一个项目的固定题，直接打开作答 */
async function startQuick(ctx: CardContext) {
  const r = await ensureQuickStart(ctx.store, ctx.today);
  if ("path" in r) open(ctx, r.path);
  else if ("archived" in r) await ctx.ai("开始", `第一个项目：读已归档的 ${r.archived}，按回答接着出下一轮`);
}

/** 「开始」按钮：今天页开始卡和空工作台共用；tip = 悬停写题数（开始弹窗正文已经写了，不再挂） */
export function startButton(parent: HTMLElement, ctx: CardContext, primary = false, onStarted?: () => void, tip = true) {
  const go = parent.createEl("button", { cls: primary ? "ls-btn-primary" : "ls-btn", text: "开始", attr: { type: "button" } });
  if (tip) void fixedQuestionCount(ctx.store, true).then(n => tooltip(go, `答 ${n} 道题，建一个小项目和一条下一步`));
  go.onclick = async () => {
    go.disabled = true;
    try {
      await startQuick(ctx);
      onStarted?.();
    } catch (e) {
      new Notice("没能开始：" + (e as Error).message);
    } finally { go.disabled = false; }
  };
}
