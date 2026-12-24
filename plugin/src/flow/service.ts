import { cardStep, type LoadedCard } from "./card";
// 流程台的读写：找流程文件、找卡片、补记流转记录、改卡片属性（读-改-写，没下载完不写）。
import { ensureLocal, mustBeLocal, type Store } from "../store";
import { archiveFolder } from "../vault/archive";
import { parseFm, setFrontmatter, parseFrontmatter } from "../frontmatter";
import { ARCHIVED, START, isCardFolder, withBeat, appendLines, lastSteps, renameInTransitions, pendingTransitions, cardName, flowCards, flowNameOf, folderOf, isFlowPath, parseFlow, parseTransitions, transPath, FLOW_DIR, type Flow, type Fm, type Transition } from "./flowfile";
import { archivedCards, newCard } from "./board";
import { navBlockFor, refreshNavBlock, settingPath, withNavBlock } from "./navpage";
import { findRelatedAssets } from "../related";

type FileList = () => { path: string; fm: Fm }[];

export class FlowService {
  constructor(private store: Store, private files: FileList, private opts: { timeoutMs?: number } = {}) {}

  /** 找出改名后仍属于流程卡片的文件。 */
  renamedFlowCard(oldPath: string, newPath: string, flows: Flow[]): { flow: Flow; from: string; to: string }[] {
    const from = cardName(oldPath), to = cardName(newPath);
    if (from === to) return [];
    const all = this.files();
    const renamed = all.find((f) => f.path === newPath);
    if (!renamed) return [];
    return flows.flatMap((flow) => {
      const found = flowCards(flow, all);
      return found.some((c) => c.path === renamed.path) ? [{ flow, from, to }] : [];
    });
  }

  /** 所有流程台（有 ## 步骤 的 整理/25 流程/<名>/流程.md），按名字排 */
  async flows(): Promise<Flow[]> {
    const out: Flow[] = [];
    for (const p of this.store.allPaths().filter(isFlowPath).sort()) {
      const text = await this.store.read(p).catch(() => null);
      const f = text === null ? null : parseFlow(text, flowNameOf(p));
      if (f) out.push(f);
    }
    return out;
  }

  async load(flow: Flow) {
    const cards = flowCards(flow, this.files());
    const trans = parseTransitions(await this.store.read(transPath(flow.name)).catch(() => null));
    return { cards, trans };
  }

  async loadCards(flow: Flow) {
    const { cards, trans } = await this.load(flow);
    const loaded: LoadedCard[] = [];
    for (const c of cards) {
      const text = await this.store.read(c.path).catch(() => null);
      if (text === null) continue;
      const card = { key: c.path, name: c.name, nav: { path: c.path, fm: parseFm(text), text } };
      loaded.push({ ...card, step: cardStep(card, flow.steps[0]?.name) });
    }
    return { cards: loaded, trans };
  }

  archivedCards(flow: Flow, trans: Transition[]) {
    return archivedCards(flow, this.files(), trans);
  }

  /** 卡片的 步骤 和流转记录里最后一步不一样的，补记一行。只在电脑上调用。返回记了几行 */
  async record(today: string): Promise<number> {
    let n = 0;
    const all = this.files();
    for (const flow of await this.flows()) {
      const cards = flowCards(flow, all);
      if (!cards.length) continue;
      const path = transPath(flow.name);
      if (!(await ensureLocal(this.store, path, this.opts.timeoutMs))) continue; // 没下载下来：下次再记
      let added = 0;
      await this.store.update(path, (cur) => {
        const add = pendingTransitions(flow, cards, parseTransitions(cur), today);
        added = add.length;
        return added ? appendLines(cur, flow.name, add) : null;
      });
      n += added;
    }
    return n;
  }

  private navEnv(flow: Flow) {
    return { hasSetting: this.store.allPaths().includes(settingPath(flow)) };
  }

  /** 新建一张卡：题目文件夹和导航页（不建步骤文件），并预先算好相关资产和同流程相似卡。返回导航页路径；已经有同名的就报错 */
  async create(flow: Flow, step: string, title: string, today: string, queryExtra = ""): Promise<string> {
    const env = this.navEnv(flow);
    const base = newCard(flow, step, title, today, env);
    if (this.store.allPaths().includes(base.path)) throw new Error(`已经有「${title}」了`);
    const query = queryExtra ? `${title}\n${queryExtra}` : title;
    const related = await findRelatedAssets(this.store, query, { flowName: flow.name, excludePath: base.path });
    const n = related.length ? newCard(flow, step, title, today, env, related) : base;
    if (!await this.store.update(n.path, (cur) => cur === null ? n.text : null)) throw new Error(`已经有「${title}」了`);
    return n.path;
  }

  /** 把卡挪到另一步：只改导航页的 步骤: 并重写标记块、流转记一行；不建文件 */
  async move(flow: Flow, navPath: string, to: string, today: string) {
    if (!flow.steps.some((s) => s.name === to)) throw new Error(`流程里没有「${to}」这一步`);
    await mustBeLocal(this.store, navPath, `iCloud 文件还没下载下来：${navPath}`, this.opts.timeoutMs);
    const name = cardName(navPath);
    let from: string | null = null;
    await this.store.update(navPath, (cur) => {
      if (cur === null) throw new Error(`找不到 ${navPath}`);
      from = parseFrontmatter(cur).fm["步骤"] || null;
      const next = setFrontmatter(cur, { 步骤: to });
      return withNavBlock(next, navBlockFor(flow, navPath, next, this.navEnv(flow)));
    });
    const path = transPath(flow.name);
    if (!(await ensureLocal(this.store, path, this.opts.timeoutMs))) return; // 没下载下来：record() 之后会补记
    // 用当前流转记录重算：最后一条已经是 to（record() 先记过了）就不再记；旧步骤取最后一条记录，没有记录才用导航页原来的 步骤:
    await this.store.update(path, (cur) => {
      const last = lastSteps(parseTransitions(cur)).get(name);
      if (last?.to === to) return null;
      const prev = last?.to ?? from ?? START;
      return prev === to ? null : appendLines(cur, flow.name, [{ date: today, card: name, from: prev, to }]);
    });
  }

  /** 做完：最后一步里的卡，流转先记「<最后一步> → 归档」，再把整个文件夹（产物、素材）移到 <流程>/归档/。
   *  移动失败就撤掉刚记的那一行；移动后标记块里的路径换成归档位置。返回归档后的文件夹 */
  async archive(flow: Flow, navPath: string, today: string): Promise<string> {
    const dir = folderOf(navPath), name = cardName(navPath);
    const text = await this.store.read(navPath);
    if (text === null) throw new Error(`找不到 ${navPath}`);
    const last = flow.steps[flow.steps.length - 1]?.name;
    if (parseFrontmatter(text).fm["步骤"] !== last) throw new Error("还没到最后一步，不能归档");
    const all = this.store.allPaths();
    for (const p of all.filter((x) => x.startsWith(dir + "/"))) {
      await mustBeLocal(this.store, p, `iCloud 文件还没下载下来：${p}`, this.opts.timeoutMs);
    }
    const tp = transPath(flow.name);
    await mustBeLocal(this.store, tp, `iCloud 文件还没下载下来：${tp}`, this.opts.timeoutMs);
    const line = `- ${today} ${name}：${last} → ${ARCHIVED}\n`;
    await this.store.update(tp, (cur) => appendLines(cur, flow.name, [{ date: today, card: name, from: last, to: ARCHIVED }]));
    let moved: string;
    try {
      moved = await archiveFolder(this.store, dir, { unique: true, timeoutMs: this.opts.timeoutMs }); // 整个文件夹一次移走：失败就还在原处，成功不留空目录
    } catch (e) {
      // 撤掉刚记的那一行（期间别处追加了行也找得到：删最后一次出现的这一行）
      await this.store.update(tp, (cur) => {
        const at = cur?.lastIndexOf(line) ?? -1;
        return at < 0 ? null : cur!.slice(0, at) + cur!.slice(at + line.length);
      }).catch((err) => console.error("[咕咕] 撤回归档流转", err));
      throw e;
    }
    // 标记块里的路径换成归档后的位置（回顾时 AI 照它读）；写不进去不影响归档
    const archivedNav = `${moved}/${name}.md`;
    await this.store.update(archivedNav, (cur) => (cur === null ? null : withNavBlock(cur, navBlockFor(flow, archivedNav, cur, this.navEnv(flow))))).catch((err) => console.error("[咕咕] 归档后更新导航页", err));
    return moved;
  }

  /** 按当前流程补建或更新导航块。返回是否写了 */
  async refreshNav(flow: Flow, navPath: string): Promise<boolean> {
    const text = await this.store.read(navPath).catch(() => null);
    const env = this.navEnv(flow);
    if (text === null || refreshNavBlock(flow, navPath, text, env) === null) return false;
    if (!(await ensureLocal(this.store, navPath, this.opts.timeoutMs))) return false;
    let wrote = false;
    await this.store.update(navPath, (cur) => {
      const next = cur === null ? null : refreshNavBlock(flow, navPath, cur, env);
      wrote = next !== null;
      return next;
    });
    return wrote;
  }

  /** 导航页和文件夹名对不上时改回 <题目>/<题目>.md，并把流转记录里的卡片名跟着改。
   *  只改导航页名：文件夹跟着改；只改文件夹名：里面的导航页跟着改。返回是否动了 */
  async fixCardRename(oldPath: string, newPath: string, flows: Flow[]): Promise<boolean> {
    for (const flow of flows) {
      const root = `${FLOW_DIR}/${flow.name}/`;
      if (!oldPath.startsWith(root) || !newPath.startsWith(root)) continue;
      const o = oldPath.slice(root.length).split("/"), n = newPath.slice(root.length).split("/");
      let from: string, to: string;
      const all = this.store.allPaths();
      if (o.length === 2 && n.length === 2 && o[0] === n[0] && o[1] === `${o[0]}.md` && n[1] !== o[1] && n[1].endsWith(".md") && isCardFolder(o[0])) {
        // 导航页改名：文件夹改成同名
        from = o[0]; to = n[1].replace(/\.md$/, "");
        if (!isCardFolder(to) || all.some((p) => p.startsWith(`${root}${to}/`))) return false;
        await this.store.moveFolder(`${root}${from}`, `${root}${to}`);
      } else if (o.length === 1 && n.length === 1 && o[0] !== n[0] && isCardFolder(o[0]) && isCardFolder(n[0]) && all.includes(`${root}${n[0]}/${o[0]}.md`)) {
        // 文件夹改名：里面的导航页改成同名
        from = o[0]; to = n[0];
        if (all.includes(`${root}${to}/${to}.md`)) return false;
        await this.store.move(`${root}${to}/${from}.md`, `${root}${to}/${to}.md`);
      } else continue;
      await this.store.update(transPath(flow.name), (text) => renameInTransitions(text, from, to));
      return true;
    }
    return false;
  }

  /** 流程台工具栏节拍弹层保存：只改 流程.md 的 节拍: 一行（null = 不固定，删掉这一行） */
  async setBeat(flow: Flow, beat: number | null) {
    withBeat("---\n---\n", beat); // 先校验，免得白等下载
    await mustBeLocal(this.store, flow.path, `iCloud 文件还没下载下来：${flow.path}`, this.opts.timeoutMs);
    await this.store.update(flow.path, (cur) => {
      if (cur === null) throw new Error(`找不到 ${flow.path}`);
      return withBeat(cur, beat);
    });
  }
}
