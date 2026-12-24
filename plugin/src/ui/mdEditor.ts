// 记录用的输入框加一排简单格式按钮（参考 memos、flomo）：编辑 / 预览、粗体、斜体、删除线、列表、待办、引用、链接、标签。
// 编辑 / 预览是一条滑块（选中的底块滑过去），预览和输入框同高。
// 只往文字里插 Markdown 记号，存下来的还是原样的 Markdown；预览用 Obsidian 自己的渲染。
import { Component, MarkdownRenderer, Platform, setIcon, type App } from "obsidian";
import { rovingGroup } from "./focus";
import { tooltip } from "./tooltip";

type Wrap = { kind: "wrap"; before: string; after?: string };
type Line = { kind: "line"; prefix: string };
type Tool = { icon: string; label: string; key?: string; run: Wrap | Line | { kind: "link" } | { kind: "tag" } };

const TOOLS: Tool[] = [
  { icon: "bold", label: "粗体", key: "b", run: { kind: "wrap", before: "**" } },
  { icon: "italic", label: "斜体", key: "i", run: { kind: "wrap", before: "*" } },
  { icon: "strikethrough", label: "删除线", run: { kind: "wrap", before: "~~" } },
  { icon: "list", label: "列表", run: { kind: "line", prefix: "- " } },
  { icon: "list-checks", label: "待办", run: { kind: "line", prefix: "- [ ] " } },
  { icon: "quote", label: "引用", run: { kind: "line", prefix: "> " } },
  { icon: "link", label: "链接", key: "k", run: { kind: "link" } },
  { icon: "hash", label: "标签", run: { kind: "tag" } },
];

/** 选区两边包上记号；没选字时把光标放在中间。再点一次（选区已经包着）就去掉 */
function wrap(t: HTMLTextAreaElement, before: string, after = before) {
  const { selectionStart: s, selectionEnd: e, value: v } = t;
  if (v.slice(s - before.length, s) === before && v.slice(e, e + after.length) === after) {
    t.setRangeText(v.slice(s, e), s - before.length, e + after.length, "select");
    return;
  }
  t.setRangeText(before + v.slice(s, e) + after, s, e, "end");
  t.setSelectionRange(s + before.length, e + before.length);
}

/** 选中的每一行（没选就是光标所在行）行首加上前缀；都已经有了就去掉 */
function prefixLines(t: HTMLTextAreaElement, prefix: string) {
  const { selectionStart: s, selectionEnd: e, value: v } = t;
  const start = v.lastIndexOf("\n", s - 1) + 1;
  const endNl = v.indexOf("\n", e);
  const end = endNl < 0 ? v.length : endNl;
  const lines = v.slice(start, end).split("\n");
  const all = lines.every((l) => l.startsWith(prefix));
  const next = lines.map((l) => (all ? l.slice(prefix.length) : prefix + l)).join("\n");
  t.setRangeText(next, start, end, "end");
  if (s === e) t.setSelectionRange(start + next.length, start + next.length);
}

function apply(t: HTMLTextAreaElement, tool: Tool) {
  if (t.readOnly) return;
  t.focus();
  const r = tool.run;
  if (r.kind === "wrap") wrap(t, r.before, r.after);
  else if (r.kind === "line") prefixLines(t, r.prefix);
  else if (r.kind === "link") {
    const { selectionStart: s, selectionEnd: e, value: v } = t;
    const text = v.slice(s, e);
    t.setRangeText(`[${text}]()`, s, e, "end");
    // 选了字：光标进括号等着贴网址；没选：光标进方括号先写字
    const at = text ? s + text.length + 3 : s + 1;
    t.setSelectionRange(at, at);
  } else {
    const s = t.selectionStart;
    const lead = s > 0 && !/\s/.test(t.value[s - 1]) ? " #" : "#";
    t.setRangeText(lead, s, t.selectionEnd, "end");
  }
  t.dispatchEvent(new Event("input", { bubbles: true }));
}

export interface MdEditor {
  /** 预览里用到的渲染组件：弹窗关时卸载 */
  unload(): void;
}

/** 给 textarea 加格式栏，栏插在 bar 里（通常是底栏左边）。Cmd/Ctrl+B、I、K 也能用 */
export function mdEditor(app: App, t: HTMLTextAreaElement, bar: HTMLElement): MdEditor {
  const comp = new Component();
  comp.load();
  const tools = bar.createDiv({ cls: "lh-md-tools", attr: { role: "toolbar", "aria-label": "格式" } });
  const tabs = tools.createDiv({ cls: "lh-md-tabs" });
  const write = tabs.createEl("button", { cls: "lh-md-tab is-on", text: "编辑", attr: { type: "button", "aria-pressed": "true", "data-state": "on" } });
  const look = tabs.createEl("button", { cls: "lh-md-tab", text: "预览", attr: { type: "button", "aria-pressed": "false", "data-state": "off" } });
  const preview = createDiv({ cls: "lh-md-preview markdown-rendered is-hidden" });
  t.after(preview);
  const btns: HTMLButtonElement[] = [];
  const mod = Platform.isMacOS ? "⌘" : "Ctrl+";
  for (const tool of TOOLS) {
    const b = tools.createEl("button", { cls: "ls-btn-icon lh-md-btn", attr: { type: "button", "aria-label": tool.label } });
    setIcon(b, tool.icon);
    tooltip(b, tool.key ? `${tool.label} ${mod}${tool.key.toUpperCase()}` : tool.label);
    // 按下时不抢焦点，选区留在输入框里
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.onclick = () => apply(t, tool);
    btns.push(b);
  }
  // W3C ARIA APG Toolbar 漫游焦点：整条工具栏一个 Tab 停靠点，←/→/Home/End 在编辑、预览和格式按钮间移动（预览态自动跳过禁用按钮）
  const roving = rovingGroup(tools, { selector: "button", orientation: "horizontal", activateOnFocus: false });
  const setMode = (previewing: boolean) => {
    // 预览和输入框一样高：切来切去框不跳（输入框被拖高了也跟着）
    // 内边距也照输入框：空着时那句「暂无内容」和占位符在同一个位置
    if (previewing && !t.hasClass("is-hidden")) {
      preview.style.height = `${t.offsetHeight}px`;
      preview.style.padding = getComputedStyle(t).padding;
    }
    tabs.toggleClass("is-preview", previewing);
    write.toggleClass("is-on", !previewing);
    look.toggleClass("is-on", previewing);
    write.setAttr("aria-pressed", String(!previewing));
    look.setAttr("aria-pressed", String(previewing));
    write.setAttr("data-state", previewing ? "off" : "on");
    look.setAttr("data-state", previewing ? "on" : "off");
    t.toggleClass("is-hidden", previewing);
    preview.toggleClass("is-hidden", !previewing);
    for (const b of btns) b.disabled = previewing;
    roving.sync(previewing ? look : write);
    if (!previewing) return t.focus();
    preview.empty();
    if (!t.value.trim()) return void (preview.createDiv({ cls: "lh-md-empty", text: "暂无内容" }));
    void MarkdownRenderer.render(app, t.value, preview, "", comp);
  };
  write.onclick = () => setMode(false);
  look.onclick = () => setMode(true);
  t.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.isComposing) return;
    const tool = TOOLS.find((x) => x.key === e.key.toLowerCase());
    if (!tool) return;
    e.preventDefault();
    apply(t, tool);
  });
  return { unload: () => comp.unload() };
}
