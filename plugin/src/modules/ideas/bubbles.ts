import { labelSvg } from "../../ui/tooltip";
import { hideTooltip, showTooltip } from "../../ui/tooltip";
// 主题气泡（原型 mountThoughtBubbles 的移植）：圆按篇数定半径，互不重叠、限在框内；拖动时被拖的那个不动，别的让开。
// 纯计算（bound / separate / maxOverlap / settle / radiusFactor / bubbleRadius / bubbleLabel）可单测；mountBubbles 管 SVG、动画和悬浮提示。
export interface Node { x: number; y: number; r: number; vx?: number; vy?: number }

/** 圆边离框留的空（描边不贴边被裁，AUD-29） */
const EDGE = 2;
/** 把圆心限在 [r+EDGE, size-r-EDGE] 内 */
export function bound(n: Node, width: number, height: number) {
  n.x = Math.min(width - n.r - EDGE, Math.max(n.r + EDGE, n.x));
  n.y = Math.min(height - n.r - EDGE, Math.max(n.r + EDGE, n.y));
}

/** 一轮两两推开；pinned 不动，另一个让它。返回 nodes 本身 */
export function separate<T extends Node>(nodes: T[], width: number, height: number, pinned: T | null = null, pad = 0.8): T[] {
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      let dx = b.x - a.x, dy = b.y - a.y;
      if (!dx && !dy) dx = 0.001;
      const dist = Math.hypot(dx, dy), gap = a.r + b.r + pad - dist;
      if (gap <= 0) continue;
      const left = a === pinned ? 0 : b === pinned ? 1 : 0.5, right = 1 - left;
      dx *= gap / dist; dy *= gap / dist;
      a.x -= dx * left; a.y -= dy * left; b.x += dx * right; b.y += dy * right;
      bound(a, width, height); bound(b, width, height);
    }
  }
  return nodes;
}

/** 最严重的重叠深度（≤0 表示都分开了） */
export function maxOverlap(nodes: Node[]): number {
  let max = -Infinity;
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) max = Math.max(max, nodes[i].r + nodes[j].r - Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y));
  return Math.max(0, max === -Infinity ? 0 : max);
}

/** 半径系数：所有圆面积合计占框的 72%，半径 = 系数 × √篇数 */
export function radiusFactor(width: number, height: number, total: number): number {
  return Math.sqrt((width * height * 0.72) / (Math.PI * Math.max(1, total)));
}

/** 一个主题的半径：系数 × √篇数，但不超过短边的一半（只有一两个主题时圆不会比框还大，AUD-29） */
export function bubbleRadius(width: number, height: number, total: number, count: number): number {
  return Math.min(radiusFactor(width, height, total) * Math.sqrt(count), Math.min(width, height) / 2 - EDGE);
}

/** 直接放到最终位置：多次松弛，卡住就随机重来，取重叠最小的一次 */
export function settle<T extends Node>(nodes: T[], width: number, height: number, rand: () => number = Math.random): T[] {
  const scatter = () => { for (const n of nodes) { n.x = n.r + rand() * Math.max(0, width - 2 * n.r); n.y = n.r + rand() * Math.max(0, height - 2 * n.r); } };
  let best = nodes.map((n) => [n.x, n.y]), bestOver = maxOverlap(nodes);
  for (let attempt = 0; attempt < 10 && bestOver > 0.02; attempt++) {
    if (attempt) scatter();
    for (let i = 0; i < 450; i++) separate(nodes, width, height);
    const over = maxOverlap(nodes);
    if (over < bestOver) { bestOver = over; best = nodes.map((n) => [n.x, n.y]); }
  }
  nodes.forEach((n, i) => { [n.x, n.y] = best[i]; n.vx = n.vy = 0; });
  return nodes;
}

/** 圆少（6 个以内）又大的时候，框里摆不下就一起缩，缩到能互相分开为止；圆多时原来的面积比例本来就摆得下 */
export function fitRadii(radii: number[], width: number, height: number): number[] {
  if (radii.length < 2 || radii.length > 6) return radii;
  // 固定的随机数：同样的框和篇数每次一样大
  let seed = 1;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let k = 1;
  for (; k > 0.4; k *= 0.96) {
    const nodes = radii.map((r) => ({ r: r * k, x: r * k + rand() * Math.max(0, width - 2 * r * k), y: r * k + rand() * Math.max(0, height - 2 * r * k) }));
    if (maxOverlap(settle(nodes, width, height, rand)) <= 0.02) break;
  }
  return radii.map((r) => r * k);
}

export interface Squeezed { x: number; y: number; /** 整体缩小系数 */ k: number; /** 挤压变形（沿被推开的方向压扁一点） */ sx: number; sy: number }
/** 悬停时邻居被挤开（原型 squeeze）：ai 放大 grow 倍，别的圆往外让；让不开的邻居整体缩小 4% 再试，最多 8 轮。
 *  返回每个圆的新位置、缩小系数和压扁量；被悬停的那个位置不动。不改传进来的 nodes */
export function squeezeLayout(nodes: Node[], ai: number, width: number, height: number, grow = 1.25): Squeezed[] {
  const T = nodes.map((n) => ({ x: n.x, y: n.y, r: n.r, k: 1 }));
  T[ai].r = nodes[ai].r * grow;
  const reach = (t: { r: number; k: number }) => t.r * t.k;
  for (let pass = 0; pass < 8; pass++) {
    for (let it = 0; it < 60; it++)
      for (let i = 0; i < T.length; i++)
        for (let j = i + 1; j < T.length; j++) {
          const a = T[i], b = T[j];
          let dx = b.x - a.x, dy = b.y - a.y;
          if (!dx && !dy) dx = 0.001;
          const dist = Math.hypot(dx, dy), gap = reach(a) + reach(b) + 2 - dist;
          if (gap <= 0) continue;
          const left = i === ai ? 0 : j === ai ? 1 : 0.5, right = 1 - left;
          dx *= gap / dist; dy *= gap / dist;
          a.x -= dx * left; a.y -= dy * left; b.x += dx * right; b.y += dy * right;
          for (const t of [a, b]) {
            const rr = reach(t) + EDGE;
            t.x = Math.min(width - rr, Math.max(rr, t.x)); t.y = Math.min(height - rr, Math.max(rr, t.y));
          }
        }
    let worst = 0;
    for (let i = 0; i < T.length; i++) for (let j = i + 1; j < T.length; j++) worst = Math.max(worst, reach(T[i]) + reach(T[j]) + 2 - Math.hypot(T[i].x - T[j].x, T[i].y - T[j].y));
    if (worst <= 0.3) break;
    T.forEach((t, i) => { if (i !== ai) t.k *= 0.96; });
  }
  return T.map((t, i) => {
    if (i === ai) return { x: nodes[i].x, y: nodes[i].y, k: grow, sx: 1, sy: 1 };
    const dx = t.x - nodes[i].x, dy = t.y - nodes[i].y, len = Math.hypot(dx, dy);
    return { x: t.x, y: t.y, k: t.k, sx: len > 0.5 ? 1 - 0.08 * Math.abs(dx / len) : 1, sy: len > 0.5 ? 1 - 0.08 * Math.abs(dy / len) : 1 };
  });
}

/** 12px 字的大致宽度：英文数字按 7px，别的按 12px */
const textWidth = (s: string) => [...s].reduce((w, c) => w + (c <= "\u00ff" ? 7 : 12), 0);
/** 圆里的字：放得下写全名，否则两行（前 3 字一行），再小只留前 2 字。第二行放不下时两行都写满，还放不下就省略；全名在悬停提示和无障碍名称里 */
export function bubbleLabel(name: string, r: number): string[] {
  if (name.length * 12 <= r * 1.6) return [name];
  if (r < 22) return [name.slice(0, 2)];
  const room = 2 * Math.sqrt(r * r - 12 * 12); // 两行字上下各占 12px，圆在那里的宽度
  if (textWidth(name.slice(3)) <= room) return [name.slice(0, 3), name.slice(3)];
  const chars = [...name];
  const fit = (list: string[], width: number) => { let n = 0, w = 0; while (n < list.length && (w += textWidth(list[n])) <= width) n++; return n; };
  const first = fit(chars, room), rest = chars.slice(first);
  return [chars.slice(0, first).join(""), textWidth(rest.join("")) <= room ? rest.join("") : rest.slice(0, fit(rest, room - 12)).join("") + "…"];
}

export function topicEntries(page: string): number {
  const lines = page.split(/\r?\n/u);
  const mark = lines.indexOf("<!-- 以下由脚本生成，不要手改 -->");
  return mark < 0 ? 0 : lines.slice(mark + 1).filter(line => /^- \[\[[^\]]+\]\]/u.test(line)).length;
}

export interface BubbleTopic { name: string; count: number; updated: string }
const NS = "http://www.w3.org/2000/svg";
const layouts = new Map<string, { width: number; height: number; positions: number[][] }>();

/** 挂到 box 里（box 要有宽高比）。返回卸载函数。reduceMotion 为真时直接放终位，不播动画 */
export function mountBubbles(box: HTMLElement, topics: BubbleTopic[], onOpen: (name: string, el: SVGGElement) => void, opts: { reduceMotion: () => boolean; cacheKey: string }): () => void {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "lh-bubbles"); svg.setAttribute("role", "group"); labelSvg(svg, "想法主题");
  box.prepend(svg);
  const total = topics.reduce((s, t) => s + Math.max(1, t.count), 0);
  const nodes = topics.map((t) => {
    const el = document.createElementNS(NS, "g");
    el.setAttribute("data-topic", t.name); el.setAttribute("role", "button"); el.setAttribute("tabindex", "0"); labelSvg(el, topicDetail(t));
    const circle = el.appendChild(document.createElementNS(NS, "circle"));
    const text = el.appendChild(document.createElementNS(NS, "text")); text.setAttribute("aria-hidden", "true");
    svg.appendChild(el);
    return { el, circle, text, t, x: 0, y: 0, r: 0, vx: 0, vy: 0 };
  });
  function topicDetail(t: (typeof topics)[number]) {
    return `${t.name}\n${t.count} 篇`;
  }
  let gone = false, seen = false;
  const observer = new ResizeObserver(() => resize());
  /** 页面重画后 svg 被移出文档：停掉动画帧、计时器和观察器，之后任何回调都不再画 */
  const dispose = () => {
    if (gone) return;
    gone = true;
    observer.disconnect(); cancelAnimationFrame(frame); frame = 0; clearTimeout(holdTimer); clearTimeout(squeezeTimer);
    hideTip(); svg.remove();
  };
  /** 进过文档、现在不在了 = 已被重画掉 */
  const orphaned = () => { if (svg.isConnected) seen = true; return seen && !svg.isConnected; };
  let width = 0, height = 0, frame = 0, started = 0, steps = 0, holdTimer = 0, active: (typeof nodes)[number] | null = null;
  let drag: { node: (typeof nodes)[number]; id: number; x: number; y: number; moved: boolean; held: boolean } | null = null;
  const draw = () => { for (const n of nodes) n.el.style.transform = `translate(${n.x}px,${n.y}px)${n === active ? " scale(1.25)" : ""}`; };
  let squeezeTimer = 0;
  /** 悬停时邻居挤开、压扁，120ms 后弹回圆形（reduceMotion 只放大不挤） */
  const applySqueeze = (n: (typeof nodes)[number]) => {
    clearTimeout(squeezeTimer);
    if (opts.reduceMotion()) return;
    const out = squeezeLayout(nodes, nodes.indexOf(n), width, height);
    nodes.forEach((m, i) => {
      const t = out[i];
      m.el.style.transform = m === n ? `translate(${m.x}px,${m.y}px) scale(${t.k})` : `translate(${t.x}px,${t.y}px) scale(${t.sx * t.k},${t.sy * t.k})`;
    });
    squeezeTimer = window.setTimeout(() => nodes.forEach((m, i) => { if (m !== n) m.el.style.transform = `translate(${out[i].x}px,${out[i].y}px) scale(${out[i].k})`; }), 120);
  };
  const hideTip = () => { for (const n of nodes) hideTooltip(n.el); };
  const showTip = (n: (typeof nodes)[number]) => showTooltip(n.el, topicDetail(n.t));
  const release = () => { clearTimeout(squeezeTimer); if (!active) return; active.el.classList.remove("is-active"); active = null; draw(); };
  const squeeze = (n: (typeof nodes)[number]) => {
    if (active === n || !svg.classList.contains("settled")) return;
    release(); active = n; n.el.classList.add("is-active");
    draw(); applySqueeze(n);
  };
  const finish = () => {
    settle(nodes, width, height);
    draw(); svg.classList.add("settled");
    layouts.set(opts.cacheKey, { width, height, positions: nodes.map((n) => [n.x, n.y]) });
  };
  const tick = (now: number) => {
    frame = 0;
    if (gone || orphaned()) return dispose();
    const pinned = drag?.moved ? drag.node : null;
    let speed = 0;
    for (const n of nodes) {
      if (n === pinned) continue;
      const g = steps < 42 ? 0.0018 : 0;
      n.vx = (n.vx + (width / 2 - n.x) * g) * 0.76; n.vy = (n.vy + (height / 2 - n.y) * g) * 0.76;
      speed = Math.max(speed, Math.hypot(n.vx, n.vy)); n.x += n.vx; n.y += n.vy; bound(n, width, height);
    }
    for (let i = 0; i < 8; i++) separate(nodes, width, height, pinned);
    draw(); steps++;
    if (!drag && (now - started >= 3700 || (steps > 52 && speed < 0.05 && maxOverlap(nodes) < 0.04))) finish();
    else frame = requestAnimationFrame(tick);
  };
  const start = () => {
    cancelAnimationFrame(frame); frame = 0;
    started = performance.now(); steps = 0; release(); svg.classList.remove("settled");
    if (opts.reduceMotion() && !drag) finish(); else frame = requestAnimationFrame(tick);
  };
  const scatter = () => { for (const n of nodes) { n.x = n.r + Math.random() * Math.max(0, width - 2 * n.r); n.y = n.r + Math.random() * Math.max(0, height - 2 * n.r); n.vx = n.vy = 0; } };
  const resize = () => {
    if (gone || orphaned()) return dispose();
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height || (width === rect.width && height === rect.height)) return;
    width = rect.width; height = rect.height; drag = null; clearTimeout(holdTimer); hideTip();
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const radii = fitRadii(nodes.map((n) => bubbleRadius(width, height, total, Math.max(1, n.t.count))), width, height);
    for (const [i, n] of nodes.entries()) {
      n.r = radii[i];
      n.circle.setAttribute("r", String(n.r));
      const { text } = n;
      const lines = bubbleLabel(n.t.name, n.r);
      while (text.firstChild) text.removeChild(text.firstChild);
      lines.forEach((l, i) => {
        const ts = document.createElementNS(NS, "tspan");
        ts.setAttribute("x", "0"); ts.setAttribute("y", lines.length > 1 ? (i ? "6" : "-6") : "0"); ts.textContent = l; text.appendChild(ts);
      });
    }
    const saved = layouts.get(opts.cacheKey);
    if (saved && saved.width === width && saved.height === height && saved.positions.length === nodes.length) {
      cancelAnimationFrame(frame); frame = 0;
      nodes.forEach((n, i) => { [n.x, n.y] = saved.positions[i]; });
      draw(); svg.classList.add("settled");
    } else { scatter(); draw(); start(); }
  };
  const hit = (e: Event) => { const g = (e.target as Element).closest?.("[data-topic]"); return nodes.find((n) => n.el === g); };
  const end = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag; drag = null; clearTimeout(holdTimer); hideTip();
    if (!d.moved && !d.held && e.type === "pointerup") onOpen(d.node.t.name, d.node.el);
    if (d.moved) start();
  };
  svg.addEventListener("pointerdown", (e) => {
    if (drag || e.button !== 0) return;
    const node = hit(e); if (!node) return;
    drag = { node, id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, held: false };
    hideTip(); squeeze(node);
    if (e.pointerType === "touch") holdTimer = window.setTimeout(() => { drag!.held = true; showTip(node); }, 450);
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener("pointermove", (e) => {
    if (!drag) {
      const node = e.pointerType === "mouse" ? hit(e) : undefined;
      if (node) { squeeze(node); showTip(node); } else { hideTip(); release(); }
      return;
    }
    if (drag.id !== e.pointerId) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    clearTimeout(holdTimer); hideTip(); drag.moved = true;
    const rect = svg.getBoundingClientRect(), n = drag.node;
    n.x = e.clientX - rect.left; n.y = e.clientY - rect.top; n.vx = n.vy = 0; bound(n, width, height);
    if (opts.reduceMotion()) { for (let i = 0; i < 10; i++) separate(nodes, width, height, n); draw(); } else if (!frame) start();
  });
  svg.addEventListener("pointerleave", () => { hideTip(); release(); });
  svg.addEventListener("contextmenu", (e) => { if (drag || hit(e)) e.preventDefault(); });
  svg.addEventListener("focusin", (e) => { const n = hit(e); if (n) { squeeze(n); showTip(n); } });
  svg.addEventListener("focusout", () => { hideTip(); release(); });
  svg.addEventListener("pointerup", end); svg.addEventListener("pointercancel", end); svg.addEventListener("lostpointercapture", end);
  svg.addEventListener("keydown", (e) => { const n = hit(e); if (n && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(n.t.name, n.el); } });
  observer.observe(svg);
  resize();
  return dispose;
}
