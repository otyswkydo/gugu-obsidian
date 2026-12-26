// 时间轴上几件事时间重叠时怎么排，日视图和周视图同一套（排法参考 Google 日历）：
//   后开始、前一件的名字和时间已经露出来的：叠在上面，只从左边缩进一点。
//   开始时间差不多、会盖住名字的：左右错开，左边那件收窄、右边那件压在它上面。
//   同一时刻挤得太多，一格放不下的：最右边收成「+N」。
import { visibleSpan } from "./layout";

interface Timed { start: number; end: number }

/** 开始差这么多分钟（36px），前一件的名字和时间两行都露得出来，后一件可以直接叠上去 */
const NAME_GAP = 45;
/** 缩进最多几层，再深也不往右挪了 */
const MAX_DEPTH = 5;

export interface Place {
  /** 左右边，占这一列宽的几分之几（0–1）；缩进的部分另算 */
  from: number;
  to: number;
  /** 名字最多写到哪：右边被别的块压住的部分不写字 */
  text: number;
  /** 从左边缩进几层 */
  depth: number;
  /** 谁在上面 */
  layer: number;
  /** 左右错开的是同一组：要让出提醒那一条时整组一起让 */
  group: number;
  /** 从这一分钟起被叠上来的块盖住；没有是 null */
  cover: number | null;
}
export interface Fold<T> { blocks: T[]; start: number; end: number; place: Place }

/** 这么宽能左右错开几件：每件至少留 min 宽，不超过 cap 件 */
export const beside = (room: number, min: number, cap: number) => Math.max(1, Math.min(cap, Math.floor(room / min)));

/** max：左右错开的一组最多排几件（给出这组的事和往里缩了几层，窄的地方可以少排） */
export function layoutBlocks<T extends Timed>(blocks: T[], max: (group: T[], depth: number) => number): { places: Map<T, Place>; folds: Fold<T>[] } {
  const all = blocks.map((block) => {
    const [s, e] = visibleSpan(block.start, block.end);
    return { block, s, e, col: 0, rank: 0, depth: 0, layer: 0, group: -1 };
  }).sort((a, b) => a.s - b.s || b.e - a.e);
  type Node = (typeof all)[number];
  const overlap = (a: Node, b: Node) => a !== b && a.s < b.e && b.s < a.e;
  const near = (a: Node, b: Node) => overlap(a, b) && Math.abs(a.s - b.s) < NAME_GAP;

  // 先各占一列：第一条空出来的
  const until: number[] = [];
  for (const n of all) {
    const free = until.findIndex((end) => end <= n.s);
    n.col = free < 0 ? until.length : free;
    until[n.col] = n.e;
  }
  // 名字会互相盖住的连成一组
  const groups: Node[][] = [];
  for (const seed of all) {
    if (seed.group >= 0) continue;
    const members = [seed];
    seed.group = groups.length;
    for (const n of members) for (const other of all) if (other.group < 0 && near(n, other)) {
      other.group = seed.group;
      members.push(other);
    }
    groups.push(members);
  }

  // 已经露出名字、垫在下面的（别的组里早开始的）
  const under = (n: Node) => all.filter((m) => m.group !== n.group && overlap(m, n) && m.s < n.s);
  for (const n of all) n.depth = Math.min(MAX_DEPTH, Math.max(0, ...under(n).map((m) => m.depth + 1)));

  const places = new Map<T, Place>();
  const folds: Fold<T>[] = [];
  const folded = new Set<Node>();
  const lanes: number[] = [];
  groups.forEach((members, g) => {
    const cols = [...new Set(members.map((n) => n.col))].sort((a, b) => a - b);
    const most = max(members.map((n) => n.block), Math.max(...members.map((n) => n.depth)));
    const lane = lanes[g] = Math.min(cols.length, most);
    const base = Math.max(0, ...members.flatMap(under).map((m) => m.layer + 1));
    for (const n of members) {
      const rank = cols.indexOf(n.col);
      n.rank = Math.min(rank, lane - 1);
      n.layer = base + n.rank;
      if (cols.length > most && rank >= most - 1) folded.add(n);
    }
  });

  const placeOf = (n: Node): Place => {
    const lane = lanes[n.group];
    const over = groups[n.group].filter((m) => m.rank > n.rank && overlap(m, n));
    const to = over.length ? Math.min(1, (n.rank + 1.7) / lane) : 1;
    // 晚很多才压上来的只盖下半截，名字那几行不用让
    const beside = over.filter((m) => m.s - n.s < NAME_GAP).map((m) => m.rank / lane);
    const text = Math.min(to, ...beside);
    const later = all.filter((m) => m.layer > n.layer && overlap(m, n) && m.s - n.s >= NAME_GAP && (m.group !== n.group || m.rank / lane < text)).map((m) => m.s);
    return {
      from: n.rank / lane, to, text, depth: n.depth, layer: n.layer, group: n.group,
      cover: later.length ? Math.min(...later) : null,
    };
  };
  for (const n of all) if (!folded.has(n)) places.set(n.block, placeOf(n));
  // 收起来的按时间连着的一段一个「+N」；只有一件的不用收
  let run: Node[] = [];
  const flush = () => {
    if (run.length === 1) places.set(run[0].block, placeOf(run[0]));
    else if (run.length) folds.push({
      blocks: run.map((n) => n.block), start: run[0].s, end: Math.max(...run.map((n) => n.e)),
      place: { ...placeOf(run[0]), depth: Math.max(...run.map((n) => n.depth)) },
    });
    run = [];
  };
  for (const n of all.filter((x) => folded.has(x))) {
    if (run.length && (run[0].group !== n.group || n.s >= Math.max(...run.map((m) => m.e)))) flush();
    run.push(n);
  }
  flush();
  return { places, folds };
}
