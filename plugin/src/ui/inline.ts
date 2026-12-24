// 条目文字里的链接：[文字](网址) 显示成网页链接，[[笔记|别名]] 显示别名、点了打开笔记。点链接不触发外面那一行的点击。
import { inlineTokens } from "./inlineTokens";

export function renderInline(parent: HTMLElement, text: string) {
  for (const t of inlineTokens(text)) {
    if (!t.href && !t.note) {
      parent.appendText(t.text);
      continue;
    }
    const a = parent.createEl("a", {
      cls: t.href ? "external-link" : "internal-link",
      text: t.text,
      attr: t.href ? { href: t.href, target: "_blank", rel: "noopener" } : { "data-href": t.note! },
    });
    a.addEventListener("click", (e) => {
      e.stopPropagation();
      if (t.note) {
        e.preventDefault();
        (window as unknown as { app: { workspace: { openLinkText(l: string, s: string): void } } }).app.workspace.openLinkText(t.note, "");
      }
    });
  }
}
