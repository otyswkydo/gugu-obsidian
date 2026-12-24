import { linkTarget } from "../../frontmatter";
// 项目排队表（整理/23 项目/排队.md）的文件格式：
//   ## 在做…（n/3） 每行 - <名字>：<说明>
//   ## 排队 编号列表，按优先级；行尾可写 `｜领域: 健康, 关系`

interface QueueItem {
  name: string;
  desc: string;
  /** 行尾 `｜领域: 健康, 关系`；没写是空数组，调用方回退到同名项目的 领域 */
  domains: string[];
}
export interface Queue {
  capacity: number;
  doing: QueueItem[];
  queue: QueueItem[];
}
/** `健康、[[财务]]`、`[健康, 关系]`、`[[x|别名]]` → 去掉 wiki 链接和列表括号，取 x */
const domainList = (raw: string) =>
  raw.replace(/\[\[[^\]]*\]\]/gu, linkTarget).replace(/^\s*\[|\]\s*$/g, "").split(/[,，、]/).map((x) => x.trim()).filter(Boolean);
/** 「## 排队」的一行：规定写 `1. `，AI、手写常写成 `- `，也认（重新编号时改回数字） */
const QUEUED = /^(\s*)(\d+[.、]|-(?!\s+\[))(\s+)(.+)$/;
const renumber = (lines: string[], from: number, to: number) => {
  let n = 0;
  for (let i = from; i < to; i++) lines[i] = lines[i].replace(QUEUED, (_m, sp, mark, gap, rest) => `${sp}${++n}${mark === "-" ? "." : mark.slice(-1)}${gap}${rest}`);
};
const NAMED = /^(.+?)[：:]\s*(.*)$/;

export function parseQueue(text: string): Queue {
  const lines = text.split(/\r?\n/);
  const q: Queue = { capacity: 3, doing: [], queue: [] };
  let section = "";
  for (const l of lines) {
    if (/^##\s+/.test(l)) {
      section = l.startsWith("## 在做") ? "doing" : l.startsWith("## 排队") ? "queue" : "";
      const cap = /[（(]\s*\d+\s*\/\s*(\d+)\s*[）)]/.exec(l);
      if (section === "doing" && cap) q.capacity = parseInt(cap[1], 10);
      continue;
    }
    const item = section === "doing" ? /^\s*-\s+(?!\[)(.+)$/.exec(l) : section === "queue" ? QUEUED.exec(l) : null;
    if (!item) continue;
    const content = item[item.length - 1];
    const dm = /\s*｜\s*领域[:：]\s*(.*)$/.exec(content);
    const body = dm ? content.slice(0, dm.index) : content;
    const n = NAMED.exec(body);
    const it = { name: (n ? n[1] : body).trim(), desc: n ? n[2].trim() : "", domains: dm ? domainList(dm[1]) : [] };
    (section === "doing" ? q.doing : q.queue).push(it);
  }
  return q;
}

/** 排队.md 里把一个项目挪进或挪出「## 在做」（#159）：进在做时从「## 排队」删掉它（剩下的重新编号），
 *  出在做（完成）时只删在做那一行，归档时两节都删；标题里的（n/上限）跟着改。认不出两节就原样返回 */
export function setQueueDoing(text: string, name: string, doing: boolean | "归档"): string {
  const lines = text.replace(/\r/g, "").split("\n");
  const head = (s: string) => lines.findIndex((l) => l.startsWith(`## ${s}`));
  const end = (h: number) => {
    let i = h + 1;
    while (i < lines.length && !/^##\s/.test(lines[i])) i++;
    return i;
  };
  const nameOf = (body: string) => {
    const b = body.replace(/\s*｜\s*领域[:：].*$/, "");
    const n = NAMED.exec(b);
    return (n ? n[1] : b).trim();
  };
  const d = head("在做");
  if (d < 0) return text;
  const doingRe = /^\s*-\s+(?!\[)(.+)$/;
  let de = end(d);
  const at = lines.slice(d + 1, de).findIndex((l) => { const m = doingRe.exec(l); return !!m && nameOf(m[1]) === name; });
  let entry = name;
  if (doing) {
    const q = head("排队");
    if (q >= 0) {
      const qe = end(q);
      const qi = lines.slice(q + 1, qe).findIndex((l) => { const m = QUEUED.exec(l); return !!m && nameOf(m[4]) === name; });
      if (qi >= 0) {
        entry = QUEUED.exec(lines[q + 1 + qi])![4];
        lines.splice(q + 1 + qi, 1);
        renumber(lines, q + 1, end(q));
      }
    }
  }
  if (doing === true) {
    de = end(d);
    if (at < 0) {
      let ins = de;
      while (ins > d + 1 && !lines[ins - 1].trim()) ins--;
      if (ins === d + 1) lines.splice(ins, 0, "", `- ${entry}`);
      else lines.splice(ins, 0, `- ${entry}`);
    }
  } else if (at >= 0) lines.splice(d + 1 + at, 1);
  const count = lines.slice(d + 1, end(d)).filter((l) => doingRe.test(l)).length;
  lines[d] = lines[d].replace(/[（(]\s*\d+\s*\/\s*(\d+)\s*[）)]/, `（${count}/$1）`);
  return lines.join("\n");
}

/** 排队.md：把一个项目挪进「## 排队」（在做里有就先挪出）；front = 排到最前（从在做换下来的），否则排末尾。
 *  已经在排队里不重复。认不出「## 排队」就只挪出在做 */
export function setQueueQueued(text: string, name: string, front = false): string {
  const out = setQueueDoing(text, name, false);
  if (parseQueue(out).queue.some((x) => x.name === name)) return out;
  const lines = out.split("\n");
  const q = lines.findIndex((l) => l.startsWith("## 排队"));
  if (q < 0) return out;
  let end = q + 1;
  while (end < lines.length && !/^##\s/.test(lines[end])) end++;
  while (end > q + 1 && !lines[end - 1].trim()) end--;
  const first = lines.slice(q + 1, end).findIndex((l) => QUEUED.test(l));
  if (front && first >= 0) {
    lines.splice(q + 1 + first, 0, `1. ${name}`);
    renumber(lines, q + 1, end + 1);
    return lines.join("\n");
  }
  renumber(lines, q + 1, end);
  const n = lines.slice(q + 1, end).filter((l) => QUEUED.test(l)).length;
  lines.splice(end, 0, ...(end === q + 1 ? [""] : []), `${n + 1}. ${name}`);
  return lines.join("\n");
}

/** 排队.md：把「## 在做」或「## 排队」里匹配旧项目名的行改成新名，保留说明、领域与原有换行。 */
export function renameInQueue(text: string, from: string, to: string): string {
  if (!from || from === to) return text;
  const lines = text.split("\n");
  let section: "" | "doing" | "queue" = "";
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const cr = lines[i].endsWith("\r") ? "\r" : "";
    const line = cr ? lines[i].slice(0, -1) : lines[i];
    if (/^##\s+/.test(line)) {
      section = line.startsWith("## 在做") ? "doing" : line.startsWith("## 排队") ? "queue" : "";
      continue;
    }
    if (!section) continue;
    const item = section === "doing"
      ? /^(\s*-\s+(?!\[))(.+)$/.exec(line)
      : /^(\s*(?:\d+[.、]|-(?!\s+\[))\s+)(.+)$/.exec(line);
    if (!item) continue;
    const [, prefix, content] = item;
    const dm = /\s*｜\s*领域[:：].*$/.exec(content);
    const body = dm ? content.slice(0, dm.index) : content;
    const tail = dm ? content.slice(dm.index) : "";
    const named = /^(.+?)([：:]\s*.*)$/.exec(body);
    const namePart = named ? named[1] : body;
    const descPart = named ? named[2] : "";
    if (namePart.trim() !== from) continue;
    const nextName = /^\s*/.exec(namePart)![0] + to + /\s*$/.exec(namePart)![0];
    lines[i] = prefix + nextName + descPart + tail + cr;
    changed = true;
  }
  return changed ? lines.join("\n") : text;
}
