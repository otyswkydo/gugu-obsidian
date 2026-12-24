// 指到某一段的链接（[[2026-03-12#^d2140]]），阅读视图默认显示成「2026-03-12 > ^d2140」。块 id 对人没有意义，只留文件名；
// 链接本身不动，点了照样跳到那一段。只改显示、不改文件，旧文件一样生效。自己写了显示名的、指到标题的不动。
const BLOCK = /^(.+?) > \^[\w-]+$/;
const DATE = /^\d{4}-(\d{2}-\d{2})$/;

/** 「2026-03-12 > ^d2140」→「2026-03-12」；不是块链接的默认显示就返回 null */
export const blockLinkLabel = (shown: string) => BLOCK.exec(shown)?.[1] ?? null;

export function tidyBlockLinks(el: HTMLElement) {
  el.querySelectorAll<HTMLElement>("a.internal-link").forEach((a) => {
    const label = blockLinkLabel(a.textContent ?? "");
    if (!label) return;
    a.textContent = label;
    // 开放问题的线索是「**[[日期#^id]]** MM-DD」：链接已经是日期，后面那个不再显示
    const md = DATE.exec(label)?.[1];
    const next = (a.parentElement?.tagName === "STRONG" ? a.parentElement : a).nextSibling;
    if (md && next?.nodeType === 3 && next.textContent?.trim() === md) next.textContent = "";
  });
}

/** 纯文本里的块链接（答题面板的题目不渲染链接）：「2026-11-20 [[2026-11-20#^d2205]]：…」→「2026-11-20：…」。只用来显示 */
export const plainBlockLinks = (text: string) => text
  .replace(/(\d{4}-\d{2}-\d{2}) \[\[\1#\^[\w-]+\]\]/g, "$1")
  .replace(/\[\[([^\]|#]+)#\^[\w-]+\]\]/g, "$1");
