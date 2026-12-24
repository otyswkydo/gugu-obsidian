// 询问面板里的「?」：从 系统/GLOSSARY.md 取术语的第一句说明。
// 词条格式：「**词**:」一行，下面是说明，再下面可能有「_Avoid_:」。
export type Glossary = Map<string, string>;

export interface GlossTerm {
  /** 所在的 ## 标题（括号注释去掉） */
  g: string;
  n: string;
  d: string;
}

/** 术语表里每一条：分组（## 标题）、名字、第一句。顺序同文件 */
export function parseGlossaryTerms(md: string): GlossTerm[] {
  const out: GlossTerm[] = [];
  const lines = md.split(/\r?\n/);
  let g = "";
  for (let i = 0; i < lines.length; i++) {
    const h = /^##\s+(.+?)\s*$/.exec(lines[i]);
    if (h) {
      g = h[1].replace(/[（(].*[）)]\s*$/, "").trim();
      continue;
    }
    const m = /^\*\*(.+?)\*\*\s*[:：]\s*$/.exec(lines[i]);
    if (!m) continue;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length && lines[j].trim() && !lines[j].startsWith("_Avoid_"); j++) body.push(lines[j].trim());
    const s = /^[\s\S]*?[。！？!?]/.exec(body.join(""));
    if (body.length) out.push({ g, n: m[1], d: (s ? s[0] : body.join("")).trim() });
  }
  return out;
}

export function parseGlossary(md: string): Glossary {
  const g: Glossary = new Map();
  for (const t of parseGlossaryTerms(md)) g.set(t.n, t.d);
  return g;
}

/** 这段文字里出现了哪些术语（长的先认，一个词只算一次） */
export function termsIn(text: string, g: Glossary): string[] {
  const out: string[] = [];
  let rest = text;
  for (const t of [...g.keys()].filter((k) => k.length >= 2).sort((a, b) => b.length - a.length)) {
    if (!rest.includes(t)) continue;
    out.push(t);
    rest = rest.split(t).join(" ");
  }
  return out;
}
