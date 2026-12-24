// 例行模块的读写：打开主页时算到期，打勾 / 补记时写完成记录。
// 安全规则沿用 Python 版（test_safety.py）：文件没下载完、例行表不见了或是空的，就什么都不写。
import { unmaskIcloud, ensureLocal, mustBeLocal, perStore, type Store } from "../../store";
import { P, F, TRASH } from "../../paths";
import { applyDone, keptDays, keptLine, needsKeptLine, nextDue, parseTable, shownRoutines, todayItems, SEP, type Rec, type Routine, type TodayItem } from "./engine";
import { addDays, isDate } from "../../day";
import { appendLog, logPath } from "../projects/logfile";
import { linkedProjects, type LinkedProject } from "./projects";
import {
  JOINS_FILE, JOINS_COPY, MONTH_COPY, MONTH_FILE, buildRecords, isStrayRecordFile, mergeJoins, mergeMonth, monthOf, parseJoins, parseMonth, setInMonth,
} from "./records";
import { applyOp, setRoutineTime, type RoutineOp } from "./table";
import { TODO_PATH, dropStaleSlots, parseTodos, removeRoutineSlot, setRoutineSlot, setTodoDone, syncRoutineSlotDone, type Todo } from "../todo/todofile";
import { renameInJoins, renameInMonth } from "./records";

export interface RoutineState {
  today: string;
  /** 不为 null 时不能读写，主页只显示这句话 */
  error: string | null;
  /** 要显示的例行：挂了项目的只有项目在做时才在（#179）；完成记录按整张例行表算 */
  routines: Routine[];
  records: Map<string, Rec>;
  warnings: string[];
  items: TodayItem[];
}

/** 把一串改名折叠成净改名（原名 → 最终名）：A→B→A 等于没改，这次新建的名字没有历史可搬 */
function netRenames(ops: RoutineOp[]): [string, string][] {
  const now = new Map<string, string | null>(); // 现在的名字 → 原来的名字（新建的是 null）
  for (const op of ops) {
    if (op.kind === "reminder") continue;
    if (op.kind === "add") now.set(op.name.trim(), null);
    else if (op.kind === "remove") now.delete(op.name);
    else if (op.change.name?.trim() && op.change.name.trim() !== op.name) {
      const orig = now.has(op.name) ? now.get(op.name)! : op.name;
      now.delete(op.name);
      now.set(op.change.name.trim(), orig);
    }
  }
  return [...now].filter(([cur, orig]) => orig !== null && orig !== cur).map(([cur, orig]) => [orig!, cur]);
}

const short = (p: string) => p.split("/").pop()!;

export class RoutineService {
  private state: RoutineState | null = null;
  constructor(private store: Store, private opts: { timeoutMs?: number } = {}) {}

  get current() {
    return this.state;
  }

  /** 例行或项目文件变了：缓存作废（state 留着给打勾用），下次 stateFor 重读；正在读的结果也不算新 */
  private generation = 0;
  private stateGeneration = -1;
  forget() {
    this.generation++;
    this.loadingRead = null;
  }
  /** 缓存是最近一次变动之后读的 */
  get fresh() {
    return this.state !== null && this.stateGeneration === this.generation;
  }

  /** 正在进行的读取 / 维护：习惯卡、今日提醒卡同时刷新时共用一次；维护期间的只读调用也直接等它 */
  private loadingRead: { today: string; since?: string; p: Promise<RoutineState> } | null = null;
  private loadingMaintain: { today: string; p: Promise<RoutineState> } | null = null;
  /** 最近一次成功完成维护（合并冲突副本、补加入日期、清过期临时待办、补项目日志）的逻辑日 */
  private maintainedDay: string | null = null;
  /** 当前 state 已加载到的最早月份（YYYY-MM），以及是否还有更早的未读月文件 */
  private loadedFromMonth: string | null = null;
  private hasEarlierMonths = false;

  loadingFor(today: string, mode: "read" | "maintain" = "read", since?: string) {
    if (this.loadingMaintain?.today === today) return this.loadingMaintain.p;
    if (mode !== "read" || this.loadingRead?.today !== today) return null;
    if (since && (!this.loadingRead.since || since < this.loadingRead.since)) return null;
    return this.loadingRead.p;
  }

  coversSince(since?: string): boolean {
    if (!since || !this.hasEarlierMonths || !this.loadedFromMonth) return true;
    const maxInterval = Math.max(0, ...(this.state?.routines ?? []).filter((r) => !r.weekdays && !r.habit).map((r) => r.interval));
    return monthOf(addDays(since, -Math.max(7, maxInterval))) >= this.loadedFromMonth;
  }

  load(today: string, mode: "maintain" | "read" = "maintain", since?: string): Promise<RoutineState> {
    const running = this.loadingFor(today, mode, since);
    if (running) return running;
    const p = this.read(today, mode, since).finally(() => {
      if (mode === "maintain") {
        if (this.loadingMaintain?.p === p) this.loadingMaintain = null;
      } else if (this.loadingRead?.p === p) {
        this.loadingRead = null;
      }
    });
    if (mode === "maintain") this.loadingMaintain = { today, p };
    else this.loadingRead = { today, since, p };
    return p;
  }

  private async read(today: string, mode: "maintain" | "read", since?: string): Promise<RoutineState> {
    const st: RoutineState = { today, error: null, routines: [], records: new Map(), warnings: [], items: [] };
    let pendingMaintain = false;
    const generation = this.generation;
    const finish = (res: RoutineState, fromMonth: string | null = null, hasEarlier = false) => {
      this.state = res;
      this.stateGeneration = generation;
      this.loadedFromMonth = fromMonth;
      this.hasEarlierMonths = hasEarlier;
      if (res.error) this.maintainedDay = null;
      else if (mode === "maintain") this.maintainedDay = today;
      else if (pendingMaintain) this.maintainedDay = null;
      return res;
    };
    const fail = (msg: string) => finish(((st.error = msg), st));
    const s = this.store;

    const names = await s.list(P.routineRecords);
    const real = names.map(unmaskIcloud);
    const baseNeeded = [F.routineTable, F.routineJoins];
    const baseOk = await Promise.all(baseNeeded.map((p) => ensureLocal(s, p, this.opts.timeoutMs)));
    const baseMissing = baseNeeded.filter((_, i) => !baseOk[i]);
    if (baseMissing.length) return fail("iCloud 文件还没下载下来，先不读写：" + baseMissing.map(short).join("、"));

    const table = await s.read(F.routineTable);
    const months = new Set(real.filter((n) => MONTH_FILE.test(n)));
    if (table === null) {
      // 新库还没有例行表、也没有任何记录：正常状态。有记录却读不到例行表才报警，免得写坏
      if (months.size || real.includes(JOINS_FILE)) return fail(`找不到 ${F.routineTable}，先不读写`);
      return finish(st);
    }
    const { routines, warnings } = parseTable(table, this.projectNames());
    st.warnings.push(...warnings);
    if (!routines.length && (months.size || real.includes(JOINS_FILE)))
      return fail("例行表是空的（可能正在同步），先不读写");
    const projects = await linkedProjects(routines, (path) => s.read(path));
    st.routines = shownRoutines(routines, (name) => projects.get(name)?.status);
    const stray = real.filter(isStrayRecordFile);
    if (stray.length) return fail(`${P.routineRecords}/ 里有看不懂的文件：${stray.join("、")}。先把它们移走，再打勾`);

    const monthTexts: string[] = [];
    const loadedDates = new Map<string, Set<string>>();
    const recordParsed = (parsed: ReturnType<typeof parseMonth>) => {
      for (const [day, list] of parsed.days) {
        for (const name of list) {
          let set = loadedDates.get(name);
          if (!set) loadedDates.set(name, (set = new Set()));
          set.add(day);
        }
      }
    };

    const joinCopies: string[] = [];
    // iCloud 冲突副本：里面的勾并进正本，副本移进 .trash（只读模式只在内存里合并，不写文件）
    const copyNames = real.filter((n) => MONTH_COPY.test(n) || JOINS_COPY.test(n));
    if (copyNames.length) {
      const copyPaths = copyNames.map((n) => `${P.routineRecords}/${n}`);
      const copyOk = await Promise.all(copyPaths.map((p) => ensureLocal(s, p, this.opts.timeoutMs)));
      const copyMissing = copyPaths.filter((_, i) => !copyOk[i]);
      if (copyMissing.length) return fail("iCloud 文件还没下载下来，先不读写：" + copyMissing.map(short).join("、"));
    }
    for (const n of copyNames) {
      const mc = MONTH_COPY.exec(n);
      const copy = `${P.routineRecords}/${n}`;
      const text = (await s.read(copy)) ?? "";
      if (mode === "read") {
        pendingMaintain = true;
        if (mc) {
          monthTexts.push(text);
          recordParsed(parseMonth(text));
        } else joinCopies.push(text);
        continue;
      }
      if (mc) {
        await s.update(`${P.routineRecords}/${mc[1]}.md`, (cur) => mergeMonth(cur, text));
        months.add(`${mc[1]}.md`);
      } else {
        await s.update(F.routineJoins, (cur) => mergeJoins(cur, parseJoins(text).joins));
      }
      await s.move(copy, `${TRASH}/冲突副本-${today}-${n}`);
      st.warnings.push(`发现 iCloud 冲突副本「${n}」，里面的勾已收进来，副本移进了 ${TRASH}`);
    }

    let joinsText = (await s.read(F.routineJoins)) ?? "";
    for (const copy of joinCopies) joinsText = mergeJoins(joinsText, parseJoins(copy).joins);
    const joins = parseJoins(joinsText);
    for (const b of joins.bad) st.warnings.push(`${F.routineJoins} 第 ${b.n} 行看不懂：「${b.text.trim()}」`);

    // 计算需要读取的月份窗口：只读最近需要的月份，避免每次打开都扫全部历史
    const maxInterval = Math.max(0, ...routines.filter((r) => !r.weekdays && !r.habit).map((r) => r.interval));
    let fromMonth = monthOf(addDays(today, -Math.max(35, maxInterval)));
    if (since && since < today) {
      const sinceMonth = monthOf(addDays(since, -Math.max(7, maxInterval)));
      if (sinceMonth < fromMonth) fromMonth = sinceMonth;
    }
    if (mode === "maintain") {
      for (const [name, p] of projects) {
        if ((p.status !== "完成" && p.status !== "放弃") || !routines.some((r) => r.project === name)) continue;
        const end = p.status === "完成" && isDate(p.completed) ? p.completed : today;
        const start = isDate(p.start) ? p.start : end;
        if (monthOf(start) < fromMonth) fromMonth = monthOf(start);
      }
    }
    if (routines.some((r) => !joins.joins.has(r.name))) fromMonth = "0000-00";

    const sortedMonths = [...months].sort();
    const initialMonths = sortedMonths.filter((f) => f.slice(0, 7) >= fromMonth);
    const earlierMonths = sortedMonths.filter((f) => f.slice(0, 7) < fromMonth);
    let earliestLoaded = initialMonths[0]?.slice(0, 7) ?? fromMonth;

    const loadBatch = async (batch: string[]): Promise<string | null> => {
      if (!batch.length) return null;
      const paths = batch.map((f) => `${P.routineRecords}/${f}`);
      const ok = await Promise.all(paths.map((p) => ensureLocal(s, p, this.opts.timeoutMs)));
      const missing = paths.filter((_, i) => !ok[i]);
      if (missing.length) return "iCloud 文件还没下载下来，先不读写：" + missing.map(short).join("、");
      const texts = await Promise.all(paths.map((p) => s.read(p)));
      for (let i = 0; i < batch.length; i++) {
        const f = batch[i];
        const text = texts[i] ?? "";
        monthTexts.push(text);
        const parsed = parseMonth(text);
        recordParsed(parsed);
        for (const b of parsed.bad) st.warnings.push(`${P.routineRecords}/${f} 第 ${b.n} 行看不懂，先跳过，修好后会恢复：「${b.text.trim()}」`);
      }
      return null;
    };

    const initErr = await loadBatch(initialMonths);
    if (initErr) return fail(initErr);

    const needsEarlier = (boundaryMonth: string): boolean => {
      // 1) 有提醒在已读月份里一次都没完成过，且加入日期更早：需要往前找上次完成日
      for (const r of routines) {
        if (r.habit) continue;
        if ((loadedDates.get(r.name)?.size ?? 0) > 0) continue;
        const joined = joins.joins.get(r.name);
        if (!joined || monthOf(joined) < boundaryMonth) return true;
      }
      // 2) 有习惯从边界月初一路连打到昨天没断过：需要往前数连续天数
      const boundaryDay = `${boundaryMonth}-01`;
      const yesterday = addDays(today, -1);
      if (boundaryDay <= yesterday) {
        for (const r of routines) {
          if (!r.habit) continue;
          const ds = loadedDates.get(r.name);
          if (!ds?.has(boundaryDay)) continue;
          let unbroken = true;
          for (let d = boundaryDay; d <= yesterday; d = addDays(d, 1)) {
            if (!ds.has(d)) { unbroken = false; break; }
          }
          if (unbroken) return true;
        }
      }
      return false;
    };

    while (earlierMonths.length && needsEarlier(earliestLoaded)) {
      const prev = earlierMonths.pop()!;
      const err = await loadBatch([prev]);
      if (err) return fail(err);
      earliestLoaded = prev.slice(0, 7);
    }

    const { records: recs, added: add } = buildRecords(monthTexts, joinsText, routines, today);
    if (add.size) {
      if (mode === "maintain") await s.update(F.routineJoins, (cur) => mergeJoins(cur, add));
      else pendingMaintain = true;
    }
    st.records = recs;
    st.items = todayItems(st.routines, recs, today);
    if (mode === "maintain") {
      await this.dropStaleSlots(today);
      await this.logEnded(st, routines, projects, today);
    }
    return finish(st, earliestLoaded, earlierMonths.length > 0);
  }

  /** 库里已有的项目名（项目文件夹名）：例行表的 emoji 栏和它们同名才当项目 */
  projectNames() {
    const names = new Set<string>();
    for (const p of this.store.allPaths()) if (p.startsWith(P.projects + "/")) names.add(p.slice(P.projects.length + 1).split("/")[0]);
    return names;
  }

  /** 项目完成或放弃：日志里给挂它的每条例行追加「坚持 N 天 / 共 M 天」（开始到完成日，放弃算到今天）。
   *  这条例行上次写过之后没再打过勾就不再写（恢复在做、又做了一阵再完成，会再写一行）。写不进去只记警告，不影响例行 */
  private async logEnded(st: RoutineState, routines: Routine[], projects: Map<string, LinkedProject>, today: string) {
    for (const [name, p] of projects) {
      if (p.status !== "完成" && p.status !== "放弃") continue;
      const end = p.status === "完成" && isDate(p.completed) ? p.completed : today;
      const start = isDate(p.start) ? p.start : end;
      const mine = routines.filter((r) => r.project === name);
      const log = logPath(p.path);
      try {
        if (!(await ensureLocal(this.store, log, this.opts.timeoutMs))) continue;
        await this.store.update(log, (cur) => mine.reduce<string | null>((text, r) => {
          const rec = st.records.get(r.name), k = keptDays(rec, start, end);
          if (!k.total || !needsKeptLine(text, r.name, rec)) return text;
          return appendLog(text, today, keptLine(r.name, k), p.path, true) ?? text;
        }, cur));
      } catch (e) {
        st.warnings.push(`写入「${name}」项目日志失败：${(e as Error).message}`);
      }
    }
  }

  private async updateTodoIfThere(fn: (cur: string | null) => string | null) {
    if ((await this.store.state(TODO_PATH)) === "missing" || !(await ensureLocal(this.store, TODO_PATH, this.opts.timeoutMs))) return;
    await this.store.update(TODO_PATH, fn);
  }

  private async updateTodo(fn: (cur: string | null) => string | null) {
    await mustBeLocal(this.store, TODO_PATH, "待办文件还没从 iCloud 下载下来", this.opts.timeoutMs);
    await this.store.update(TODO_PATH, fn);
  }

  /** 不顺延：过了当天没做的临时待办删掉（没有待办文件或还没下载下来就不动） */
  private async dropStaleSlots(today: string) {
    await this.updateTodoIfThere((cur) => (cur === null ? null : dropStaleSlots(cur, today)));
  }

  /** 今天时间轴上、来自例行的临时待办 */
  async slotsOn(day: string): Promise<Todo[]> {
    return parseTodos(await this.store.read(TODO_PATH)).filter((t) => t.fromRoutine && t.block.date === day);
  }

  /** 某天这条例行的临时待办也跟着勾上 / 取消（双向同步的另一半） */
  private async syncSlot(name: string, day: string, done: boolean) {
    await this.updateTodoIfThere((cur) => (cur === null ? null : syncRoutineSlotDone(cur, name, day, done)));
  }

  /** 把「排」的例行放进时间轴 day 那天 start 开始 len 分钟：待办文件里加一行临时待办（这天已经有就改时间） */
  async scheduleSlot(name: string, day: string, start: string, end: string) {
    const st = await this.ensureMaintained(day);
    const r = st.routines.find((x) => x.name === name);
    if (!r?.slot) throw new Error(`「${name}」第三栏没有写「排」`);
    await this.updateTodo((cur) => setRoutineSlot(cur, name, day, start, end));
  }

  /** 拖回待排：删掉这天的临时待办 */
  async unscheduleSlot(name: string, day: string) {
    await this.updateTodo((cur) => (cur === null ? null : removeRoutineSlot(cur, name, day)));
  }

  /** 在时间轴上勾临时待办：待办那一行和例行的完成记录一起改 */
  async checkSlot(raw: string, name: string, done: boolean, today: string) {
    if (!this.state || this.state.today !== today || this.state.error || this.maintainedDay !== today) await this.load(today, "maintain");
    this.ready();
    await this.updateTodo((cur) => (cur === null ? null : setTodoDone(cur, raw, done, today)));
    await this.setDone(name, today, done, today);
  }

  /** 拖动时刻点：改例行表里的常用时间 */
  async setTime(name: string, time: string, today: string) {
    await this.ensureMaintained(today);
    await this.editTable((t) => setRoutineTime(t, name, time));
    return this.load(today, "maintain");
  }

  /** 例行表里有、今天没到期也没做的（主页上可以提前打勾） */
  notDue(): Routine[] {
    const st = this.state;
    if (!st) return [];
    const shown = new Set(st.items.map((i) => i.name));
    // 下一次到期早的在前
    return st.routines.map((r, i) => ({ r, d: nextDue(i, r, st.records.get(r.name), st.today) })).filter((x) => !shown.has(x.r.name)).sort((a, b) => a.d.localeCompare(b.d)).map((x) => x.r);
  }

  private ready() {
    const st = this.state;
    if (!st || st.error) throw new Error(st?.error ?? "例行还没读好");
    return st;
  }

  /** 写入前确认当天已完成维护（卡片渲染只走只读，写入前补齐冲突副本合并、加入日期、过期临时待办和已结束项目日志） */
  private async ensureMaintained(today: string) {
    // 还没读过（如从开始弹窗直接打开例行面板，例行卡没画过）就先读一遍；读过但出错的照样拦下
    if (this.state) this.ready();
    if (!this.state || this.maintainedDay !== today) await this.load(today, "maintain");
    return this.ready();
  }

  /** 例行表原文（面板用，示例库下读示例库） */
  readTable() {
    return this.store.read(F.routineTable);
  }

  private async editTable(fn: (text: string) => string) {
    this.ready();
    await mustBeLocal(this.store, F.routineTable, "例行表还没从 iCloud 下载下来", this.opts.timeoutMs);
    // 新库还没有例行表：从空表开始写（load 已确认没有任何记录；有记录却没表时 ready() 会拦下）
    await this.store.update(F.routineTable, (cur) => fn(cur ?? ""));
  }

  /** 编辑器点「完成」：把攒着的改动一次写进例行表（在最新的表上重放）；净改名时完成记录和加入日期跟着新名字走 */
  async applyEdits(ops: RoutineOp[], today: string) {
    if (!ops.length) return this.load(today, "maintain");
    await this.ensureMaintained(today);
    const projects = this.projectNames();
    await this.editTable((t) => ops.reduce((text, op) => applyOp(text, op, projects), t));
    const renames = netRenames(ops);
    if (renames.length) {
      const rename = (fn: (text: string, from: string, to: string) => string) => (cur: string | null) => (cur === null ? null : renames.reduce((x, [from, to]) => fn(x, from, to), cur));
      for (const f of (await this.store.list(P.routineRecords)).filter((n) => MONTH_FILE.test(n))) await this.store.update(`${P.routineRecords}/${f}`, rename(renameInMonth));
      await this.store.update(F.routineJoins, rename(renameInJoins));
    }
    return this.load(today, "maintain");
  }

  /** 打勾 / 取消 / 补记某一天 */
  async setDone(name: string, day: string, done: boolean, today: string): Promise<void> {
    this.ready();
    if (day > today) throw new Error("不能给将来的日子打勾");
    if (name.includes(SEP)) throw new Error(`名字里不能有「${SEP}」`);
    const st = await this.ensureMaintained(today);
    const path = `${P.routineRecords}/${monthOf(day)}.md`;
    await mustBeLocal(this.store, path, `iCloud 文件还没下载下来：${short(path)}`, this.opts.timeoutMs);
    await this.store.update(path, (cur) => setInMonth(cur, name, day, done));
    applyDone(st.records, name, day, done, today);
    st.items = todayItems(st.routines, st.records, st.today);
    await this.syncSlot(name, day, done);
  }
}

export const routineService = perStore((store) => new RoutineService(store));

/** 每日任务：按逻辑日执行一次例行维护（合并冲突副本、补加入日期、清过期临时待办、补已结束项目日志） */
export async function maintainRoutines(store: Store, day: string): Promise<RoutineState> {
  return routineService(store).load(day, "maintain");
}

/** 渲染读例行状态：始终只读（ADR-0005），不触发维护写入；since 可选指定需要覆盖的更早日期 */
export async function stateFor(ctx: { store: Store; today: string }, fresh: boolean, since?: string): Promise<RoutineState> {
  const s = routineService(ctx.store);
  const running = s.loadingFor(ctx.today, "read", since);
  if (running) return running;
  const cur = s.current;
  if (!fresh && cur && s.fresh && cur.today === ctx.today && !cur.error && s.coversSince(since)) return cur;
  return s.load(ctx.today, "read", since);
}
