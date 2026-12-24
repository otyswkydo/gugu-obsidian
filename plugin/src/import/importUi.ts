// 导入的界面：开始弹窗第 4 步和单独的导入弹窗（今天页导入卡、导入文件夹来了新文件时自动弹出）画的是同一份。
// 骨架同开始弹窗（ui/stepParts.ts）：主句 → 小灰字 → 有问题的文件和不导入的（同一种行）→ 「导入」+「打开文件夹」+「复制 AI 指令」。
// 「导入」一直在第一个：没有文件、还在转文字时是灰的，能导了原地亮起来
import { Platform } from "obsidian";
import type { CardContext } from "../cards";
import { P } from "../paths";
import { revealPath } from "../desktopCommand";
import { importPrompt, type ImportState } from "../ai/chatPrompt";
import { chatPromptButton } from "../ui/chatPromptButton";
import { snapList } from "../ui/snapWindow";
import { TransientModal } from "../ui/modal";
import { stepActions, stepButton, stepLead, stepMeta, stepRow, stepRows } from "../ui/stepParts";
import { tooltip } from "../ui/tooltip";
import { openAsk } from "../modules/ask";
import { IMPORT } from "../modules/onboarding/copy";
import { revealImportFolder } from "./reveal";
import { batchRoot } from "./batch";
import type { ImportStatus } from "./service";

/** 画导入要用到的：开始弹窗传 CardContext；自动弹出时由插件拼一份 */
export type ImportDeps = Pick<CardContext, "app" | "plugin" | "store" | "ai" | "refresh">;

/** 导入过一批（资料里有导入批次） */
export const hasImported = (deps: Pick<CardContext, "store">) => deps.store.allPaths().some((p) => p.startsWith(batchRoot + "/"));

/** 在 el 里画导入，导入状态变了就重画；返回停止监听。
 *  leave：去答题前先关掉外面的弹窗（不刷新主页）；done：这一步已经算做完（开始清单勾过或导过一批） */
export function drawImportPanel(el: HTMLElement, deps: ImportDeps, o: { leave: () => void; done: boolean; live?: () => boolean }): () => void {
  const { importer } = deps.plugin;
  let seq = 0;
  let stopped = false;
  const live = () => !stopped && (o.live?.() ?? true);
  const draw = async () => {
    const request = ++seq;
    try {
      const s = await importer.status();
      if (!live() || request !== seq) return;
      el.empty();
      paint(el, deps, s, o);
    } catch (e) {
      if (!live() || request !== seq) return;
      el.empty();
      stepLead(el, IMPORT.readFailed, "warn", (e as Error).message);
    }
  };
  const off = importer.onChange(() => void draw());
  void draw();
  return () => { stopped = true; off(); };
}

function paint(el: HTMLElement, deps: ImportDeps, s: ImportStatus, o: { leave: () => void; done: boolean }) {
  const { importer } = deps.plugin;
  const start = (onlyReady: boolean) => importer.start({ source: "导入", onlyReady });
  const prompt = (b: HTMLElement, st: ImportState) => chatPromptButton(b, deps.app, (base) => importPrompt(base, st));
  // 手机上只能答题，别的在电脑上做
  if (!Platform.isDesktopApp && s.unfinished?.kind !== "待答") {
    stepLead(el, IMPORT.desktopOnly);
    stepMeta(el, IMPORT.where(P.importDir));
    return;
  }
  if (s.running) {
    stepLead(el, IMPORT.running, "state");
    if (s.nextBatch) stepMeta(el, IMPORT.nextBatch(s.nextBatch));
    return;
  }
  if (s.unfinished) {
    if (s.unfinished.kind === "待答") {
      stepLead(el, IMPORT.asking, "state");
      const path = s.unfinished.path;
      stepButton(stepActions(el), IMPORT.answer, () => { o.leave(); openAsk(deps.app, deps.store, path, () => deps.refresh(), (a, p) => deps.ai(a, p)); }, "primary");
    } else {
      stepLead(el, s.aiError ? IMPORT.failed : IMPORT.unfinished, s.aiError ? "warn" : "state", s.aiError ?? undefined);
      const b = stepActions(el);
      stepButton(b, s.aiError ? IMPORT.retry : IMPORT.resume, () => start(false), "primary");
      prompt(b, { files: 0, unfinished: true });
    }
    return;
  }
  if (!s.candidates.length) {
    stepLead(el, o.done ? IMPORT.done : IMPORT.empty, o.done ? "done" : "todo");
    problems(el, deps, s);
    stepMeta(el, IMPORT.bulk);
    const b = stepActions(el);
    tooltip(startButton(b, IMPORT.start, null), IMPORT.startEmptyTip);
    stepButton(b, IMPORT.openFolder, () => revealImportFolder(deps.app));
    prompt(b, { files: 0, unfinished: false });
    return;
  }
  if (s.aiError) stepLead(el, IMPORT.lastFailed, "warn", s.aiError);
  else stepLead(el, IMPORT.pending(s.candidates.length), "state");
  if (s.needText) stepMeta(el, IMPORT.toText(s.withText, s.needText));
  problems(el, deps, s);
  stepMeta(el, IMPORT.bulk);
  const b = stepActions(el);
  const ready = s.readable + s.stored + s.withText;
  if (!s.converting && s.withText === s.needText) startButton(b, IMPORT.start, () => start(false));
  else if (!s.converting && ready) startButton(b, IMPORT.startReady(ready), () => start(true));
  else tooltip(startButton(b, IMPORT.start, null), s.converting ? IMPORT.startWaitTip : IMPORT.startNoTextTip);
  stepButton(b, IMPORT.openFolder, () => revealImportFolder(deps.app));
  prompt(b, { files: s.candidates.length, unfinished: false });
}

/** 「导入」：run 是 null 时灰着按不了。用 aria-disabled 而不是 disabled，悬停和键盘都还看得到为什么按不了 */
function startButton(b: HTMLElement, text: string, run: (() => unknown) | null) {
  const el = stepButton(b, text, run ?? (() => {}), "primary");
  if (!run) {
    el.setAttr("aria-disabled", "true");
    el.setAttr("aria-label", text); // 名字还是「导入」，提示当说明读
  }
  return el;
}

type Problem =
  | { kind: "tool"; tool: "vision" | "pandoc"; files: number; installing: boolean }
  | { kind: "file"; path: string; issue: string; retry: boolean }
  | { kind: "excluded"; reason: string; count: number; samples: string[] };

/** 缺工具、没转出文字、只转出部分的文件和不导入的，排成一个列表（同一种行，先露 3 条） */
function problems(el: HTMLElement, deps: ImportDeps, s: ImportStatus) {
  const items: Problem[] = [
    ...s.missingTool.map((t) => ({ kind: "tool" as const, tool: t.tool, files: t.files.length, installing: s.installing.includes(t.tool) })),
    ...s.failed.map((f) => ({ kind: "file" as const, path: f.path, issue: f.issue, retry: true })),
    ...s.partial.map((f) => ({ kind: "file" as const, path: f.path, issue: f.issue, retry: false })),
    ...s.excluded.map((g) => ({ kind: "excluded" as const, ...g })),
  ];
  if (!items.length) return;
  const { importer } = deps.plugin;
  snapList(stepRows(el), items, (p, it) => {
    if (it.kind === "tool") {
      const r = stepRow(p, IMPORT.missingTool(it.files, it.tool), { meta: it.installing ? IMPORT.installing : "" });
      r.row.addClass("lh-wizard-warn");
      if (it.installing) return;
      if (Platform.isMacOS) tooltip(stepButton(r.end, IMPORT.install, () => importer.install(it.tool), "text"), IMPORT.installTip(it.tool));
      else tooltip(r.end.createEl("a", { cls: "ls-btn-text", text: IMPORT.howInstall, href: "https://pandoc.org/installing.html", attr: { target: "_blank" } }), IMPORT.howInstallTip);
      return;
    }
    if (it.kind === "excluded") {
      stepRow(p, IMPORT.excluded(it.reason), { meta: IMPORT.count(it.count), tip: it.samples.join("\n") || undefined });
      return;
    }
    const r = stepRow(p, it.path.slice(P.importDir.length + 1), {
      meta: it.issue, tip: it.retry ? IMPORT.noTextTip : IMPORT.partialTip,
      onName: () => revealPath(deps.app, it.path), nameLabel: IMPORT.reveal(it.path),
    });
    if (it.retry) stepButton(r.end, IMPORT.retryText, () => importer.retry(), "text");
  });
}

/** 只有导入的小弹窗：没有步骤条，内容同开始弹窗第 4 步。不随主页重画关掉（导入是全局的，转文字会一直改导入文件夹） */
class ImportModal extends TransientModal {
  private stopPanel: (() => void) | null = null;
  constructor(private deps: ImportDeps) {
    super(deps.app, "keepOnRedraw");
  }
  onOpen() {
    this.modalEl.addClass("lh-start-wizard", "lh-import-modal");
    this.setTitle(IMPORT.title);
    const body = this.contentEl.createDiv({ cls: "lh-wizard-body", attr: { "aria-live": "polite" } });
    const panel = body.createDiv();
    const deps = this.deps;
    this.stopPanel = drawImportPanel(panel, deps, { leave: () => this.close(), get done() { return hasImported(deps); } });
  }
  onClose() {
    this.stopPanel?.();
    super.onClose();
  }
}

export function openImportModal(deps: ImportDeps, trigger?: HTMLElement | null) {
  new ImportModal(deps).open(trigger);
}
