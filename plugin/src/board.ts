// 主页的结构（2026-11-15，用户确认）：一页回答一个问题；每天的事在「今天」，每周、偶尔的事各有一页；
// 每件东西只在一页里编辑，「今天」是唯一汇总的地方，别的页之间不重复（最多一个数字，点了过去）。
//   今天：顶部（日期、签到、输入框）→ 今天的日程 · 待办 · 提醒（宽屏一行）→ 项目 → 收件箱
//   方向：画像、愿景、开放问题
//   工作台：在做（每个项目一张卡片）→ 路线图 · 想做和排队 · 经历
//   日历：日 / 周 / 月，整页宽
//   想法：想法、追问、作品、主题、随机卡片、知识（不显示数字）
//   复盘：计划和实际、学到一条、调整、下周最重要的 3 件
// 模块把卡片挂到某个区块上；区块属于一页。流程台的页在 src/flow/page.ts。
import type { HomeCard } from "./cards";
import type { Page } from "./host";

/** 侧栏里的页，按这个顺序，全部常驻（ADR-0007）；流程台另算，排在最后。手机上是顶部一排标签，今天在最前。页面没有副标题（docs/界面规则.md） */
export const PAGES: { id: Page; label: string; icon: string }[] = [
  { id: "today", label: "今天", icon: "sun" },
  { id: "work", label: "工作台", icon: "layout-dashboard" },
  { id: "calendar", label: "日历", icon: "calendar-days" },
  { id: "direction", label: "方向", icon: "compass" },
  { id: "nourish", label: "想法", icon: "sprout" },
  { id: "review", label: "复盘", icon: "line-chart" },
];

/** 界面规则（2026-11-15 第二版）：每个模块都是一张卡片；一页是卡片的网格（手机一列、宽屏两列，容器查询）。
 *  card = 普通卡片；group = 这一组里每一项自己是卡片（在做的项目），上面一行小标题，没有外框；bare = 页尾的一行链接 */
type Body = "card" | "group" | "bare";

export interface Column {
  id: string;
  label: string;
  /** Obsidian 图标名 */
  icon: string;
  /** 这一块还没有任何卡片在显示时的一句话 */
  empty: string;
  page: Page;
  body: Body;
  /** 内容宽（路线图、日历）：宽屏上占两列 */
  wide?: boolean;
  /** 靠别的数据才有内容的卡：空着的时候整张卡片不显示，有数据才出现（ADR-0007）。卡片没数据时要什么都不画。
   *  工作台的经历例外：电脑上没有经历也画空状态（「聊经历」），只有手机上空着才不显示 */
  hideEmpty?: boolean;
}

export const COLUMNS: Column[] = [
  { id: "onboarding", label: "开始", icon: "sparkles", empty: "", page: "today", body: "card", wide: true, hideEmpty: true },
  { id: "import", label: "导入", icon: "folder-input", empty: "", page: "today", body: "card", hideEmpty: true },
  { id: "events", label: "今天的日程", icon: "clock", empty: "", page: "today", body: "card", hideEmpty: true },
  { id: "todo", label: "待办", icon: "list-checks", empty: "—", page: "today", body: "card" },
  { id: "reminders", label: "提醒", icon: "bell", empty: "今天没有要做的提醒", page: "today", body: "card" },
  { id: "doing-today", label: "项目", icon: "flag", empty: "", page: "today", body: "card", hideEmpty: true },
  { id: "capture", label: "收件箱", icon: "inbox", empty: "", page: "today", body: "card", hideEmpty: true },
  { id: "openq", label: "开放问题", icon: "circle-help", empty: "还没有开放问题", page: "direction", body: "card" },
  { id: "values", label: "AI 看到的你", icon: "radar", empty: "", page: "direction", body: "card", hideEmpty: true },
  { id: "vision", label: "愿景", icon: "telescope", empty: "还没有愿景", page: "direction", body: "card" },
  { id: "portrait", label: "画像", icon: "user-round", empty: "还没有画像", page: "direction", body: "card" },
  { id: "portrait-changes", label: "待核对的变化", icon: "history", empty: "", page: "direction", body: "card", hideEmpty: true },
  { id: "doing", label: "在做", icon: "flag", empty: "没有在做的项目", page: "work", body: "group", wide: true },
  { id: "roadmap", label: "路线图", icon: "gantt-chart", empty: "", page: "work", body: "card", wide: true, hideEmpty: true },
  { id: "queue", label: "想做和排队", icon: "list-ordered", empty: "", page: "work", body: "card", wide: true, hideEmpty: true },
  { id: "experience", label: "经历", icon: "award", empty: "", page: "work", body: "card", wide: true, hideEmpty: true },
  { id: "calendar", label: "日历", icon: "calendar-days", empty: "—", page: "calendar", body: "card", wide: true },
  { id: "ideas", label: "想法", icon: "lightbulb", empty: "还没有想法卡", page: "nourish", body: "card" },
  { id: "qa", label: "追问", icon: "messages-square", empty: "", page: "nourish", body: "card", hideEmpty: true },
  { id: "works", label: "作品", icon: "clapperboard", empty: "", page: "nourish", body: "card" },
  { id: "reading", label: "随机卡片", icon: "book-open", empty: "", page: "nourish", body: "card", hideEmpty: true },
  { id: "topics", label: "主题", icon: "library", empty: "", page: "nourish", body: "card", hideEmpty: true },
  { id: "knowledge", label: "知识", icon: "network", empty: "", page: "nourish", body: "card", hideEmpty: true },
  { id: "report-entry", label: "", icon: "", empty: "", page: "review", body: "bare", wide: true },
  { id: "report-plans", label: "计划和实际", icon: "git-compare", empty: "", page: "review", body: "card", hideEmpty: true },
  { id: "report-top3", label: "下周最重要的 3 件", icon: "list-ordered", empty: "", page: "review", body: "card", hideEmpty: true },
  { id: "report-learned", label: "学到一条", icon: "lightbulb", empty: "", page: "review", body: "card", hideEmpty: true },
  { id: "report-adjust", label: "调整做法", icon: "sliders-horizontal", empty: "", page: "review", body: "card", hideEmpty: true },
  { id: "report-load", label: "最近 8 周", icon: "bar-chart-3", empty: "", page: "review", body: "card", hideEmpty: true },
];

/** 一页：卡片按 COLUMNS 的顺序排进网格；不认识的放最后，不会丢 */
export function pageLayout(page: Page, ids: string[]): { sections: string[] } {
  const known = COLUMNS.filter((c) => c.page === page && ids.includes(c.id)).map((c) => c.id);
  const extra = ids.filter((id) => !COLUMNS.some((c) => c.id === id));
  return { sections: [...known, ...extra] };
}

/** 模块显示两层（ADR-0007）：能直接上手的卡默认显示；靠别的数据才有内容的卡（hideEmpty）空着时不显示。
 *  用户在「调整模块」里收起的不画：区块按 column，今日状态里的心情、习惯按卡 id。
 *  "hero" 本身不认（会连日期、记一笔一起藏掉） */
export function shownCards<T extends { id: string; column: string }>(cards: T[], removed: string[]): T[] {
  const off = removed.filter((id) => id !== "hero");
  return cards.filter((c) => !off.includes(c.column) && !off.includes(c.id));
}

/** 不能收起的区块：新库的开始卡、导入卡（COLUMNS 里排在最前）；日期、记一笔在 hero 里，也收不了 */
export const PINNED_SECTIONS = ["onboarding", "import"];
export interface Board {
  hero: HomeCard[];
  columns: (Column & { cards: HomeCard[] })[];
}

export function layoutBoard(cards: HomeCard[], page: Page = "today"): Board {
  const sorted = [...cards].sort((a, b) => a.order - b.order);
  const all = COLUMNS.map((c) => ({ ...c, cards: [] as HomeCard[] }));
  const hero: HomeCard[] = [];
  for (const card of sorted) {
    if (card.column === "hero") hero.push(card);
    else (all.find((c) => c.id === card.column) ?? all[all.length - 1]).cards.push(card);
  }
  const columns = all.filter((c) => c.page === page);
  return { hero, columns };
}

/** 走 12/6/1 列便当盒的页（宽 ≥1100px 12 列、中 700–1099px 6 列、窄 <700px 单列）；日历和流程台保持全宽 */
export const BENTO_PAGES: ReadonlySet<Page> = new Set(["today", "work", "direction", "nourish", "review"]);

/** 每页至多一张深黑底主角卡（浅色深黑，深色提亮炭黑） */
const HERO_CARDS: ReadonlySet<string> = new Set(["checkin", "openq", "report-plans"]);

/** 任意页的卡片三级：主角卡用贴纸卡，收件箱用无框区，其余软卡 */
export const pageCardClass = (id: string): "ls-card-sticker" | "ls-card-flat" | "ls-card-soft" =>
  HERO_CARDS.has(id) ? "ls-card-sticker" : id === "capture" ? "ls-card-flat" : "ls-card-soft";
