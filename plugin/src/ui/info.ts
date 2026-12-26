// ① 提示气泡和空状态（界面规则「全局」；空状态结构参考 shadcn/ui Empty，MIT）：
// 必要的解释收进 ①，默认不显示；空状态一句话 + 最多一个操作按钮（可带居中图标媒质）。
import { setIcon } from "obsidian";
import { enter, leave } from "./leave";
import { popup } from "./popup";

/** ① 按钮：点开才看到说明，再点或点别处关掉（手机也能用，不靠悬停） */
export function infoTip(parent: HTMLElement, text: string, label = "说明") {
  const btn = parent.createEl("button", { cls: "ls-btn-icon lh-info", attr: { type: "button", "aria-label": label, "aria-haspopup": "dialog", "aria-expanded": "false" } });
  setIcon(btn, "info");
  let inline: HTMLElement | null = null;
  btn.onclick = (e) => {
    e.stopPropagation();
    // 本来就在浮层里：再开一个会把这一个关掉，就在这一行下面展开
    if (btn.closest(".lh-popup")) {
      const shown = inline?.isConnected ? inline : null;
      btn.setAttribute("aria-expanded", String(!shown));
      if (shown) return void leave(shown).then(() => shown.remove());
      inline = createDiv({ cls: "lh-meta lh-info-inline", text });
      parent.after(inline);
      return enter(inline);
    }
    popup(btn, "lh-info-pop", label, (el) => void el.createDiv({ text }));
  };
  return btn;
}

/** 空卡的线条小图（照便当盒原型）：外圈虚线、一张清单或一只铃铛，只用当前字色 */
const ART: Record<"list" | "bell", [string, Record<string, string>][]> = {
  list: [
    ["rect", { x: "27", y: "23", width: "26", height: "35", rx: "5" }],
    ["path", { d: "m33 34 3 3 6-6" }],
    ["path", { d: "M33 45h14M33 51h9", opacity: ".45" }],
  ],
  bell: [
    ["path", { d: "M29 48V37a11 11 0 0 1 22 0v11l4 5H25Z" }],
    ["path", { d: "M36 53a4 4 0 0 0 8 0M40 26v-4" }],
  ],
};
function drawArt(parent: HTMLElement, name: keyof typeof ART) {
  const doc = parent.ownerDocument;
  if (typeof doc?.createElementNS !== "function") return;
  const make = (tag: string, attrs: Record<string, string>) => {
    const el = doc.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const svg = make("svg", { class: "ls-empty-art", viewBox: "0 0 80 80", "aria-hidden": "true" });
  svg.append(
    make("circle", { cx: "40", cy: "40", r: "30", "stroke-dasharray": "3 4", opacity: ".35" }),
    ...ART[name].map(([tag, attrs]) => make(tag, attrs)),
    make("circle", { cx: "57", cy: "22", r: "3", fill: "currentColor" }),
    make("path", { d: "M22 62h36" }),
  );
  parent.append(svg);
}

/** 空状态：一句话（可带 ①），下面最多一个操作按钮；需要整块居中时可配 icon + centered（如搜索无结果）。返回容器，调用方也可以自己往里放按钮（如 AI 按钮） */
export function emptyState(
  parent: HTMLElement,
  text: string,
  o: { info?: string; icon?: string; /** 卡片空着时的线条小图：图、一句话、一个按钮，占满卡片居中；卡片矮时横排 */ art?: keyof typeof ART; centered?: boolean; action?: { label: string; run: (btn: HTMLElement) => void; primary?: boolean } } = {},
) {
  const box = parent.createDiv({ cls: `ls-empty lh-empty-state${o.centered ? " is-centered" : ""}${o.art ? " is-art" : ""}`, attr: { "data-slot": "empty" } });
  if (o.art) drawArt(box, o.art);
  if (o.icon) {
    const media = box.createDiv({ cls: "ls-empty-media", attr: { "aria-hidden": "true", "data-slot": "empty-icon" } });
    setIcon(media, o.icon);
  }
  const line = box.createDiv({ cls: "lh-empty-line", attr: { "data-slot": "empty-title" } });
  line.createSpan({ text });
  if (o.info) infoTip(line, o.info);
  const a = o.action;
  if (a) {
    const btn = box.createEl("button", { cls: a.primary ? "ls-btn-primary" : "ls-btn", text: a.label, attr: { type: "button" } });
    btn.onclick = () => a.run(btn);
  }
  return box;
}
