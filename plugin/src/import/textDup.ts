// 按文字查重：同一张截图重新截过、换了格式，文件不一样，识别出的文字却基本一样。拆块时拿每块的文字和库里已有的
//   笔记、识别文字比，重合的块直接标成跳过，AI 不用再看图对比。
//   比法：去掉空白和标点后取每 8 个字一段，按哈希抽四分之一当指纹（两边抽法一样），看这一块的指纹有多少落在同一份已有文字里。
const SHINGLE = 8;
const SAMPLE = 4;
/** 指纹太少（去掉标点后不到约 30 个字）不判断，短句撞上的概率太高 */
const MIN_PRINTS = 6;

const norm = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function prints(text: string): Set<number> {
  const chars = [...norm(text)], out = new Set<number>();
  for (let i = 0; i + SHINGLE <= chars.length; i++) {
    let h = 0x811c9dc5;
    for (let j = i; j < i + SHINGLE; j++) h = Math.imul(h ^ chars[j].codePointAt(0)!, 0x01000193);
    h >>>= 0;
    if (h % SAMPLE === 0) out.add(h);
  }
  return out;
}

export interface TextMatch { file: string; ratio: number }

export class TextIndex {
  private files: string[] = [];
  private byPrint = new Map<number, number[]>();
  add(file: string, text: string) {
    const id = this.files.push(file) - 1;
    for (const p of prints(text)) {
      const list = this.byPrint.get(p);
      if (!list) this.byPrint.set(p, [id]);
      else if (list[list.length - 1] !== id) list.push(id);
    }
  }
  /** 和这段文字重合最多的一份；重合一样多时挑 prefer 为真的 */
  best(text: string, prefer: (file: string) => boolean = () => false): TextMatch | null {
    const mine = prints(text);
    if (mine.size < MIN_PRINTS) return null;
    const hits = new Map<number, number>();
    for (const p of mine) for (const id of this.byPrint.get(p) ?? []) hits.set(id, (hits.get(id) ?? 0) + 1);
    let top: TextMatch | null = null;
    for (const [id, n] of hits) {
      const m = { file: this.files[id], ratio: n / mine.size };
      if (!top || m.ratio > top.ratio || (m.ratio === top.ratio && prefer(m.file) && !prefer(top.file))) top = m;
    }
    return top;
  }
}
