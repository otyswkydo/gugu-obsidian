// 画时间轴（路线图、经历卡共用，样式参考 reui Gantt）：圆角框，表头两行（年份、月份，当月写成小胶囊），
// 行与行之间一道细线；每段一根细条（淡色底、进度实色），重叠的才分上下层；今天一条红竖线、顶上一个圆点；
// 项目截止日一条虚竖线、顶上一面小旗（逾期的标红）。数据见 roadmap.ts 的 timeline()。
import { setIcon } from "obsidian";
import { tooltip } from "../../ui/tooltip";
import { monthOffset, type Timeline } from "./roadmap";

/** 原型每月约 180px，宽屏等比例拉伸以保留横向滚动 */
const MONTH_W = 180;
/** 一层高 32，细条高 20 居中 */
const LANE = 32;
const TOP = 6;
/** 表头：年份一行 24 + 月份一行 28 */
const HEAD = 52;

/** 点击、回车、空格都打开（项目名和细条共用） */
function pressable(el: HTMLElement, open: () => void) {
  el.setAttrs({ role: "button", tabindex: "0" });
  el.onclick = open;
  el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } };
}

/** names：左边要不要名字栏（路线图一个项目一行要，经历全放一行不要）。
 *  scrollTo：today = 今天放在中间（路线图）；latest = 最近的一段贴着右边（经历，往回看）。
 *  返回 toToday：滚回今天（卡头「回到今天」用） */
export function drawTimeline(el: HTMLElement, r: Timeline, opts: { name: string; open: (path: string) => void; scrollTo: "today" | "latest"; names: boolean }) {
  // 左边名字一列固定不动，右边时间轴横向滚（不用 sticky 盖在半透明卡片上，滚动时不会出现一块底色）
  const wrap = el.createDiv({ cls: "lh-rm-wrap" + (opts.names ? "" : " no-names") });
  const names = opts.names ? wrap.createDiv({ cls: "lh-rm-names" }) : null;
  const scroll = wrap.createDiv({ cls: "lh-rm-scroll", attr: { role: "region", "aria-label": opts.name, tabindex: "0" } });
  const x = (day: number) => (monthOffset(r.months, day) / r.months.length) * 100;
  const grid = scroll.createDiv({ cls: "lh-rm" });
  grid.style.setProperty("--lh-rm-width", `${r.months.length * MONTH_W}px`);
  const rowPair = (h: number, cls = "") => {
    const n = names?.createDiv({ cls: "lh-rm-name " + cls });
    const t = grid.createDiv({ cls: "lh-rm-track " + cls });
    if (n) n.style.height = `${h}px`;
    t.style.height = `${h}px`;
    return { n, t };
  };
  // 第一行：年份（每年从它的第一个月起，字吸在可见区左缘）
  const years = rowPair(24, "lh-rm-marker-row").t;
  r.months.forEach((m, i) => {
    if (i && !m.key.endsWith("-01")) return;
    const end = r.months.findIndex((n, j) => j > i && n.key.endsWith("-01"));
    const y = years.createDiv({ cls: "lh-rm-year" });
    y.createSpan({ cls: "lh-rm-month-text", text: m.key.slice(0, 4) });
    y.style.left = `${x(m.at)}%`;
    y.style.width = `${((end < 0 ? r.months.length : end) - i) * (100 / r.months.length)}%`;
  });
  const head = rowPair(28, "lh-rm-months");
  const nowIdx = r.months.findIndex((m) => r.today >= m.at && r.today < m.at + m.days);
  r.months.forEach((m, i) => {
    const c = head.t.createDiv({ cls: "lh-rm-month" + (i === nowIdx ? " is-now" : "") });
    c.createSpan({ cls: "lh-rm-month-text", text: `${+m.key.slice(5)}月` });
    c.style.left = `${x(m.at)}%`;
    c.style.width = `${100 / r.months.length}%`;
  });
  let latest = 0;
  for (const row of r.rows) {
    const { n, t } = rowPair(row.lanes * LANE);
    t.style.setProperty("--lh-proj", `var(--lh-c-${row.color}, var(--lh-accent))`);
    if (n) {
      n.style.setProperty("--lh-proj", `var(--lh-c-${row.color}, var(--lh-accent))`);
      n.createSpan({ cls: "ls-cat-dot lh-rm-dot", attr: { "aria-hidden": "true" } });
      const shown = row.status === "完成" ? `${row.title} ✓` : row.title;
      const label = n.createSpan({ cls: "lh-rm-label lh-link-text", text: shown, attr: { "aria-label": row.status === "完成" ? `${row.title}（做完了）` : row.title } });
      tooltip(label, row.title);
      pressable(label, () => opts.open(row.path));
    }
    for (const b of row.bars) {
      latest = Math.max(latest, b.to + 1);
      // 卡片上放短名（去掉括号，放不下用 …）；悬停看全名、起止、进度（或另写的说明）；点了打开这一块的文件
      const tip = b.tip ?? [b.name, b.range, b.progress && `行动 ${b.progress}`].filter(Boolean).join("\n");
      const bar = t.createDiv({ cls: "lh-rm-bar" + (b.current ? " is-current" : "") + (b.done ? " is-done" : ""), attr: { "aria-label": tip } });
      // 进度「做完/总数」画成条里左边一段实色
      const [done, total] = (b.progress ?? "").split("/").map(Number);
      if (total > 0 && done > 0) bar.createDiv({ cls: "lh-rm-bar-fill" }).style.width = `${Math.min(100, (done / total) * 100)}%`;
      if (!opts.names) bar.createSpan({ cls: "ls-cat-dot lh-rm-dot", attr: { "aria-hidden": "true" } });
      bar.createSpan({ cls: "lh-rm-bar-text", text: b.name.replace(/\s*[（(].*$/, "") });
      bar.style.left = `calc(${x(b.from)}% + 1px)`;
      bar.style.width = `max(14px, calc(${x(b.to + 1) - x(b.from)}% - 2px))`;
      bar.style.top = `${TOP + b.lane * LANE}px`;
      if (b.color) bar.style.setProperty("--lh-proj", `var(--lh-c-${b.color}, var(--lh-c-${b.tint ?? "blue"}))`);
      tooltip(bar, tip);
      pressable(bar, () => opts.open(b.path ?? row.path));
    }
    if (row.due) {
      const tip = row.due.late ? `${row.due.label}，已逾期` : row.due.label;
      // 今天线紧挨在右边时旗子画到左边，不压在线上
      const near = r.today >= row.due.day && r.today - row.due.day < 3;
      const mark = t.createDiv({ cls: "lh-rm-due" + (row.due.late ? " is-late" : "") + (near ? " is-near-now" : ""), attr: { role: "img", "aria-label": `${row.title} ${tip}` } });
      mark.style.left = `${x(row.due.day + 0.5)}%`;
      setIcon(mark.createSpan({ cls: "lh-rm-due-flag" }), "flag");
      tooltip(mark, tip);
    }
  }
  // 每月 1 日一条竖线（按天比例对齐）
  for (const m of r.months) grid.createDiv({ cls: "lh-rm-gridline" }).style.left = `${x(m.at)}%`;
  const now = grid.createDiv({ cls: "lh-rm-today" });
  now.style.left = `${x(r.today)}%`;
  now.style.top = `${HEAD}px`;
  now.setAttr("aria-label", "今天");
  const toToday = (smooth: boolean) => scroll.scrollTo({ left: Math.max(0, now.offsetLeft - scroll.clientWidth / 2), behavior: smooth ? "smooth" : "auto" });
  // 打开时滚到今天附近（路线图），或让最近的一段贴着右边（经历）
  window.requestAnimationFrame(() => {
    if (opts.scrollTo === "today") return toToday(false);
    scroll.scrollLeft = Math.max(0, (x(Math.max(latest, r.today)) / 100) * grid.offsetWidth - scroll.clientWidth + 48);
  });
  return { toToday: () => toToday(true) };
}

/** 卡头的「回到今天」：时间轴滚回今天（路线图、经历卡共用） */
export function todayButton(ctx: { headerSlot(draw: (bar: HTMLElement) => void): void }, go: () => void) {
  ctx.headerSlot((bar) => {
    const b = bar.createEl("button", { cls: "ls-btn-text lh-rm-to-today", text: "回到今天", attr: { type: "button" } });
    b.onclick = go;
  });
}
