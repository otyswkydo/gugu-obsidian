// 把条目文字拆成普通文字、网页链接 [文字](网址)、笔记链接 [[笔记|别名]]（纯函数）
export interface Token {
  text: string;
  href?: string;
  note?: string;
}

export function inlineTokens(s: string): Token[] {
  const out: Token[] = [];
  const re = /\[([^\]]+)\]\((https?:[^)\s]+)\)|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    if (m[2]) out.push({ text: m[1], href: m[2] });
    else out.push({ text: m[4] ?? m[3], note: m[3] });
    last = m.index + m[0].length;
  }
  if (last < s.length || !out.length) out.push({ text: s.slice(last) });
  return out;
}
