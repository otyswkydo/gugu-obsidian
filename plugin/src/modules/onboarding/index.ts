import { Platform } from "obsidian";
import type { CardContext, HomeModule } from "../../cards";
import { F, P } from "../../paths";
import { IMPORT, ONBOARDING, STEPS, WIZARD, stepIndex } from "./copy";
import { revealImportFolder } from "../../import/reveal";
import { openImportModal } from "../../import/importUi";
import { openAsk } from "../ask";
import { loadProgress, nextStep, openStartWizard } from "./wizard";
import { watchImports } from "./autoImport";

async function render(el: HTMLElement, ctx: CardContext) {
  // 一行入口：下一步是哪一步，点开分步弹窗；八步都做完或跳过就不出现
  const step = await nextStep(ctx);
  if (!step) return;
  const row = el.createDiv({ cls: "lh-onboarding-step lh-onboarding-start" });
  const i = stepIndex(step);
  row.createSpan({ cls: "lh-onboarding-text", text: WIZARD.stepTip(i, STEPS[i].name) });
  const btns = row.createDiv({ cls: "lh-onboarding-buttons" });
  const go = btns.createEl("button", { cls: "ls-btn-primary", attr: { type: "button", "aria-label": "开始使用" } });
  go.setText(loadProgress(ctx.app).step === undefined ? ONBOARDING.wizardStart : ONBOARDING.wizardContinue);
  go.onclick = () => void openStartWizard(ctx, step, go);
}

/** 今天页的导入卡（ADR-0007），点了打开单独的导入弹窗：导入文件夹里有文件，或有一批还没导完时出现；开始卡还停在导入或之前的步时，开始卡就是导入入口，不重复。
 *  件数和状态与开始弹窗读同一份 importer.status() */
async function importCard(el: HTMLElement, ctx: CardContext) {
  // 和开始卡同时画：状态和下一步一起要（nextStep 与开始卡合并成一次）
  const [s, next] = await Promise.all([ctx.plugin.importer.status().catch(() => null), nextStep(ctx)]);
  if (!s || (!s.running && !s.unfinished && !s.candidates.length)) return;
  if (next && stepIndex(next) <= stepIndex("import")) return;
  const text = s.running ? IMPORT.running
    : s.unfinished ? (s.unfinished.kind === "待答" ? IMPORT.asking : s.aiError ? IMPORT.failed : IMPORT.unfinished)
    : IMPORT.pending(s.candidates.length);
  const row = el.createDiv({ cls: "lh-onboarding-step lh-onboarding-next" });
  row.createSpan({ cls: "lh-onboarding-text", text });
  // 有题待答：直接打开那一轮，手机上也能答
  const asking = !s.running && s.unfinished?.kind === "待答" ? s.unfinished.path : null;
  // 手机上只能答题，别的在电脑上做：不给点了没用的按钮
  if (!Platform.isDesktopApp && !asking) return void row.createSpan({ cls: "lh-meta", text: IMPORT.desktopOnly });
  const btns = row.createDiv({ cls: "lh-onboarding-buttons" });
  if (!s.running && !s.unfinished) {
    const open = btns.createEl("button", { cls: "ls-btn-text", text: ONBOARDING.openFolder, attr: { type: "button" } });
    open.onclick = () => void revealImportFolder(ctx.app);
  }
  const label = s.running ? "查看" : asking ? IMPORT.answer : s.unfinished ? IMPORT.resume : IMPORT.start;
  const go = btns.createEl("button", { cls: s.running ? "ls-btn" : "ls-btn-primary", text: label, attr: { type: "button" } });
  go.onclick = () => asking ? openAsk(ctx.app, ctx.store, asking, () => ctx.refresh(), (a, p) => ctx.ai(a, p)) : openImportModal(ctx, go);
}

export const onboarding: HomeModule = {
  id: "onboarding",
  onload: watchImports,
  cards: [
    { id: "onboarding", column: "onboarding", order: 0, render, watches: (path) => path.startsWith(`${P.projects}/`) || path === F.status || path.startsWith(P.importDir + "/") || path.startsWith(`${P.materials}/导入/`) },
    { id: "import", column: "import", order: 0, render: importCard, watches: (path) => path.startsWith(P.importDir + "/") || path.startsWith(`${P.materials}/导入/`) || path.startsWith(`${P.aiRequests}/询问/`) || path === F.status },
  ],
};
