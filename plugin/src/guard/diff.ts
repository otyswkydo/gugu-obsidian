/** 和 SequenceMatcher(None, a, b, autojunk=False) 一样，区间按 Unicode 码点计。 */
type Opcode = ["equal" | "replace" | "insert" | "delete", number, number, number, number];
type Range = [number, number, number, number];

// 后缀自动机把在 b 中结束位置相同的子串归到一个状态。
interface State {
  length: number;
  link: number;
  firstEnd: number;
  next: Map<string, number>;
}

function longestMatch(a: string[], b: string[], [lo, hi, start, end]: Range): [number, number, number] {
  const states: State[] = [{ length: 0, link: -1, firstEnd: -1, next: new Map() }];
  let last = 0;
  for (let j = start; j < end; j++) {
    const current = states.length;
    states.push({ length: states[last].length + 1, link: 0, firstEnd: j, next: new Map() });
    const char = b[j];
    let p = last;
    while (p >= 0 && !states[p].next.has(char)) {
      states[p].next.set(char, current);
      p = states[p].link;
    }
    if (p >= 0) {
      const q = states[p].next.get(char)!;
      if (states[q].length === states[p].length + 1) {
        states[current].link = q;
      } else {
        // 拆出来的短后缀和原状态共享最早的结束位置。
        const clone = states.length;
        states.push({ ...states[q], length: states[p].length + 1, next: new Map(states[q].next) });
        while (p >= 0 && states[p].next.get(char) === q) {
          states[p].next.set(char, clone);
          p = states[p].link;
        }
        states[q].link = states[current].link = clone;
      }
    }
    last = current;
  }

  let state = 0, length = 0;
  let ai = lo, bj = start, size = 0;
  for (let i = lo; i < hi; i++) {
    const char = a[i];
    while (state && !states[state].next.has(char)) {
      state = states[state].link;
      length = states[state].length;
    }
    const next = states[state].next.get(char);
    if (next === undefined) { length = 0; continue; }
    state = next;
    length++;
    // 同长度时保留 a 中先遇到的块；firstEnd 选 b 中最早的块。
    if (length > size) {
      size = length;
      ai = i - size + 1;
      bj = states[state].firstEnd - size + 1;
    }
  }
  return [ai, bj, size];
}

export function opcodes(old: string, current: string): Opcode[] {
  const a = [...old], b = [...current];
  const ranges: Range[] = [[0, a.length, 0, b.length]];
  const blocks: [number, number, number][] = [];
  while (ranges.length) {
    const range = ranges.pop()!;
    const [lo, hi, start, end] = range;
    const [ai, bj, size] = longestMatch(a, b, range);
    if (!size) continue;
    blocks.push([ai, bj, size]);
    if (lo < ai && start < bj) ranges.push([lo, ai, start, bj]);
    if (ai + size < hi && bj + size < end) ranges.push([ai + size, hi, bj + size, end]);
  }
  blocks.sort((x, y) => x[0] - y[0]);
  blocks.push([a.length, b.length, 0]);
  const result: Opcode[] = [];
  let i = 0, j = 0;
  for (const [ai, bj, size] of blocks) {
    if (i < ai || j < bj) result.push([i === ai ? "insert" : j === bj ? "delete" : "replace", i, ai, j, bj]);
    if (size) {
      const last = result[result.length - 1];
      if (last?.[0] === "equal") { last[2] += size; last[4] += size; }
      else result.push(["equal", ai, ai + size, bj, bj + size]);
    }
    i = ai + size;
    j = bj + size;
  }
  return result;
}
