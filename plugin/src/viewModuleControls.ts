import { setIcon } from "obsidian";
import { COLUMNS, PINNED_SECTIONS } from "./board";
import type { Page, PluginHost } from "./host";
import { isSheet, popup } from "./ui/popup";

const STATUS_CARDS = ["checkin", "routines-habits"];
/** 今日状态里的卡在「调整模块」里的名字（按卡 id 收起，不收整个 hero：日期和记一笔不能收） */
const STATUS_LABELS: Record<string, string> = { checkin: "心情", "routines-habits": "习惯" };
/** 卡片上不画标题的区块，在「调整模块」里要有个名字 */
const UNTITLED_LABELS: Record<string, string> = { "report-entry": "回顾和自检" };

export const moduleName = (id: string) => STATUS_LABELS[id] ?? UNTITLED_LABELS[id] ?? (COLUMNS.find((c) => c.id === id)?.label || "未命名模块");

/** 能收起的：页面上画出来的，和空着也留一张卡的（想法、作品……）；有数据才出现的此刻没出现就不列 */
export const listedModules = (order: string[], shown: (id: string) => boolean) =>
  order.filter((id) => shown(id) || COLUMNS.some((c) => c.id === id && !c.hideEmpty));

/** 页底「调整模块」（ADR-0007）：这页正在显示的模块可以收起，收起过的可以加回来。今天页的心情、习惯按卡 id 收，其余按区块。
 *  有数据才出现的区块此刻没出现的不列（shown 量的是页面上实际有没有画出来）。在浮层里改的是草稿，关掉浮层时一次存下、重画 */
export function renderModuleControls(
  root: HTMLElement,
  page: Page,
  sections: string[],
  shown: (id: string) => boolean,
  opts: {
    plugin: PluginHost;
    slots: ReadonlyMap<string, HTMLElement>;
    onSaved: () => void;
  },
) {
  const settings = opts.plugin.settings;
  const status = page === "today" ? STATUS_CARDS.filter((id) => opts.slots.has(id)) : [];
  const order = [...status, ...sections.filter((id) => !PINNED_SECTIONS.includes(id))];
  const onPage = (id: string) => (page === "today" && id in STATUS_LABELS) || COLUMNS.some((c) => c.id === id && c.page === page);
  const addables = () => settings.removedModules.filter((id) => onPage(id) && !order.includes(id));
  // 只有一张卡的页（日历）：没有别的可调，收起过的才留着入口加回来
  if (order.length < 2 && !addables().length) return;
  const foot = root.createDiv({ cls: "lh-add-modules" });
  const btn = foot.createEl("button", { cls: "ls-btn-text", attr: { type: "button", "aria-haspopup": "dialog" } });
  setIcon(btn.createSpan({ cls: "lh-btn-icon" }), "layout-list");
  btn.createSpan({ text: "调整模块" });
  btn.onclick = () => {
    let changed = false;
    popup(btn, "lh-add-modules-pop", "调整模块", (box) => {
      const draw = () => {
        box.empty();
        box.createDiv({ cls: "lh-popup-title", text: "调整模块" });
        const list = box.createDiv({ cls: "lh-mod-list" });
        for (const id of listedModules(order, shown)) {
          const row = list.createDiv({ cls: "lh-mod-row" });
          row.createSpan({ cls: "lh-mod-name", text: moduleName(id) });
          const b = row.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": `收起：${moduleName(id)}` } });
          setIcon(b, "x");
          b.onclick = () => {
            order.splice(order.indexOf(id), 1);
            if (!settings.removedModules.includes(id)) settings.removedModules.push(id);
            changed = true;
            draw();
          };
        }
        const adds = addables();
        if (!adds.length) return;
        const removed = box.createDiv({ cls: "lh-mod-removed" });
        removed.createDiv({ cls: "lh-label", text: "收起的模块" });
        const more = removed.createDiv({ cls: "lh-add-modules-list" });
        for (const id of adds) {
          const b = more.createEl("button", { cls: "ls-btn lh-mod-add", attr: { type: "button" } });
          setIcon(b.createSpan({ cls: "lh-btn-icon" }), "plus");
          b.createSpan({ text: moduleName(id) });
          b.onclick = () => {
            settings.removedModules = settings.removedModules.filter((x) => x !== id);
            changed = true;
            draw();
          };
        }
      };
      draw();
    }, {
      sheet: isSheet(),
      onClose: () => {
        if (!changed) return;
        void opts.plugin.saveSettings().then(() => opts.onSaved());
      },
    });
  };
}
