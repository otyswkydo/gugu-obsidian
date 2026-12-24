// 每个修改区间都用旧快照的行号定位。保留行尾，末行有没有换行也是内容。
interface Edit { start: number; end: number; text: string }

function edits(base: string[], other: string[]): Edit[] {
  let start = 0, end = base.length, tail = other.length;
  while (start < end && start < tail && base[start] === other[start]) start++;
  while (end > start && tail > start && base[end - 1] === other[tail - 1]) { end--; tail--; }
  const rows = Array.from({ length: end - start + 1 }, () => new Uint32Array(tail - start + 1));
  for (let i = end - 1; i >= start; i--) {
    for (let j = tail - 1; j >= start; j--) {
      const x = i - start, y = j - start;
      rows[x][y] = base[i] === other[j] ? 1 + rows[x + 1][y + 1] : Math.max(rows[x + 1][y], rows[x][y + 1]);
    }
  }
  const out: Edit[] = [];
  let i = start, j = start;
  while (i < end || j < tail) {
    if (i < end && j < tail && base[i] === other[j]) { i++; j++; continue; }
    const begin = i, replacement = j;
    while ((i < end || j < tail) && !(i < end && j < tail && base[i] === other[j])) {
      if (j === tail || (i < end && rows[i - start + 1][j - start] >= rows[i - start][j - start + 1])) i++;
      else j++;
    }
    out.push({ start: begin, end: i, text: other.slice(replacement, j).join("") });
  }
  return out;
}

export function mergeLines(old: string, local: string, incoming: string): string | null {
  const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const base = lines(old);
  const changes = [...edits(base, lines(local)), ...edits(base, lines(incoming))]
    .sort((a, b) => a.start - b.start || a.end - b.end);
  let pos = 0, previous: Edit | undefined;
  const result: string[] = [];
  for (const e of changes) {
    if (previous?.start === e.start && previous.end === e.end) {
      if (previous.text === e.text) continue;
      return null;
    }
    if (e.start < pos) return null;
    result.push(base.slice(pos, e.start).join(""), e.text);
    pos = e.end;
    previous = e;
  }
  return result.join("") + base.slice(pos).join("");
}
