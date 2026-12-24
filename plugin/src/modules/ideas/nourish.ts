import { localDate } from "../../day";
import { rovingGroup } from "../../ui/focus";
import { wireSeg } from "../../ui/segSlide";
import { slideIn, stepDir } from "../../ui/slide";
import { openFile } from "../../ui/open";
import { snapWindow } from "../../ui/snapWindow";
import { tooltip } from "../../ui/tooltip";
// 想法页的作品和主题。
import { Notice, setIcon, type App, type TFile } from "obsidian";
import { P } from "../../paths";
import { createVaultFileCache } from "../../files";
import type { CardContext, HomeModule } from "../../cards";
import { isIndex } from "../../files";
import { mustBeLocal } from "../../store";
import { setFrontmatter } from "../../frontmatter";
import { topicEntries, mountBubbles } from "./bubbles";
import { knowledge } from "./knowledge";
import { openTypeEditor } from "./typeEditor";
import { openRecord } from "../../ui/recordModal";
import { NEXT, WORKS_DIR, WORK_STATES, type WorkStatus, isWorkNote, kindOf, normalizeWorkTypes, parseRating, queryWorks, sameWorkTitle, setRating, type WorkQuery, type WorkRow, appendWorkThought, isEmptyWork, newWork, workPath, workStatus, workTitle } from "./works";

let pendingFinished: string | null = null;
/** 作品卡当前的页签（卡片重画时保留；没选过时打开在看，没有在看就打开第一个有作品的） */
let worksTab: WorkStatus | null = null;
/** 刚换了页签：下一次画完页签下面的内容从这个方向滑进来 */
let worksSlide = 0;
let finishedQuery: WorkQuery = { sort: "date", desc: true };
const RATINGS = [1, 2, 3, 4, 5];
const reduceMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** 1–5 星；再点当前分数 = 清空 */
function stars(parent: HTMLElement, cur: number | null, onPick: (n: number | null) => void) {
  const box = parent.createSpan({ cls: "lh-stars", attr: { role: "radiogroup", "aria-label": "评分" } });
  for (const n of RATINGS) {
    const on = cur !== null && n <= cur;
    const exact = cur === n;
    // 没评到的是空心星（AUD-16）
    const b = box.createEl("button", {
      cls: "lh-star" + (on ? " is-on" : ""),
      text: on ? "★" : "☆",
      attr: { type: "button", role: "radio", "aria-checked": String(exact), "data-state": on ? "on" : "off", "aria-label": `${n} 星` },
    });
    tooltip(b, cur === null ? `评为 ${n} 星` : cur === n ? "清除评分" : `评为 ${n} 星`);
    b.onclick = () => onPick(cur === n ? null : n);
  }
  rovingGroup(box, { selector: ":scope > button", orientation: "horizontal", activateOnFocus: false });
}

const creatingWork = new WeakSet<CardContext["store"]>();

async function works(el: HTMLElement, ctx: CardContext) {
  const files = ctx.app.vault.getMarkdownFiles().filter((f) => isWorkNote(f.path));
  const st = (f: TFile) => workStatus(ctx.app.metadataCache.getFileCache(f)?.frontmatter?.["状态"]);
  const types = normalizeWorkTypes(ctx.plugin.settings?.workTypes);
  const kinds = types.map((t) => t.name);
  const kindName = (f: TFile) => kindOf(ctx.app.metadataCache.getFileCache(f)?.frontmatter?.["类型"], types);
  // 加一部想看的
  const add = el.createDiv({ cls: "lh-works-add" });
  const name = add.createEl("input", { cls: "lh-input", attr: { type: "text", placeholder: "＋ 作品", enterkeyhint: "done" } });
  const kind = add.createEl("select", { cls: "dropdown", attr: { "aria-label": "类型" } });
  for (const k of kinds) kind.createEl("option", { value: k, text: k });
  // 编辑作品类型放卡头（和别的卡的铅笔一个位置），添加行只留名字、类型、添加
  ctx.headerSlot((bar) => {
    const editBtn = bar.createEl("button", { cls: "ls-btn-icon lh-col-action lh-type-edit", attr: { type: "button", "aria-label": "编辑作品类型" } });
    setIcon(editBtn, "pencil");
    editBtn.onclick = () => openTypeEditor(editBtn, ctx);
  });
  const addButton = add.createEl("button", { cls: "ls-btn-primary", text: "添加" });
  const create = async () => {
    const n = name.value.trim();
    const selectedKind = kind.value;
    if (!n || !selectedKind || creatingWork.has(ctx.store)) return;
    // 在「在看」页签添加就直接是在看，其余是想看；加完切到它所在的页签，免得看不到
    const status: WorkStatus = worksTab === "在看" ? "在看" : "想看";
    creatingWork.add(ctx.store);
    addButton.disabled = true;
    try {
      const path = workPath(n, selectedKind);
      const title = path.slice(path.lastIndexOf("/") + 1, -3);
      if (ctx.app.vault.getMarkdownFiles().some((f) => isWorkNote(f.path) && sameWorkTitle(f.basename, title)) ||
          !(await ctx.store.update(path, (cur) => (cur === null ? newWork(selectedKind, ctx.today, status) : null)))) {
        return new Notice("已经有这一部了");
      }
    } catch (error) {
      return new Notice((error as Error).message);
    } finally {
      creatingWork.delete(ctx.store);
      addButton.disabled = false;
    }
    name.value = "";
    worksTab = status;
    ctx.refresh();
  };
  name.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) void create();
  });
  addButton.onclick = () => void create();
  function workList(status: WorkStatus) {
    const snap = snapWindow(el, `works:${status}`, { rows: 6, grow: true });
    const { win, content } = snap;
    win.setAttr("tabindex", "0");
    win.setAttr("role", "region");
    win.setAttr("aria-label", `${status}的作品`);
    content.addClass("lh-list", "lh-works");
    return snap;
  }
  function renderRows(box: HTMLElement, list: TFile[], s: WorkStatus) {
    for (const f of list) {
      const row = box.createDiv({ cls: "lh-item lh-work" });
      row.dataset.path = f.path;
      const title = workTitle(f.basename);
      const t = row.createSpan({ cls: "lh-link-text lh-work-name", text: title });
      t.onclick = () => openFile(ctx.app, f);
      const hasKind = !!ctx.app.metadataCache.getFileCache(f)?.frontmatter?.["类型"];
      const next = NEXT[s];
      if (hasKind) row.createSpan({ cls: next ? "lh-meta" : "lh-pill ls-tag", text: kindName(f) });
      if (!next) {
        row.addClass("lh-finished-row");
        stars(row, parseRating(ctx.app.metadataCache.getFileCache(f)?.frontmatter?.["评分"]), async (n) => {
          try { await ctx.store.update(f.path, (cur) => (cur === null ? null : setRating(cur, n))); } catch (e) { new Notice("保存失败：" + (e as Error).message); }
          ctx.refresh();
        });
        const w = row.createEl("button", { cls: "ls-btn-icon lh-work-write lh-fr-act", attr: { type: "button", "aria-label": "写感想" } });
        tooltip(w, "写感想");
        setIcon(w, "pencil-line");
        w.onclick = () => writeThought(ctx, f, w);
        continue;
      }
      const b = row.createEl("button", { cls: "ls-btn-text lh-work-next", text: next === "在看" ? "开始看" : "看完了" });
      b.onclick = async () => {
        try {
          await ctx.store.update(f.path, (cur) => (cur === null ? null : setFrontmatter(cur, next === "看完" ? { 状态: next, 日期: ctx.today } : { 状态: next })));
        } catch (e) {
          return new Notice("保存失败：" + (e as Error).message);
        }
        // 自己写的改动不会触发卡片重画（view.ts changed 跳过 isOwnWrite），这里自己重画；开始看了就跳到在看
        if (next === "看完") pendingFinished = f.path;
        worksTab = next;
        ctx.refresh();
      };
    }
  }
  // 刚看完的那部：评分和一句感想放在添加行下面（不跟着行走，换页签也还在）
  if (pendingFinished) {
    const f = files.find((x) => x.path === pendingFinished);
    if (f && st(f) === "看完") showFinishedQuestion(el.createDiv({ cls: "lh-work-ask" }), f, ctx);
    else pendingFinished = null;
  }
  // 三组分页签：想看、在看、看完（带数，按看的先后排），一次只看一组；看完那组才有搜索和筛选（用户定）。只认这三种状态，「已整理」等不出现
  const groups = WORK_STATES.map((s) => ({ s, list: files.filter((f) => st(f) === s).sort((a, b) => b.stat.mtime - a.stat.mtime) }));
  if (!groups.some((g) => g.list.length)) return;
  // 只在没选过时挑默认页签；空的页签也能点开（显示空状态，在上面添加）
  if (!worksTab) worksTab = (groups.find((g) => g.s === "在看" && g.list.length) ?? groups.find((g) => g.list.length)!).s;
  const tabs = el.createDiv({ cls: "lh-seg lh-works-tabs", attr: { role: "tablist", "aria-label": "作品分组" } });
  for (const g of groups) {
    const on = g.s === worksTab;
    const b = tabs.createEl("button", { cls: on ? "is-on" : "", attr: { type: "button", role: "tab", "aria-selected": String(on) } });
    b.createSpan({ text: g.s });
    b.createSpan({ cls: "lh-works-tab-n", text: String(g.list.length) });
    b.onclick = () => {
      if (worksTab === g.s) return;
      worksSlide = stepDir(WORK_STATES.indexOf(worksTab!), WORK_STATES.indexOf(g.s));
      worksTab = g.s;
      ctx.refresh();
    };
  }
  wireSeg(tabs);
  // 换页签：页签下面的内容从翻的方向滑进来（ui/slide.ts）。下面都是同步画完的，等这一轮画完再收集
  const dir = worksSlide;
  worksSlide = 0;
  if (dir) queueMicrotask(() => {
    const after: HTMLElement[] = [];
    for (let n = tabs.nextElementSibling; n; n = n.nextElementSibling) if (n instanceof HTMLElement) after.push(n);
    slideIn(after, dir, "works-tabs");
  });
  const { s, list } = groups.find((g) => g.s === worksTab)!;
  if (s !== "看完") {
    const { content: box, fit } = workList(s);
    if (!list.length) box.createDiv({ cls: "ls-empty", text: `还没有${s}的作品` });
    renderRows(box, list, s);
    fit();
    return;
  }
  const rowOf = (f: TFile): WorkRow => {
    const fm = ctx.app.metadataCache.getFileCache(f)?.frontmatter;
    return { name: workTitle(f.basename), kind: kindName(f), rating: parseRating(fm?.["评分"]), date: String(fm?.["日期"] ?? "") };
  };
  const byPath = new Map(list.map((f) => [rowOf(f), f]));
  const bar = el.createDiv({ cls: "lh-works-bar" });
  const search = bar.createEl("input", { cls: "lh-input", attr: { type: "search", enterkeyhint: "search", placeholder: "搜索", "aria-label": "搜索看完的作品" } });
  search.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      search.blur();
    }
  };
  search.value = finishedQuery.search ?? "";
  const kindSel = bar.createEl("select", { cls: "dropdown", attr: { "aria-label": "类型筛选" } });
  kindSel.createEl("option", { value: "", text: "全部类型" });
  for (const k of kinds) kindSel.createEl("option", { value: k, text: k });
  kindSel.value = finishedQuery.kind ?? "";
  const ratingSel = bar.createEl("select", { cls: "dropdown", attr: { "aria-label": "评星筛选" } });
  ratingSel.createEl("option", { value: "", text: "全部评星" });
  for (const n of RATINGS) ratingSel.createEl("option", { value: String(n), text: "★".repeat(n) });
  ratingSel.value = finishedQuery.rating == null ? "" : String(finishedQuery.rating);
  const sortBtn = bar.createEl("button", { cls: "ls-btn-text", attr: { type: "button" } });
  const label = () => `${finishedQuery.sort === "rating" ? "评分" : "日期"}${finishedQuery.desc === false ? " ↑" : " ↓"}`;
  sortBtn.setText(label());
  const { content: list2, win, fit } = workList(s);
  const apply = () => {
    finishedQuery = { ...finishedQuery, search: search.value, kind: kindSel.value || undefined, rating: ratingSel.value ? Number(ratingSel.value) : null };
    const shown = queryWorks([...byPath.keys()], finishedQuery).map((r) => byPath.get(r)!);
    win.scrollTop = 0;
    list2.empty();
    if (!shown.length) list2.createDiv({ cls: "ls-empty", text: "没有符合的作品" });
    renderRows(list2, shown, s);
    fit();
    sortBtn.setText(label());
  };
  search.oninput = apply; kindSel.onchange = apply; ratingSel.onchange = apply;
  // 循环：日期↓ → 日期↑ → 评分↓ → 评分↑
  sortBtn.onclick = () => {
    const { sort, desc } = finishedQuery;
    finishedQuery = sort === "rating" ? (desc === false ? { ...finishedQuery, sort: "date", desc: true } : { ...finishedQuery, desc: false }) : desc === false ? { ...finishedQuery, sort: "rating", desc: true } : { ...finishedQuery, desc: false };
    apply();
  };
  apply();
}

/** 写感想：弹窗写一段，记进作品页当天的日期一节 */
function writeThought(ctx: CardContext, f: TFile, trigger: HTMLElement, onSaved?: () => void) {
  openRecord(ctx.app, {
    title: `《${workTitle(f.basename)}》感想`,
    placeholder: "写下感想",
    hint: "记进作品页",
    submit: async (text) => {
      await mustBeLocal(ctx.store, f.path, "iCloud 文件还没下载下来");
      const ok = await ctx.store.update(f.path, (cur) => (cur === null ? null : appendWorkThought(cur, ctx.today, text)));
      // 作品页在弹窗打开后被同步或改名移走：报错留住弹窗里的字
      if (!ok) throw new Error("找不到作品页，先复制内容再重试");
      if (onSaved) onSaved(); else ctx.refresh();
    },
  }, trigger);
}

function showFinishedQuestion(box: HTMLElement, f: TFile, ctx: CardContext) {
  const title = workTitle(f.basename);
  // 只放书名、星和「写感想」（用户定：不要说明文字）
  box.createSpan({ cls: "lh-work-ask-name", text: `《${title}》` });
  const rate = box.createSpan({ cls: "lh-works-rate" });
  const drawStars = (cur: number | null) => {
    rate.empty();
    stars(rate, cur, async (n) => {
      try { await ctx.store.update(f.path, (t) => (t === null ? null : setRating(t, n))); drawStars(n); } catch (e) { new Notice("保存失败：" + (e as Error).message); }
    });
  };
  drawStars(parseRating(ctx.app.metadataCache.getFileCache(f)?.frontmatter?.["评分"]));
  const r = box.createDiv({ cls: "lh-work-reply" });
  const write = r.createEl("button", { cls: "ls-btn", text: "写感想", attr: { type: "button", "aria-haspopup": "dialog" } });
  const skip = r.createEl("button", { cls: "ls-btn-text", text: "不写", attr: { type: "button" } });
  write.focus();
  write.onclick = () => writeThought(ctx, f, write, () => {
    pendingFinished = null;
    r.empty();
    r.createDiv({ cls: "lh-result-line", text: `✓ 记在《${title}》里了`, attr: { role: "status", "aria-live": "polite" } });
    window.setTimeout(() => ctx.refresh(), 1800);
  });
  skip.onclick = async () => {
    try {
      await mustBeLocal(ctx.store, f.path, "iCloud 文件还没下载下来");
      const body = await ctx.app.vault.cachedRead(f);
      if (isEmptyWork(body, f.basename)) await ctx.app.vault.trash(f, false);
      pendingFinished = null;
      ctx.refresh();
    } catch (e) { new Notice("操作失败：" + (e as Error).message); }
  };
}

const loadTopicCounts = createVaultFileCache((_path: string, text: string) => topicEntries(text));

/** 主题页的条目数按 (路径, mtime, size) 记住：没改的不再读盘 */
export const topicCounts = (app: App, files: TFile[]): Promise<number[]> => loadTopicCounts(app, files);

/** 一个主题一页，按最后修改时间排列。 */
async function topics(el: HTMLElement, ctx: CardContext) {
  // 只看 Obsidian 索引里的（在索引里就在本机），不再每次列目录
  const files = ctx.app.vault.getMarkdownFiles().filter((f) => {
    if (f.parent?.path !== P.topics || isIndex(f.path)) return false;
    const type = ctx.app.metadataCache.getFileCache(f)?.frontmatter?.["类型"];
    return !type || type === "主题";
  });
  if (!files.length) return;
  files.sort((a, b) => b.stat.mtime - a.stat.mtime || a.basename.localeCompare(b.basename, "zh"));
  const byName = new Map(files.map(f => [f.basename, f]));
  const counts = await topicCounts(ctx.app, files);
  const topics = files.map((f, i) => ({ name: f.basename, count: counts[i], updated: localDate(new Date(f.stat.mtime)) }));
  const box = el.createDiv({ cls: "lh-bubble-chart" });
  mountBubbles(box, topics, (name) => {
    const f = byName.get(name);
    if (f) openFile(ctx.app, f);
  }, { reduceMotion, cacheKey: `${el.closest(".is-narrow") ? "narrow" : "wide"}:${topics.map((t) => t.name + t.count).join("|")}` });
}

export const nourish: HomeModule = {
  id: "nourish",
  cards: [
    { id: "works", column: "works", order: 10, watches: (p) => p.startsWith(WORKS_DIR + "/"), render: works },
    { id: "topics", column: "topics", order: 10, watches: (p) => p.startsWith(P.topics + "/"), render: topics },
    { id: "knowledge", column: "knowledge", order: 10, watches: (p) => p.startsWith(P.knowledge + "/"), render: knowledge },
  ],
};
