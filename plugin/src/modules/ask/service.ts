// 询问面板的读写：打开一轮、逐题写回、答完自动结束。写入都是原子的读-改-写（Store.update）。
import { mustBeLocal, type Store } from "../../store";
import { P, SYS, TRASH } from "../../paths";
import { parseGlossary, type Glossary } from "./glossary";
import { uniquePath } from "../../files";
import { isImage } from "../../attachment/naming";
import { addAttachments, allSkipped, asDelete, clearAnswers, removeAttachment, conflictBase, SKIPPED, finishRound, mergeAskCopy, materialSource, txtRefs, parseAsk, plan, setAnswer, type Answer, type AskDoc, type Plan, type Question } from "./askfile";

const GLOSSARY = `${SYS}/GLOSSARY.md`;

/** 询问的附件放在哪：我的/资料/询问附件/<询问文件名不含 .md>/ */
export const attachDir = (askPath: string) => `${P.materials}/询问附件/${askPath.split("/").pop()!.replace(/\.md$/, "")}`;

export interface Round {
  path: string;
  doc: AskDoc;
  plan: Plan;
  /** 状态已经不是「待答」 */
  finished: boolean;
  /** 还是待答，但整轮都跳过了（没补一句、没交材料）：不结束、不交 AI，由面板删掉或让用户选 */
  skippedAll: boolean;
  warnings: string[];
}

function skipDependents(text: string): string {
  const skipped = new Set<string>();
  for (const q of parseAsk(text).questions) {
    if (q.after && skipped.has(q.after) && !q.answer && !q.files?.length) {
      text = setAnswer(text, q.id, { answer: SKIPPED });
      skipped.add(q.id);
    } else if (q.answer === SKIPPED) skipped.add(q.id);
  }
  return text;
}

export class AskService {
  /** onFinished：一轮答完（状态刚变成已答）时调一次，主页用它自动排「批改并出下一轮」 */
  constructor(readonly store: Store, private opts: { timeoutMs?: number; onFinished?: (path: string, doc: AskDoc) => void } = {}) {}

  /** 术语表（「?」用）；没有这个文件就是空的 */
  async glossary(): Promise<Glossary> {
    return parseGlossary((await this.store.read(GLOSSARY)) ?? "");
  }

  private local(path: string) {
    return mustBeLocal(this.store, path, `iCloud 文件还没下载下来，先不读写：${path.split("/").pop()}`, this.opts.timeoutMs);
  }

  private async state(path: string, warnings: string[] = []): Promise<Round> {
    const text = await this.store.read(path);
    if (text === null) throw new Error(`找不到 ${path}`);
    const doc = parseAsk(text);
    const finished = doc.status !== "待答";
    return { path, doc, plan: plan(doc), finished, skippedAll: !finished && allSkipped(doc), warnings };
  }

  /** 题里写的文件可能在哪：「关于」可能是那一批的文件夹，也可能是文件夹里的清单，两处都找，最后按库里的路径找 */
  private places(doc: AskDoc, file: string): string[] {
    const about = doc.about?.replace(/\/$/, "");
    const dirs = about ? [about, about.slice(0, Math.max(0, about.lastIndexOf("/")))] : [];
    return [...dirs.filter(Boolean).map((d) => `${d}/${file}`), file].filter((p) => p && !p.split("/").includes(".."));
  }

  /** 题里说的是图片的识别文字（同名 .txt）时，给用户看原图：材料改成图片的 markdown；不是图片、原图不在了是 null。
   *  表格只把文件那一格换成小图；单独一题整块换成原图（识别文字断行多、有错字，看图更快） */
  async imageMaterial(doc: AskDoc, q: Pick<Question, "name" | "material">): Promise<string | null> {
    const body = q.material.join("\n");
    const table = /^\s*\|/m.test(body);
    const refs = txtRefs(body);
    if (!refs.length && !table) refs.push(...txtRefs(q.name ?? ""));
    const found: { at: string; image: string }[] = [];
    for (const r of refs) {
      const image = await this.imageOf(doc, r.file);
      if (image) found.push({ at: r.at, image });
    }
    if (!found.length) return null;
    if (table) return q.material.map((l) => found.reduce((s, f) => s.replace(f.at, () => `![[${f.image}]]`), l)).join("\n");
    if (found.length < refs.length) return null;
    return [...new Set(found.map((f) => f.image))].map((p) => `![[${p}]]`).join("\n\n");
  }

  /** 识别文字旁边的同名图片 */
  private async imageOf(doc: AskDoc, txt: string): Promise<string | null> {
    for (const path of this.places(doc, txt)) {
      const at = path.lastIndexOf("/");
      const dir = path.slice(0, Math.max(0, at)), stem = path.slice(at + 1).replace(/\.txt$/, "");
      const name = (await this.store.list(dir).catch(() => [])).find((n) => isImage(n) && n.replace(/\.[^.]+$/, "") === stem);
      if (name) return dir ? `${dir}/${name}` : name;
    }
    return null;
  }

  /** 材料卡只贴了开头几行、写了出处时，读出处那几行的全文（相对「关于」的文件夹，或库里的路径）；读不到是 null */
  async fullMaterial(doc: AskDoc, material: string[]): Promise<string[] | null> {
    const src = materialSource(material);
    if (!src) return null;
    for (const path of this.places(doc, src.file)) {
      const text = await this.store.read(path).catch(() => null);
      if (text !== null) return text.split(/\r?\n/).slice(src.from - 1, src.to);
    }
    return null;
  }

  /** 打开一轮：先并入 iCloud 冲突副本 */
  async open(path: string): Promise<Round> {
    await this.local(path);
    const dir = path.slice(0, path.lastIndexOf("/"));
    const base = path.slice(dir.length + 1);
    const names = await this.store.list(dir);
    const warnings: string[] = [];
    for (const n of names) {
      if (conflictBase(n, names) !== base) continue;
      const copy = `${dir}/${n}`;
      await this.local(copy);
      const text = (await this.store.read(copy)) ?? "";
      await this.store.update(path, (cur) => (cur === null ? null : mergeAskCopy(cur, text)));
      await this.store.move(copy, `${TRASH}/冲突副本-${n}`);
      warnings.push(`发现 iCloud 冲突副本「${n}」，里面的回答已并进来，副本移进了 ${TRASH}`);
    }
    const round = await this.state(path, warnings);
    if (round.doc.status === "待答" && round.doc.questions.some(q => q.after && !q.answer)
      && round.plan.skipped.length) {
      const changed = await this.store.update(path, cur => cur === null ? null : skipDependents(cur));
      if (changed) return this.finishIfDone(await this.state(path, warnings));
    }
    return this.finishIfDone(round);
  }

  /** 写一道题的回答；答完最后一题时自动结束这一轮 */
  async answer(path: string, id: string, a: Answer): Promise<Round> {
    await this.local(path);
    await this.store.update(path, (cur) => {
      if (cur === null) throw new Error(`找不到 ${path}`);
      const q = parseAsk(cur).questions.find((x) => x.id === id);
      const text = setAnswer(cur, id, q ? asDelete(q, a) : a);
      return a.answer === SKIPPED ? skipDependents(text) : text;
    });
    return this.finishIfDone(await this.state(path));
  }

  /** 交材料的题：附件存进 我的/资料/询问附件/<询问文件名>/，链接写在「- 附件:」下面。不会自动结束这一轮 */
  async attach(path: string, id: string, files: { name: string; data: ArrayBuffer; mtime?: number }[]): Promise<Round> {
    await this.local(path);
    const dir = attachDir(path);
    const names: string[] = [];
    for (const f of files) {
      // 先列出文件夹里已有的，重名就加序号，不覆盖原件
      const existing = new Set((await this.store.list(dir)).map((n) => `${dir}/${n}`));
      const p = uniquePath(dir, f.name, (x) => existing.has(x));
      // 保留原文件的修改时间（至少 2 秒前）：库里的 attachment-management 插件会把「刚新建」的文件
      // 当成粘贴的附件、挪到笔记旁边改名；规格要求询问附件留在 我的/资料，所以不能让它挪
      const mtime = Math.min(f.mtime ?? Date.now(), Date.now() - 2000);
      const final = await this.store.writeBinary(p, f.data, mtime);
      names.push(final.split("/").pop()!);
    }
    await this.store.update(path, (cur) => {
      if (cur === null) throw new Error(`找不到 ${path}`);
      return addAttachments(cur, id, names);
    });
    return this.state(path);
  }

  /** 去掉一个附件：删那一行，文件移进 .trash */
  async detach(path: string, id: string, name: string): Promise<Round> {
    await this.local(path);
    await this.store.update(path, (cur) => (cur === null ? null : removeAttachment(cur, id, name)));
    const file = `${attachDir(path)}/${name}`;
    if ((await this.store.state(file)) !== "missing") await this.store.move(file, `${TRASH}/${name}`);
    return this.state(path);
  }

  /** 不写任何东西，只往下走（交材料的题传完附件后点「下一题」）；最后一题时结束这一轮 */
  async advance(path: string): Promise<Round> {
    return this.finishIfDone(await this.state(path));
  }

  /** 整轮都跳过了的一轮：清空回答，从第 1 题重新答 */
  async restart(path: string): Promise<Round> {
    await this.local(path);
    await this.store.update(path, cur => {
      if (cur === null) return null;
      const doc = parseAsk(cur);
      return doc.status === "待答" && allSkipped(doc) ? clearAnswers(cur) : null;
    });
    return this.state(path);
  }

  private async finishIfDone(r: Round): Promise<Round> {
    if (r.finished || r.plan.next || r.skippedAll) return r;
    const changed = await this.store.update(r.path, cur => {
      if (cur === null) return null;
      const doc = parseAsk(cur);
      return doc.status === "待答" && !allSkipped(doc) ? finishRound(cur) : null;
    });
    const done = await this.state(r.path, r.warnings);
    if (changed) await this.opts.onFinished?.(r.path, done.doc);
    return done;
  }
}
