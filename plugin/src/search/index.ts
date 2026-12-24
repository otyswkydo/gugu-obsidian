import { matchEntry, parseQuery, rankHits, searchableText, searchEntries } from "./core";
import type { SearchHit, SearchKind } from "./core";

export interface SearchIO {
  /** 库里所有文件 */
  files(): Array<{ path: string; mtime: number; size: number }>;
  read(path: string): Promise<string>;
}

type SearchFile = ReturnType<SearchIO["files"]>[number];
interface CachedRead {
  mtime: number;
  size: number;
  text: Promise<string | null>;
}

export class SearchIndex {
  private readonly cache = new Map<string, CachedRead>();
  private readonly concurrency: number;
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly io: SearchIO, opts?: { concurrency?: number }) {
    this.concurrency = Math.max(1, Math.floor(opts?.concurrency ?? 16));
  }

  touch(path: string): void { this.cache.delete(path); }
  remove(path: string): void { this.cache.delete(path); }
  rename(oldPath: string, newPath: string): void {
    this.remove(oldPath);
    this.touch(newPath);
  }
  clear(): void { this.cache.clear(); }

  /** 所有查询共享读取名额，释放时直接交给下一份文件。 */
  private async read(path: string, kind: SearchKind): Promise<string> {
    if (this.active >= this.concurrency) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.active++;
    try {
      return searchableText(await this.io.read(path), kind);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  private textFor(file: SearchFile, kind: SearchKind): Promise<string | null> {
    const cached = this.cache.get(file.path);
    if (cached && cached.mtime === file.mtime && cached.size === file.size) return cached.text;
    // 保留截过的原文即可，小写文本只在本次匹配时生成，少存一份全文。
    const saved = { mtime: file.mtime, size: file.size, text: this.read(file.path, kind).catch(() => {
      if (this.cache.get(file.path) === saved) this.cache.delete(file.path);
      return null;
    }) };
    this.cache.set(file.path, saved);
    return saved.text;
  }

  async query(q: string): Promise<SearchHit[]> {
    const terms = parseQuery(q);
    if (!terms.length) return [];
    const files = new Map(this.io.files().map(file => [file.path, file]));
    for (const path of this.cache.keys()) if (!files.has(path)) this.remove(path);

    const hits = await Promise.all(searchEntries([...files.keys()]).map(async entry => {
      const text = entry.text === null ? "" : await this.textFor(files.get(entry.text)!, entry.kind);
      if (text === null) return null;
      const name = entry.open.slice(entry.open.lastIndexOf("/") + 1);
      const title = name.slice(0, name.lastIndexOf("."));
      return matchEntry(terms, entry, title, text, files.get(entry.open)!.mtime);
    }));
    return rankHits(hits.filter((hit): hit is SearchHit => hit !== null));
  }
}
