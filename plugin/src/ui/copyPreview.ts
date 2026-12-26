// 共用的「复制给 AI」预览浮层（原流程台卡片 cardCopy 抽出，外观保持不变）：
// 弹出预览，看一眼再点「复制」。零业务依赖，供流程台、项目、经历、画像、主题与写经历通知共用。
import { Notice } from "obsidian";
import { copyText } from "./ownerWindow";
import { isSheet, popup } from "./popup";

export interface CopyPreviewOptions {
  title: string;
  text: string;
  notice?: string;
  alignEnd?: boolean;
}

export function openCopyPreview(anchor: HTMLElement, opts: CopyPreviewOptions): HTMLElement {
  return popup(anchor, "lh-pf-prompt-pop", opts.title, (pop, close) => {
    pop.createDiv({ cls: "lh-pf-prompt-title", text: opts.title });
    pop.createEl("pre", { cls: "lh-pf-prompt", text: opts.text, attr: { tabindex: "0" } });
    const act = pop.createDiv({ cls: "lh-pf-beat-act" });
    const copy = act.createEl("button", { cls: "ls-btn-primary", text: "复制", attr: { type: "button" } });
    copy.onclick = () => void copyText(copy, opts.text).then(() => {
      new Notice(opts.notice ?? "已复制");
      close();
    }, (err) => new Notice("复制失败：" + (err as Error).message));
  }, { alignEnd: opts.alignEnd, sheet: isSheet() });
}
