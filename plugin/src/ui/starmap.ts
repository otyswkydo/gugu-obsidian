import { setIcon } from "obsidian";
import { labelSvg, tooltip } from "./tooltip";
// 星图（参考 learnharness 的知识图）：一页一颗星，页之间有关系就连一条细线，同一组的星聚成一团、后面衬一片同色的光。
// 放在固定高度的小框里；点星打开那一页，点空白处（或右上角按钮）到 Obsidian 的关系图谱里看全图。
// 纯计算（starLayout）可单测；mountStarMap 管 SVG 和悬浮提示。

export interface Star { id: string; label: string; group: string; detail: string; mark?: boolean }
export interface Placed { x: number; y: number }

/** 字符串 → 32 位种子；同样的输入每次排出同样的图 */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 实际分组：写了组的按组；没写组的按连在一起的一串分（一串一团），孤零零的几颗凑一团 */
export function starGroups(stars: Star[], edges: [string, string][]): string[] {
  const parent = new Map(stars.map((s) => [s.id, s.id]));
  const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
  for (const [a, b] of edges) if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  const linked = new Set(edges.flat());
  return stars.map((s) => s.group || (linked.has(s.id) ? "~" + find(s.id) : "~"));
}

/** 一组星自己排：力导向（互相排斥、连线拉近、轻轻往中间拉），结果缩进以 (0,0) 为心、半径 1 的圆里 */
function groupLayout(n: number, links: [number, number][], rand: () => number): Placed[] {
  if (n === 1) return [{ x: 0, y: 0 }];
  const p = Array.from({ length: n }, () => ({ x: rand() - 0.5, y: rand() - 0.5 }));
  const k = 1 / Math.sqrt(n);
  for (let it = 0; it < 200; it++) {
    const t = 0.1 * (1 - it / 200) + 0.005;
    const d = p.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      let dx = p[i].x - p[j].x, dy = p[i].y - p[j].y;
      if (!dx && !dy) { dx = (rand() - 0.5) * 1e-3; dy = (rand() - 0.5) * 1e-3; }
      const dist = Math.max(1e-3, Math.hypot(dx, dy)), f = (k * k) / dist;
      d[i].x += (dx / dist) * f; d[i].y += (dy / dist) * f; d[j].x -= (dx / dist) * f; d[j].y -= (dy / dist) * f;
    }
    for (const [a, b] of links) {
      const dx = p[a].x - p[b].x, dy = p[a].y - p[b].y, dist = Math.max(1e-3, Math.hypot(dx, dy)), f = (dist * dist) / k;
      d[a].x -= (dx / dist) * f; d[a].y -= (dy / dist) * f; d[b].x += (dx / dist) * f; d[b].y += (dy / dist) * f;
    }
    p.forEach((q, i) => {
      d[i].x -= q.x * 0.3; d[i].y -= q.y * 0.3;
      const len = Math.hypot(d[i].x, d[i].y);
      if (len > 0) { q.x += (d[i].x / len) * Math.min(len, t); q.y += (d[i].y / len) * Math.min(len, t); }
    });
  }
  const cx = p.reduce((a, q) => a + q.x, 0) / n, cy = p.reduce((a, q) => a + q.y, 0) / n;
  const r = Math.max(1e-3, ...p.map((q) => Math.hypot(q.x - cx, q.y - cy)));
  return p.map((q) => ({ x: (q.x - cx) / r, y: (q.y - cy) / r }));
}

/** 排星：每组先自己排成一团，再把各团放进格子（格子按框的宽高比分，团的大小跟星数开方走），位置略微错开不显得整齐。
 *  返回每颗星在 [0,1]×[0,1] 里的位置；aspect = 宽 / 高 */
export function starLayout(stars: Star[], edges: [string, string][], aspect = 2): Placed[] {
  const n = stars.length;
  if (!n) return [];
  const rand = rng(hash(stars.map((s) => s.id).join("|")));
  const of = starGroups(stars, edges);
  const groups = [...new Set(of)].sort((a, b) => of.filter((g) => g === b).length - of.filter((g) => g === a).length);
  const cols = Math.max(1, Math.min(groups.length, Math.round(Math.sqrt(groups.length * aspect))));
  const rows = Math.ceil(groups.length / cols);
  const cw = aspect / cols, ch = 1 / rows;
  const biggest = Math.max(...groups.map((g) => of.filter((x) => x === g).length));
  const out: Placed[] = new Array(n);
  groups.forEach((g, gi) => {
    const members = stars.map((_, i) => i).filter((i) => of[i] === g);
    const local = new Map(members.map((i, j) => [i, j]));
    const links = edges.map(([a, b]) => [local.get(stars.findIndex((s) => s.id === a)), local.get(stars.findIndex((s) => s.id === b))])
      .filter((e): e is [number, number] => e[0] !== undefined && e[1] !== undefined && e[0] !== e[1]);
    const pos = groupLayout(members.length, links, rand);
    const row = Math.floor(gi / cols), inRow = Math.min(cols, groups.length - row * cols);
    // 最后一行不满时居中
    const cx = ((gi % cols) + 0.5 + (cols - inRow) / 2) * cw + (rand() - 0.5) * cw * 0.2;
    const cy = (row + 0.5) * ch + (rand() - 0.5) * ch * 0.2;
    const r = 0.42 * Math.min(cw, ch) * Math.max(0.35, Math.sqrt(members.length / biggest));
    members.forEach((i, j) => { out[i] = { x: (cx + pos[j].x * r) / aspect, y: cy + pos[j].y * r }; });
  });
  return out;
}

/** 星团的光用分类色（styles/base.css --ls-cat-*）；不用信号红、信号黄 */
const HUES = ["purple", "cyan", "green", "orange", "blue"];
/** 标签最多给几颗星常显（连线最多的那些）；其余悬停看 */
const LABELS = 10;
let gradientId = 0;

/** 画星图。onOpen：点星；onGraph：点空白处或右上角按钮。返回清理函数 */
export function mountStarMap(box: HTMLElement, stars: Star[], edges: [string, string][], opts: { name: string; onOpen: (id: string) => void; onGraph?: () => void }) {
  box.addClass("lh-starmap");
  const svg = box.createSvg("svg", { attr: { role: "group" } });
  labelSvg(svg, opts.name);
  const degree = new Map(stars.map((s) => [s.id, 0]));
  for (const [a, b] of edges) { degree.set(a, (degree.get(a) ?? 0) + 1); degree.set(b, (degree.get(b) ?? 0) + 1); }
  const byDegree = [...stars].sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0));
  const short = (t: string) => (t.length > 10 ? t.slice(0, 10) + "…" : t);
  const of = starGroups(stars, edges);
  const groups = [...new Set(of)];
  const hue = (g: string) => HUES[groups.indexOf(g) % HUES.length];
  if (opts.onGraph) {
    const go = box.createEl("button", { cls: "ls-btn-icon lh-starmap-graph", attr: { type: "button", "aria-label": "在关系图谱里看" } });
    setIcon(go, "maximize-2");
    go.onclick = (e) => { e.stopPropagation(); opts.onGraph!(); };
    svg.addEventListener("click", (e) => { if (!(e.target as Element).closest("[data-star]")) opts.onGraph!(); });
  }
  let w = 0, h = 0;
  const draw = () => {
    const nw = box.clientWidth, nh = box.clientHeight;
    if (!nw || !nh || (nw === w && nh === h)) return;
    w = nw; h = nh;
    svg.empty();
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    const pad = 28;
    const pos = starLayout(stars, edges, (w - pad * 2) / Math.max(1, h - pad * 2)).map((q) => ({ x: pad + q.x * (w - pad * 2), y: pad + q.y * (h - pad * 2) }));
    const at = new Map(stars.map((s, i) => [s.id, pos[i]]));
    // 每团的范围：中心、光的半径、最低的那颗星（团名写在它下面）
    const nebs = groups.map((g) => {
      const mine = stars.filter((_, i) => of[i] === g).map((s) => at.get(s.id)!);
      const cx = mine.reduce((a, q) => a + q.x, 0) / mine.length, cy = mine.reduce((a, q) => a + q.y, 0) / mine.length;
      return { g, cx, cy, r: Math.max(48, ...mine.map((q) => Math.hypot(q.x - cx, q.y - cy) + 36)), bottom: Math.max(...mine.map((q) => q.y)) };
    });
    const boxes: { x0: number; x1: number; y0: number; y1: number }[] = [];
    // 团名（写了组的才有：知识的标签、经历的技能）先占位置
    const captions = nebs.filter((n) => !n.g.startsWith("~")).map((n) => {
      const text = short(n.g), tw = text.length * 11, y = Math.min(h - 10, n.bottom + 16);
      boxes.push({ x0: n.cx - tw / 2, x1: n.cx + tw / 2, y0: y - 8, y1: y + 8 });
      return { text, x: n.cx, y };
    });
    // 星的标签：连线多的先放，和已放的标签或别的星挤在一起就不放（悬停照样能看名字），最多 LABELS 个
    const labelAt = new Map<string, { right: boolean }>();
    for (const s of byDegree) {
      if (labelAt.size >= LABELS) break;
      const { x, y } = at.get(s.id)!;
      const tw = short(s.label).length * 11 + 6;
      // 先试右边；出框或挤着别的，再试左边
      for (const right of [true, false]) {
        const b = { x0: right ? x + 4 : x - 4 - tw, x1: right ? x + 4 + tw : x - 4, y0: y - 8, y1: y + 8 };
        const hit = b.x1 > w - 4 || b.x0 < 4 || boxes.some((o) => b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1) || pos.some((q) => q !== at.get(s.id) && q.x > b.x0 && q.x < b.x1 && q.y > b.y0 && q.y < b.y1);
        if (hit) continue;
        boxes.push(b);
        labelAt.set(s.id, { right });
        break;
      }
    }
    // 星云：每组在它的星的中心衬一片同色的光
    const defs = svg.createSvg("defs");
    nebs.forEach((n) => {
      const id = `lh-neb-${++gradientId}`;
      const grad = defs.createSvg("radialGradient", { attr: { id } });
      grad.createSvg("stop", { attr: { offset: "0%", class: `lh-neb-stop is-${hue(n.g)}`, "stop-opacity": "0.35" } });
      grad.createSvg("stop", { attr: { offset: "100%", class: `lh-neb-stop is-${hue(n.g)}`, "stop-opacity": "0" } });
      svg.createSvg("circle", { cls: "lh-neb", attr: { cx: n.cx, cy: n.cy, r: n.r, fill: `url(#${id})` } });
    });
    for (const c of captions) svg.createSvg("text", { cls: "lh-star-group", attr: { x: c.x, y: c.y, "text-anchor": "middle", "aria-hidden": "true" } }).textContent = c.text;
    for (const [a, b] of edges) {
      const p = at.get(a), q = at.get(b);
      if (p && q) svg.createSvg("line", { cls: "lh-star-link", attr: { x1: p.x, y1: p.y, x2: q.x, y2: q.y } });
    }
    // createSvg 的 cls 有几个类名就传数组：写成带空格的一串，Obsidian 会直接抛错（类型说明里写的可以，实际不行）
    stars.forEach((s, i) => {
      const { x, y } = pos[i];
      const g = svg.createSvg("g", { cls: s.mark ? ["lh-star", "is-mark"] : "lh-star", attr: { "data-star": s.id, role: "button", tabindex: "0", transform: `translate(${x},${y})` } });
      labelSvg(g, s.detail);
      const r = 2 + Math.min(3, Math.sqrt(degree.get(s.id) ?? 0));
      g.createSvg("circle", { cls: "lh-star-glow", attr: { r: r * 3 } });
      g.createSvg("circle", { cls: ["lh-star-dot", `is-${hue(of[i])}`], attr: { r } });
      g.createSvg("circle", { cls: "lh-star-hit", attr: { r: 12 } });
      const place = labelAt.get(s.id);
      if (place) {
        const right = place.right;
        const label = g.createSvg("text", { cls: "lh-star-label", attr: { x: right ? r + 4 : -(r + 4), y: 0, "text-anchor": right ? "start" : "end", "aria-hidden": "true" } });
        label.textContent = short(s.label);
      }
      const open = () => opts.onOpen(s.id);
      g.addEventListener("click", (e) => { e.stopPropagation(); open(); });
      g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      // 公共提示：鼠标悬停、键盘聚焦、手机长按都能先看名字和摘要（长按后不触发打开）
      tooltip(g as unknown as Element, s.detail);
    });
  };
  const observer = new ResizeObserver(() => { if (!box.isConnected) return observer.disconnect(); draw(); });
  observer.observe(box);
  draw();
  return () => observer.disconnect();
}
