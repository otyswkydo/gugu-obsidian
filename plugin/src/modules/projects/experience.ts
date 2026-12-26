// 工作台「经历」卡（ADR-0007：电脑上一直在，没有经历时是空状态加「聊经历」；手机上有经历才出现）：整理/33 经历/ 里 AI 写的经历画成按月的甘特图（和路线图共用 timelineUi.ts，参考 reui Gantt）：
//   没有左边名字栏，一段经历一根细条写标题（颜色按领域），按 时间 摆，时间重叠的才分上下层；打开时滚到最近那段。点卡片打开那一段的 md。写简历时从这里找。
import { Platform, type App } from "obsidian";
import { experiencePrompt } from "../../ai/chatPrompt";
import { createVaultFileCache, isIndex } from "../../files";
import { P } from "../../paths";
import { chatPromptButton, copyChatPrompt } from "../../ui/chatPromptButton";
import { emptyState } from "../../ui/info";
import { openPath } from "../../ui/open";
import { timeline } from "./roadmap";
import { drawTimeline, todayButton } from "./timelineUi";
import type { CardContext, HomeModule } from "../../cards";
import { experienceTimeline, parseExperienceRow, type ExperienceRow } from "./experienceFile";

const loadParsedExperience = createVaultFileCache(parseExperienceRow);

/** 按 (路径, mtime) 缓存经历文件解析结果 */
export async function loadExperienceRows(app: App): Promise<ExperienceRow[]> {
  const files = app.vault.getMarkdownFiles().filter((f) => f.parent?.path === P.experience && !isIndex(f.path));
  if (!files.length) return [];
  const parsed = await loadParsedExperience(app, files);
  return parsed.sort((a, b) => b.file.localeCompare(a.file)).map((x) => x.row);
}

async function render(el: HTMLElement, ctx: CardContext) {
  const rows = await loadExperienceRows(ctx.app);
  ctx.badge(rows.length ? String(rows.length) : "");
  if (!rows.length) {
    // 手机拿不到库路径，画不出「聊经历」：什么都不画，整张卡不出现（ADR-0007）
    if (Platform.isDesktopApp) chatPromptButton(emptyState(el, "还没有经历"), ctx.app, experiencePrompt, "聊经历");
    return;
  }
  const t = drawTimeline(el, timeline([experienceTimeline(rows, ctx.today)], ctx.today), { name: "经历时间轴", open: (path) => openPath(ctx.app, path), scrollTo: "latest", names: false });
  todayButton(ctx, t.toToday);
  if (Platform.isDesktopApp) ctx.action("messages-square", "聊经历", (btn) => void copyChatPrompt(btn, ctx.app, experiencePrompt));
}

export const experience: HomeModule = {
  id: "experience",
  cards: [{ id: "experience", column: "experience", order: 10, watches: (p) => p.startsWith(P.experience + "/"), render }],
};
