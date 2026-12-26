import { startTouchHold } from "../ui/touchHold";
import { noticeButton } from "../ui/noticeButton";
import { emptyState } from "../ui/info";
import { rovingGroup, setupOverlayFocus } from "../ui/focus";
import { trackOverlay } from "../ui/overlays";
import { computePopOrigin, isSheet, popup } from "../ui/popup";
import { wireSeg } from "../ui/segSlide";
import { slideIn } from "../ui/slide";
import { tooltip } from "../ui/tooltip";
// 流程台页（#37、#152）：只显示和拖动的看板，看进度、攒经验。
//   上面：页内下拉（换流程台、新建）、一行节奏和卡住张数（只对写了节拍的流程；没写节拍显示「节拍不固定」）；看板 / 表格切换、隐藏空列（纯视图，不写文件）、⋯ 菜单（流程.md；流程.md 写了 技能: 才有「技能」）。
//   看板：每一步一列，卡面是题目、属性小标签（课程、截止、字数）、在这一步几天（写了节拍才有「卡住」）、两行摘要。
//     拖卡片换列 = 改 步骤:、重写导航页的标记块、流转记一行（不建文件）；哪一列都能拖进拖出。每列底下「+ 新建」。最后一步的卡有「完成并归档」。没有 AI 按钮。
//     「已归档 N 张」打开只读表：题目、归档日，点题目打开导航页。
//   点卡片：新标签页全宽打开导航页，Cmd / Ctrl + 点击分屏。没有窄栏和详情面板。卡片换列时在看板上滑过去。
import { Notice, Platform, setIcon, type App, type TFile } from "obsidian";
import { openCopyPreview } from "../ui/copyPreview";
import { vaultBase } from "../desktopCommand";
import { continueInstruction, settingPath } from "./navpage";
import type { Store } from "../store";
import { poolStep, skillPath, type Flow, type Transition } from "./flowfile";
import { closeDropdown, openDropdown, type DropdownItem } from "../ui/dropdown";
import { recordEmpty, shelved, type LoadedCard } from "./card";
import type { FlowService } from "./service";
import { stays } from "./stats";
import { diffDays, shortDate } from "../day";
import { UNKNOWN_STEP, beatLabel, capLabel, cardFace, columns, dropAction, dropIndex, flowCounts, stuckCount } from "./board";
import { archiveFlow, unarchiveFolder } from "../vault/archive";

export interface FlowPageDeps {
  app: App;
  store: Store;
  svc: FlowService;
  today: string;
  /** 所有流程台（页内下拉用） */
  flows: Flow[];
  /** 页内下拉换到另一个流程台 */
  switchTo(name: string): void;
  /** 页内下拉「新建流程台」 */
  newFlow(): void;
  /** 改完文件后重画这一页 */
  refresh(): void;
}

const VIEW_KEY = "lifesystem-flow-view";
const HIDE_KEY = "lifesystem-flow-hide-empty";
/** 看板上每张卡片原来的位置（重画后从这里滑到新位置） */
let lastRects = new Map<string, DOMRect>();
/** 正在拖的卡 */
let dragKey: string | null = null;
let moveMenuCleanup: (() => void) | null = null;

function closeMoveMenu() {
  moveMenuCleanup?.();
  moveMenuCleanup = null;
}

/** 新标签页全宽打开；split = 分屏（Cmd / Ctrl + 点击） */
const openFile = (app: App, path: string, split = false) => {
  const f = app.vault.getFileByPath(path) as TFile | null;
  if (!f) return;
  const leaf = split && !Platform.isMobile ? app.workspace.getLeaf("split", "vertical") : app.workspace.getLeaf("tab");
  void leaf.openFile(f);
};

/** 「已归档 N 张」的只读表：题目（点开导航页）、归档日。复盘由每周回顾挑没复盘的卡做，这里不列（用户定） */
function archiveTable(anchor: HTMLElement, d: FlowPageDeps, rows: ReturnType<FlowService["archivedCards"]>) {
  popup(anchor, "lh-pf-archive-list", "已归档", (pop, close) => {
    pop.createDiv({ cls: "lh-popup-title", text: `已归档 ${rows.length} 张` });
    const t = pop.createEl("table", { cls: "lh-pf-table" });
    const hr = t.createEl("thead").createEl("tr");
    for (const h of ["题目", "归档日"]) hr.createEl("th", { text: h });
    const tb = t.createEl("tbody");
    for (const r of rows) {
      const tr = tb.createEl("tr");
      const b = tr.createEl("td", { cls: "lh-pf-td-name" }).createEl("button", { cls: "ls-btn-text", text: r.name, attr: { type: "button" } });
      b.onclick = (e) => {
        close(false);
        openFile(d.app, r.path, e.metaKey || e.ctrlKey);
      };
      tr.createEl("td", { cls: "lh-meta", text: r.date ? shortDate(r.date, d.today) : "—" });
    }
  }, { sheet: isSheet() });
}

/** 还没有流程台、或打开的那个已经不在时的空页（侧栏流程台常驻，ADR-0007）：页名、一句话、新建按钮 */
export function renderNoFlow(el: HTMLElement, newFlow: (btn: HTMLElement) => void, answer?: (btn: HTMLElement) => void, text = "还没有流程台") {
  el.addClass("lh-pf", "lh-pf3", "is-empty");
  el.createEl("h1", { cls: "lh-page-title lh-pf-page-title", text: "流程台" });
  const card = el.createDiv({ cls: "lh-pf-body" }).createDiv({ cls: "lh-pf-empty ls-card-soft" });
  const art = card.createDiv({ cls: "lh-pf-empty-art", attr: { "aria-hidden": "true" } });
  const svg = art.createSvg("svg", { attr: { viewBox: "0 0 120 72", fill: "none" } });
  for (const x of [10, 46, 82]) svg.createSvg("rect", { attr: { x: String(x), y: "10", width: "28", height: "52", rx: "6", stroke: "currentColor", "stroke-width": "1.4" } });
  svg.createSvg("line", { attr: { x1: "16", y1: "22", x2: "32", y2: "22", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round" } });
  svg.createSvg("line", { attr: { x1: "52", y1: "22", x2: "68", y2: "22", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round" } });
  svg.createSvg("line", { attr: { x1: "88", y1: "22", x2: "104", y2: "22", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round", opacity: "0.45" } });
  // AI 起草时先问了一轮：先答题，免得以为没反应又建一次
  if (answer) emptyState(card, "新流程台有几道题等你答", { action: { label: "去答题", primary: true, run: answer } });
  else emptyState(card, text, { action: { label: "新建流程台", primary: true, run: newFlow } });
}

/** 刚换了看板 / 表格：下一次画完从这个方向滑进来（表格在右边） */
let viewSlide = 0;

export async function renderFlowPage(el: HTMLElement, flow: Flow, d: FlowPageDeps) {
  closeMoveMenu();
  closeDropdown();
  const { cards, trans } = await d.svc.loadCards(flow);
  el.addClass("lh-pf", "lh-pf3");
  const view = (d.app.loadLocalStorage(VIEW_KEY) as string | null) === "table" ? "table" : "board";
  const hideEmpty = d.app.loadLocalStorage(HIDE_KEY) === "1";
  const select = (c: LoadedCard, e?: { metaKey: boolean; ctrlKey: boolean }) => openFile(d.app, c.nav.path, !!e && (e.metaKey || e.ctrlKey));

  header(el, flow, d, cards, trans, view, hideEmpty);
  const body = el.createDiv({ cls: "lh-pf-body" });
  // 刚换了看板 / 表格：内容从翻的方向滑进来（ui/slide.ts）
  slideIn(body, viewSlide, "flow-view");
  viewSlide = 0;
  if (!cards.length) emptyState(body, "还没有卡片", { info: "也可用「记一笔」建卡" });
  if (view === "table") table(body, flow, d, cards, trans, select);
  else board(body, flow, d, cards, trans, select, hideEmpty);
  const arch = d.svc.archivedCards(flow, trans);
  if (arch.length) {
    const a = body.createDiv({ cls: "lh-meta lh-pf-archived" }).createEl("button", { cls: "ls-btn-text", text: `已归档 ${arch.length} 张`, attr: { type: "button", "aria-haspopup": "dialog" } });
    setIcon(a.createSpan({ cls: "ls-go-ic", attr: { "aria-hidden": "true" } }), "chevron-right");
    a.onclick = () => archiveTable(a, d, arch);
  }

  // 卡片换列：从原来的位置滑到新位置（减少动态效果时不动）
  const before = lastRects;
  window.requestAnimationFrame(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const now = new Map<string, DOMRect>();
    body.querySelectorAll<HTMLElement>("[data-key]").forEach((it) => {
      const r = it.getBoundingClientRect();
      now.set(it.dataset.key!, r);
      const old = before.get(it.dataset.key!);
      if (!old || reduce || (Math.abs(old.top - r.top) < 2 && Math.abs(old.left - r.left) < 2)) return;
      it.animate([{ transform: `translate(${old.left - r.left}px, ${old.top - r.top}px)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.2,.8,.2,1)" });
    });
    lastRects = now;
  });
}

/** 记下看板上各张卡片现在的位置，重画后滑过去 */
function rememberRects() {
  const rects = new Map<string, DOMRect>();
  document.querySelectorAll<HTMLElement>(".lh-pf-body [data-key]").forEach((it) => rects.set(it.dataset.key!, it.getBoundingClientRect()));
  lastRects = rects;
}

/** 上面：流程台切换（下拉）、节拍胶囊和卡住张数、看板 / 表格、⋯ 菜单（隐藏空列、流程.md、技能） */
function header(el: HTMLElement, flow: Flow, d: FlowPageDeps, cards: LoadedCard[], trans: Transition[], view: string, hideEmpty: boolean) {
  el.createEl("h1", { cls: "lh-page-title lh-pf-page-title", text: "流程台" });
  const head = el.createDiv({ cls: "lh-page-head lh-pf-head" });
  const left = head.createDiv({ cls: "lh-page-head-text" });
  const pick = left.createEl("button", { cls: "lh-pf-switch", attr: { "aria-label": "切换流程台", "aria-haspopup": "menu" } });
  pick.createSpan({ text: flow.title });
  setIcon(pick.createSpan({ cls: "lh-pf-switch-ic" }), "chevron-down");
  pick.onclick = () => {
    if (pick.getAttribute("aria-expanded") === "true") return closeDropdown();
    let current = true;
    const untrack = trackOverlay(pick.ownerDocument, () => { current = false; });
    void switchItems(flow, d, cards, trans).then((items) => {
      if (current && pick.isConnected) openDropdown(pick, items, { cls: "lh-pf-dd-switch", label: "切换流程台" });
    }).finally(untrack);
  };
  // 节拍胶囊（只读）；节奏和卡住张数只对写了节拍的流程算
  const stuck = flow.beat === null ? 0 : stuckCount(flow, cards, trans, d.today);
  const pace = left.createDiv({ cls: "lh-page-purpose lh-pf-pace" + (stuck ? " is-warn" : "") });
  const chip = pace.createEl("button", { cls: "lh-pf-beat ls-tag", attr: { type: "button", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-label": "设置节拍" } });
  chip.createSpan({ text: beatLabel(flow) });
  if (flow.beat !== null) {
    const pool = poolStep(flow);
    const completed = stays(trans).flatMap((s) => {
      const age = s.to ? diffDays(d.today, s.to) : -1;
      return s.to && s.step !== pool && age >= 0 && age < 28 ? [diffDays(s.to, s.from)] : [];
    });
    const detail = completed.length
      ? `最近 4 周平均 ${(completed.reduce((sum, n) => sum + n, 0) / completed.length).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 天推进一步`
      : "最近 4 周没有完成步骤的记录";
    tooltip(chip, detail);
  }
  setIcon(chip.createSpan({ cls: "lh-pf-beat-ic" }), "pencil");
  chip.onclick = () => toggleBeatPop(chip, flow, d);
  if (stuck) pace.createSpan({ text: `${stuck} 张卡住` });

  const acts = head.createDiv({ cls: "lh-page-actions lh-pf-tools" });
  const seg = acts.createDiv({ cls: "lh-seg", attr: { role: "tablist", "aria-label": "流程台视图" } });
  for (const [id, label, icon] of [["board", "看板", "kanban"], ["table", "表格", "table"]] as const) {
    const b = seg.createEl("button", { cls: "lh-seg-btn" + (view === id ? " is-on" : ""), attr: { type: "button", role: "tab", "aria-selected": String(view === id) } });
    setIcon(b.createSpan(), icon);
    b.createSpan({ text: label });
    b.onclick = () => {
      if (view === id) return;
      viewSlide = id === "table" ? 1 : -1;
      d.app.saveLocalStorage(VIEW_KEY, id);
      d.refresh();
    };
  }
  wireSeg(seg);
  // ⋯：隐藏空列（看板）、流程.md；「技能」只在流程.md 写了 技能: 时出现
  const more = acts.createEl("button", { cls: "ls-btn-icon lh-pf-more", attr: { type: "button", "aria-label": "更多操作", "aria-haspopup": "menu" } });
  setIcon(more.createSpan(), "more-horizontal");
  more.onclick = () => {
    if (more.getAttribute("aria-expanded") === "true") return closeDropdown();
    const items: DropdownItem[] = [];
    if (view === "board")
      items.push({ label: hideEmpty ? "显示空列" : "隐藏空列", onSelect: () => {
        d.app.saveLocalStorage(HIDE_KEY, hideEmpty ? null : "1");
        d.refresh();
      } });
    items.push({ label: "打开流程说明", onSelect: () => openFile(d.app, flow.path) });
    const skill = skillPath(flow);
    if (skill && d.app.vault.getFileByPath(skill)) items.push({ label: `技能：${flow.skill}`, onSelect: () => openFile(d.app, skill) });
    items.push({ label: "", separator: true }, {
      label: "归档流程台",
      onSelect: () => popup(more, "lh-pf-archive-pop", "归档流程台", (pop, close) => {
        pop.createDiv({ text: `把整个「${flow.title}」移到归档？` });
        const act = pop.createDiv({ cls: "lh-pf-beat-act" });
        act.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } }).onclick = () => close();
        const go = act.createEl("button", { cls: "ls-btn-primary", text: "归档", attr: { type: "button" } });
        go.onclick = () => {
          close();
          void archiveFlow(d.store, flow.name).then((dest) => {
            d.refresh();
            const msg = document.createDocumentFragment();
            msg.append(`已归档流程台「${flow.title}」 `);
            const undo = noticeButton(msg, "撤销");
            const notice = new Notice(msg, 10000);
            undo.onclick = (e) => {
              e.stopPropagation();
              undo.disabled = true;
              void unarchiveFolder(d.store, dest).then(() => {
                notice.hide();
                d.refresh();
              }).catch((err) => {
                undo.disabled = false;
                new Notice("撤销失败：" + (err as Error).message);
              });
            };
          }).catch((err) => new Notice("归档失败：" + (err as Error).message));
        };
      }, { alignEnd: true, sheet: isSheet() }),
    });
    openDropdown(more, items, { cls: "lh-pf-dd-more", label: "更多操作" });
  };
}

/** 切换菜单：每个流程台「N 张进行中 / k 张卡住」。当前这个用已经读好的卡；别的只在菜单打开时读一次它们的导航页（不跟着每次重画读） */
async function switchItems(flow: Flow, d: FlowPageDeps, cards: LoadedCard[], trans: Transition[]): Promise<DropdownItem[]> {
  const items: DropdownItem[] = [];
  for (const f of d.flows) {
    let n: { active: number; stuck: number } | null = null;
    try {
      n = f.name === flow.name ? flowCounts(f, cards, trans, d.today) : await otherCounts(f, d);
    } catch (e) {
      console.error("[咕咕] 流程台计数", e);
    }
    items.push({
      label: f.title,
      checked: f.name === flow.name,
      meta: n ? `${n.active} 张进行中` : undefined,
      pill: n?.stuck ? `${n.stuck} 张卡住` : undefined,
      onSelect: () => f.name !== flow.name && d.switchTo(f.name),
    });
  }
  items.push({ label: "", separator: true }, { label: "＋ 新流程台", onSelect: () => d.newFlow() });
  return items;
}

async function otherCounts(f: Flow, d: FlowPageDeps) {
  const { cards, trans } = await d.svc.loadCards(f);
  return flowCounts(f, cards, trans, d.today);
}

/** 节拍弹层（原型 beatPopHtml）：填天数（1–60）或勾「不固定」；保存只改 流程.md 的 节拍: 一行，写不进去就提示 */
let beatClosedAt = 0;
let beatClosedChip: HTMLElement | null = null;
function toggleBeatPop(chip: HTMLElement, flow: Flow, d: FlowPageDeps) {
  if (beatClosedChip === chip && performance.now() - beatClosedAt < 120) {
    beatClosedChip = null;
    return;
  }
  closeDropdown();
  chip.setAttribute("aria-expanded", "true");
  popup(chip, "lh-pf-beat-pop", "设置节拍", (pop, close) => {
    pop.createDiv({ cls: "lh-popup-title", text: "设置节拍" });
    const lab = pop.createEl("label", { text: "多少天出一篇" });
    const row = lab.createSpan({ cls: "lh-pf-beat-n" });
    const input = row.createEl("input", { attr: { type: "number", min: "1", max: "60", "aria-label": "节拍（天）" } });
    input.value = String(flow.beat ?? 14);
    row.createSpan({ text: "天" });
    const varLab = pop.createEl("label", { cls: "lh-pf-beat-var" });
    const cb = varLab.createEl("input", { attr: { type: "checkbox" } });
    varLab.appendText(" 不固定（有任务才做）");
    cb.checked = flow.beat === null;
    input.disabled = cb.checked;
    cb.onchange = () => {
      input.disabled = cb.checked;
    };
    const act = pop.createDiv({ cls: "lh-pf-beat-act" });
    act.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } }).onclick = () => close(true);
    const save = act.createEl("button", { cls: "ls-btn-primary", text: "记下", attr: { type: "button" } });
    save.onclick = () => {
      const n = cb.checked ? null : Number(input.value);
      save.disabled = true;
      void d.svc.setBeat(flow, n).then(
        () => {
          close(false);
          d.refresh();
        },
        (err) => {
          save.disabled = false;
          new Notice("节拍没存上：" + (err as Error).message);
        },
      );
    };
    pop.onkeydown = (e) => {
      if (e.key === "Enter" && e.target === input && !e.isComposing) save.click();
    };
  }, {
    sheet: isSheet(),
    onClose: () => {
      chip.setAttribute("aria-expanded", "false");
      beatClosedChip = chip;
      beatClosedAt = performance.now();
    },
  });
}

type Select = (c: LoadedCard, e?: { metaKey: boolean; ctrlKey: boolean }) => void;

/** 卡面：题目、属性小标签（课程、截止、字数）、在这一步几天、两行摘要 */
function cardEl(parent: HTMLElement, flow: Flow, c: LoadedCard, trans: Transition[], d: FlowPageDeps, select: Select) {
  const f = cardFace(flow, c, trans, d.today);
  const it = parent.createDiv({
    cls: "lh-pf-card ls-card-soft" + (f.stuck ? " is-stuck" : "") + (shelved(c) ? " is-shelved" : ""),
    attr: { "data-key": c.key, tabindex: "0", role: "button" },
  });
  const detail = [c.name, c.step, f.when, ...f.chips, f.stuck && "卡住", f.summary].filter(Boolean).join("\n");
  tooltip(it, detail, false);
  const top = it.createDiv({ cls: "lh-pf-card-top" });
  top.createSpan({ cls: "lh-pf-card-name", text: c.name });
  cardCopy(top, flow, c, d);
  if (f.chips.length || f.soon) {
    const chips = it.createDiv({ cls: "lh-pf-chips" });
    for (const x of f.chips) chips.createSpan({ cls: "lh-pf-chip ls-tag", text: x });
    if (f.soon) chips.createSpan({ cls: "ls-tag ls-tag-warn lh-pf-soon", text: "临近截止" });
  }
  if (f.when) {
    const when = it.createDiv({ cls: "lh-meta lh-pf-card-when", text: f.when });
    // 卡住：红色标签跟在「在这一步 N 天」后面（和原型 .tag.stuck 一样）
    if (f.stuck) when.createSpan({ cls: "ls-tag ls-tag-alert is-late", text: "卡住" });
  }
  if (f.summary) it.createDiv({ cls: "lh-pf-card-sum", text: f.summary });
  if (c.step === flow.steps[flow.steps.length - 1]?.name && c.nav.fm["步骤"]) {
    const done = it.createEl("button", { cls: "ls-btn-text lh-pf-card-done", text: "完成并归档", attr: { type: "button" } });
    done.onclick = (e) => {
      e.stopPropagation();
      popup(done, "lh-pf-archive-pop", "完成并归档", (pop, close) => {
        pop.createDiv({ text: `把「${c.name}」移到归档？` });
        if (recordEmpty(c.nav.text)) pop.createDiv({ cls: "lh-meta", text: "还没有记录。在 AI 里说「收工」可补记" });
        const act = pop.createDiv({ cls: "lh-pf-beat-act" });
        act.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } }).onclick = () => close();
        const go = act.createEl("button", { cls: "ls-btn-primary", text: "归档", attr: { type: "button" } });
        go.onclick = () => {
          go.disabled = true;
          close(false);
          rememberRects();
          void d.svc.archive(flow, c.nav.path, d.today).then(() => d.refresh()).catch((err) => new Notice("归档失败：" + (err as Error).message));
        };
      }, { sheet: isSheet() });
    };
  }
  it.onclick = (e) => {
    if (longPressed) { longPressed = false; return; }
    select(c, e);
  };
  it.onkeydown = (e) => {
    if (e.target !== it) return; // 卡内的按钮自己处理键盘
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      select(c);
    }
  };
  it.addEventListener("dragstart", (e) => {
    if (!it.draggable) { e.preventDefault(); return; }
    dragKey = c.key;
    e.dataTransfer?.setData("text/plain", c.name);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    window.requestAnimationFrame(() => it.addClass("is-dragging"));
  });
  it.addEventListener("dragend", () => {
    dragKey = null;
    clearDropLine();
    it.removeClass("is-dragging");
  });
  let press: ReturnType<typeof startTouchHold> | undefined;
  let pressId: number | undefined;
  let longPressed = false;
  // 按本次输入区分手指和鼠标，同一台 iPad 可随时接鼠标拖列。
  it.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary) return;
    it.draggable = e.pointerType === "mouse";
    longPressed = false;
    press?.cancel();
    press = undefined;
    if (it.draggable || e.button !== 0 || (e.target as Element).closest("button")) return;
    pressId = e.pointerId;
    press = startTouchHold(e, () => {
      if (!it.isConnected) return;
      longPressed = true;
      openMoveMenu(it, c, flow, d);
    }, 500);
  }, true);
  it.addEventListener("contextmenu", (e) => {
    if (!it.draggable && (press || longPressed)) e.preventDefault();
  });
  it.addEventListener("pointermove", (e) => {
    if (e.pointerId === pressId) press?.move(e);
  });
  const endPress = (e: PointerEvent) => {
    if (e.pointerId !== pressId) return;
    press?.cancel();
    press = undefined;
    pressId = undefined;
  };
  it.addEventListener("pointerup", endPress);
  it.addEventListener("pointercancel", endPress);
}

/** 卡片右上角的复制按钮：弹出「给 AI 接着做」的指令预览（点的时候按当前属性现算，电脑上带库的绝对路径，不写进文件），
 *  看一眼再点「复制」，贴进外部 AI 对话。挪卡靠拖到别的列（手机上长按卡片） */
function cardCopy(top: HTMLElement, flow: Flow, c: LoadedCard, d: FlowPageDeps) {
  const btn = top.createEl("button", { cls: "ls-btn-icon lh-pf-card-more", attr: { type: "button", "aria-label": "复制给 AI 接着做", draggable: "false" } });
  setIcon(btn, "clipboard-copy");
  tooltip(btn, "复制给 AI 接着做");
  btn.onpointerdown = (e) => e.stopPropagation(); // 不触发卡片长按挪动
  btn.onclick = (e) => {
    e.stopPropagation();
    void continuePrompt(flow, c, d).then((prompt) => openCopyPreview(btn, {
      title: "给 AI 接着做",
      text: prompt,
      notice: "已复制，贴给 AI 就能接着做这张卡",
    }));
  };
}

async function continuePrompt(flow: Flow, c: LoadedCard, d: FlowPageDeps) {
  const base = vaultBase(d.app);
  const text = (await d.store.read(c.nav.path).catch(() => null)) ?? c.nav.text;
  const env = { hasSetting: !!d.app.vault.getFileByPath(settingPath(flow)) };
  return continueInstruction(flow, c.nav.path, text, env, base);
}

/** 手机上长按卡片：选一步挪过去（触屏拖不动） */
function openMoveMenu(card: HTMLElement, c: LoadedCard, flow: Flow, d: FlowPageDeps) {
  closeMoveMenu();
  const menu = document.body.createDiv({ cls: "ls-surface lh-pf-move-menu", attr: { role: "dialog", "aria-label": "挪到", "data-state": "open" } });
  menu.createDiv({ cls: "lh-pf-move-title", text: "挪到" });
  for (const step of flow.steps) {
    const b = menu.createEl("button", { cls: "ls-btn-text", text: step.name, attr: { type: "button" } });
    if (step.name === c.step) b.disabled = true;
    b.onclick = () => {
      closeMoveMenu();
      void moveCard(d, flow, c, step.name).catch((err) => new Notice("移动失败：" + (err as Error).message));
    };
  }
  rovingGroup(menu, { selector: ":scope > button", orientation: "vertical", activateOnFocus: false });
  const r = card.getBoundingClientRect();
  menu.style.position = "fixed";
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const rawLeft = r.left + width > window.innerWidth - 8 ? r.right - width : r.left;
  const rawTop = r.bottom + height + 8 <= window.innerHeight - 8 ? r.bottom + 8 : r.top - height - 8;
  const finalLeft = Math.max(8, Math.min(rawLeft, window.innerWidth - width - 8));
  const finalTop = Math.max(8, Math.min(rawTop, window.innerHeight - height - 8));
  menu.style.left = `${finalLeft}px`;
  menu.style.top = `${finalTop}px`;
  const { side, origin } = computePopOrigin(r, { left: finalLeft, top: finalTop, width, height });
  menu.dataset.side = side;
  menu.style.setProperty("--ls-pop-origin", origin);
  let closed = false;
  let cleanupFocus: ((restore?: boolean) => void) | null = null;
  const scroll = () => dispose(false);
  const dispose = (refocus = false) => {
    if (closed) return;
    closed = true;
    untrack();
    document.removeEventListener("scroll", scroll, true);
    menu.remove();
    cleanupFocus?.(refocus);
    if (moveMenuCleanup === forceClose) moveMenuCleanup = null;
  };
  const forceClose = () => dispose(false);
  const untrack = trackOverlay(menu.ownerDocument, forceClose);
  document.addEventListener("scroll", scroll, true);
  cleanupFocus = setupOverlayFocus(menu, {
    trigger: card,
    onEscape: () => dispose(true),
    onOutside: () => dispose(false),
  });
  moveMenuCleanup = forceClose;
}

/** 把一张卡挪到某一步（拖到别的列、面板里点步骤都走这里） */
async function moveCard(d: FlowPageDeps, flow: Flow, c: LoadedCard, to: string) {
  const a = dropAction(flow, c, to);
  if (a.kind === "none") return;
  if (a.kind === "refuse") {
    new Notice(a.why);
    return;
  }
  rememberRects();
  await d.svc.move(flow, c.nav.path, a.step, d.today);
  d.refresh();
}

/** 看板：每一步一列（列头是张数），卡片能拖到别的列；每列底下「+ 新建」 */
function board(body: HTMLElement, flow: Flow, d: FlowPageDeps, cards: LoadedCard[], trans: Transition[], select: Select, hideEmpty: boolean) {
  const cols = columns(flow, cards, hideEmpty);
  // 手机宽度：列上面一排分页小圆点，跟着滚动
  const dots = body.createDiv({ cls: "lh-pf-dots", attr: { "aria-hidden": "true" } });
  cols.forEach((_, i) => dots.createEl("i", { cls: i ? "" : "is-on" }));
  const wrap = body.createDiv({ cls: "lh-pf-board" });
  wrap.addEventListener("scroll", () => {
    const first = wrap.querySelector<HTMLElement>(".lh-pf-colm");
    if (!first) return;
    const at = Math.round(wrap.scrollLeft / (first.offsetWidth + 12));
    dots.querySelectorAll("i").forEach((x, k) => x.toggleClass("is-on", k === at));
  });
  cols.forEach((col) => {
    const i = flow.steps.findIndex((s) => s.name === col.step);
    const cap = capLabel(i < 0 ? null : flow.steps[i].cap, col.cards);
    // 每一步一个颜色（天蓝、丁香、薄荷轮着来，flow.css）；不在流程里的步骤是虚线灰
    const el = wrap.createDiv({ cls: "lh-pf-colm" + (i < 0 ? " is-tone-x" : "") + (cap.over ? " is-over" : ""), attr: { "data-step": col.step } });
    const head = el.createDiv({ cls: "lh-pf-colm-head" });
    head.createSpan({ cls: "lh-pf-tag", text: col.step });
    head.createSpan({ cls: "lh-pf-colm-n" + (cap.over ? " is-over" : ""), text: cap.text });
    const list = el.createDiv({ cls: "lh-pf-colm-list" });
    for (const c of col.cards) cardEl(list, flow, c, trans, d, select);
    if (col.known) addNew(el, flow, d, col.step);
    // 拖进来
    el.addEventListener("dragover", (e) => {
      if (!dragKey) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      el.addClass("is-drop");
      const c = cards.find((x) => x.key === dragKey);
      const at = c ? dropIndex(flow, cards, c, col.step) : null;
      if (at === null) clearDropLine();
      else showDropLine(list, at);
    });
    el.addEventListener("dragleave", (e) => {
      if (!el.contains(e.relatedTarget as Node | null)) {
        el.removeClass("is-drop");
        clearDropLine();
      }
    });
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      el.removeClass("is-drop");
      clearDropLine();
      const c = cards.find((x) => x.key === dragKey);
      dragKey = null;
      if (c) void moveCard(d, flow, c, col.step).catch((err) => new Notice("移动失败：" + (err as Error).message));
    });
  });
}

/** 拖动时的插入线：只画在卡放下后真正会出现的位置（列里的顺序由文件决定，不按手放的位置）；放不下的不画 */
function clearDropLine() {
  document.querySelectorAll(".lh-pf-drop-line").forEach((x) => x.remove());
}
function showDropLine(list: HTMLElement, at: number) {
  clearDropLine();
  const line = createDiv({ cls: "lh-pf-drop-line" });
  const others = Array.from(list.querySelectorAll<HTMLElement>(".lh-pf-card:not(.is-dragging)"));
  list.insertBefore(line, others[at] ?? null);
}

/** 等属性缓存读到这个文件的属性（最多 2 秒） */
function metaReady(app: App, path: string): Promise<void> {
  const ready = () => {
    const f = app.vault.getFileByPath(path);
    return !!f && !!app.metadataCache.getFileCache(f)?.frontmatter;
  };
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      app.metadataCache.offref(ref);
      window.clearTimeout(timer);
      resolve();
    };
    const ref = app.metadataCache.on("changed", (f) => f.path === path && done());
    const timer = window.setTimeout(done, 2000);
  });
}

/** 列底下的「+ 新建」：点了变成输入框，回车建一张卡 */
function addNew(col: HTMLElement, flow: Flow, d: FlowPageDeps, step: string) {
  const b = col.createEl("button", { cls: "ls-btn-text lh-pf-new" });
  setIcon(b.createSpan(), "plus");
  b.createSpan({ text: "新建" });
  b.onclick = () => {
    b.hide();
    const inp = col.createEl("input", { cls: "lh-pf-new-input", attr: { type: "text", placeholder: "卡片名", enterkeyhint: "done" } });
    inp.focus();
    let busy = false;
    const done = async (save: boolean) => {
      if (busy) return;
      busy = true;
      const title = inp.value.trim();
      if (save && title) {
        try {
          const path = await d.svc.create(flow, step, title, d.today);
          await metaReady(d.app, path); // 看板按属性缓存找卡：缓存读到新卡再重画，不然新卡要等下次重画才出来
          d.refresh();
          return;
        } catch (e) {
          new Notice("新建失败：" + (e as Error).message);
        }
      }
      inp.remove();
      b.show();
    };
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) void done(true);
      if (e.key === "Escape") {
        e.stopPropagation();
        void done(false);
      }
    });
    inp.addEventListener("blur", () => void done(true));
  };
}

/** 表格：一行一张卡 */
function table(body: HTMLElement, flow: Flow, d: FlowPageDeps, cards: LoadedCard[], trans: Transition[], select: Select) {
  if (!cards.length) return;
  // 外层是白卡，里层横滑：手机上右边的渐隐只盖内容，不盖卡片边
  const wrap = body.createDiv({ cls: "lh-pf-table-card" }).createDiv({ cls: "lh-pf-table-wrap" });
  const t = wrap.createEl("table", { cls: "lh-pf-table" });
  const hr = t.createEl("thead").createEl("tr");
  const rows = cards.map((c) => ({ c, f: cardFace(flow, c, trans, d.today) }));
  // 一张卡都没有状态时不画「状态」列
  const chips = rows.some(({ f }) => f.chips.length);
  for (const h of ["名字", "步骤", ...(chips ? ["状态"] : []), "在这一步", "摘要"]) hr.createEl("th", { text: h });
  const tb = t.createEl("tbody");
  const order = new Map(flow.steps.map((s, i) => [s.name, i]));
  for (const { c, f } of rows.sort(({ c: a }, { c: b }) => (order.get(a.step) ?? 99) - (order.get(b.step) ?? 99) || a.name.localeCompare(b.name, "zh"))) {
    const tr = tb.createEl("tr", { cls: f.stuck ? "is-stuck" : "", attr: { "data-key": c.key, tabindex: "0" } });
    tooltip(tr, [c.name, c.step, f.when, ...f.chips, f.stuck && "卡住", f.summary].filter(Boolean).join("\n"));
    const name = tr.createEl("td", { cls: "lh-pf-td-name" });
    name.createSpan({ text: c.name });
    tr.createEl("td").createSpan({ cls: "lh-pf-tag", text: order.has(c.step) ? c.step : UNKNOWN_STEP });
    if (chips) tr.createEl("td", { text: f.chips.join("　") });
    tr.createEl("td", { cls: "lh-meta" + (f.stuck ? " is-late" : ""), text: f.stay });
    tr.createEl("td", { cls: "lh-pf-td-sum", text: f.summary });
    tr.onclick = (e) => select(c, e);
    tr.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        select(c);
      }
    };
  }
}
