import { labelSvg, tooltip } from "./tooltip";
// 方向页的小图：多边形雷达（「AI 看到的你」的问卷、AI 观察两张）。纯 SVG / div，不引依赖。
// 形状对齐最终原型：两张一样大（380×200），有网格和辐线；AI 观察没结论的轴标「暂无结论」。
const NS = "http://www.w3.org/2000/svg";

/** values：画像结论加权（没结论的轴标「暂无结论」）；delta：价值观问卷和个人平均的差值（中间那圈是平均） */
export type RadarKind = "values" | "delta";
export interface RadarAxis { name: string; ratio: number; tip?: string }
interface Preset { w: number; h: number; cx: number; cy: number; r: number; labelR: number; rings: number[] }
const PRESET: Record<RadarKind, Preset> = {
  values: { w: 380, h: 200, cx: 190, cy: 100, r: 72, labelR: 86, rings: [0.33, 0.66, 1] },
  delta: { w: 380, h: 200, cx: 190, cy: 100, r: 72, labelR: 86, rings: [0.5, 1] },
};

export interface RadarShape {
  w: number; h: number; cx: number; cy: number;
  grid: string[];
  spokes: { x: number; y: number }[];
  poly: string;
  points: { x: number; y: number; zero: boolean; tip: string }[];
  labels: { x: number; y: number; anchor: "start" | "middle" | "end"; lines: string[]; zero: boolean; tip: string }[];
}

/** 雷达的几何：纯函数，第 0 轴在正上方，顺时针 */
export function radarShape(axes: RadarAxis[], kind: RadarKind): RadarShape {
  const { w, h, cx, cy, r, labelR, rings } = PRESET[kind];
  const n = axes.length;
  const at = (i: number, rad: number): [number, number] => {
    const t = ((i * 360) / n - 90) * (Math.PI / 180);
    return [+(cx + rad * Math.cos(t)).toFixed(1), +(cy + rad * Math.sin(t)).toFixed(1)];
  };
  const points = axes.map((a, i) => {
    const [x, y] = at(i, r * Math.max(0, Math.min(1, a.ratio)));
    return { x, y, zero: a.ratio <= 0, tip: a.tip ?? "" };
  });
  return {
    w, h, cx, cy,
    grid: rings.map((k) => axes.map((_, i) => at(i, r * k).join(",")).join(" ")),
    spokes: axes.map((_, i) => { const [x, y] = at(i, r); return { x, y }; }),
    poly: points.map((p) => `${p.x},${p.y}`).join(" "),
    points,
    labels: axes.map((a, i) => {
      const [x, y] = at(i, labelR);
      const zero = a.ratio <= 0 && kind === "values";
      return { x, y, anchor: Math.abs(x - cx) < 1 ? "middle" : x < cx ? "end" : "start", lines: zero ? [a.name, "暂无结论"] : [a.name], zero, tip: a.tip ?? "" };
    }),
  };
}

export function radar(el: HTMLElement, label: string, axes: RadarAxis[], kind: RadarKind): void {
  const s = radarShape(axes, kind);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${s.w} ${s.h}`);
  svg.setAttribute("class", `ls-radar is-${kind}`);
  svg.setAttribute("role", "group");
  labelSvg(svg, `${label}：${axes.map((a) => `${a.name} ${Math.round(a.ratio * 100)}%`).join("，")}`);
  const add = (tag: string, attrs: Record<string, string>, text?: string, tip?: string, parent: Element = svg) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text) e.textContent = text;
    if (tip) tooltip(e, tip);
    parent.appendChild(e);
    return e;
  };
  for (const g of s.grid) add("polygon", { class: "ls-radar-grid", points: g });
  for (const p of s.spokes) add("line", { class: "ls-radar-grid", x1: String(s.cx), y1: String(s.cy), x2: String(p.x), y2: String(p.y) });
  add("polygon", { class: "ls-radar-shape", points: s.poly });
  for (const p of s.points) if (!p.zero || kind !== "values") add("circle", { class: "ls-radar-pt", cx: String(p.x), cy: String(p.y), r: "3" }, undefined, p.tip);
  s.labels.forEach((l) => {
    const t = add("text", { class: "ls-radar-label" + (l.zero ? " is-zero" : ""), x: String(l.x), y: String(l.y), "text-anchor": l.anchor, "dominant-baseline": "middle" }, l.lines.length === 1 ? l.lines[0] : undefined, l.tip);
    if (l.lines.length > 1) l.lines.forEach((line, i) => add("tspan", { x: String(l.x), dy: i === 0 ? "-0.4em" : "1.2em" }, line, undefined, t));
  });
  el.appendChild(svg);
}
