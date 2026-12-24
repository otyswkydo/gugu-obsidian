// 工作台「经历」卡（ADR-0007：有经历才出现）：整理/33 经历/ 里 AI 写的经历画成按月的甘特图（和路线图共用 timelineUi.ts，参考 reui Gantt）：
//   没有左边名字栏，一段经历一根细条写标题（颜色按领域），按 时间 摆，时间重叠的才分上下层；打开时滚到最近那段。点卡片打开那一段的 md。写简历时从这里找。
import { type App } from "obsidian";
import { experienceHandoff } from "../../ai/handoff";
import { vaultBase } from "../../desktopCommand";
import { createVaultFileCache, isIndex } from "../../files";
import { P } from "../../paths";
import { openCopyPreview } from "../../ui/copyPreview";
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
  if (!rows.length) return; // 有经历才出现（ADR-0007）
  ctx.badge(String(rows.length));
  const t = drawTimeline(el, timeline([experienceTimeline(rows, ctx.today)], ctx.today), { name: "经历时间轴", open: (path) => openPath(ctx.app, path), scrollTo: "latest", names: false });
  todayButton(ctx, t.toToday);
  ctx.action("clipboard-copy", "复制经历给 AI", (btn) => {
    openCopyPreview(btn, { title: "复制给 AI", text: experienceHandoff(vaultBase(ctx.app)), alignEnd: true });
  });
}

export const experience: HomeModule = {
  id: "experience",
  cards: [{ id: "experience", column: "experience", order: 10, watches: (p) => p.startsWith(P.experience + "/"), render }],
};
