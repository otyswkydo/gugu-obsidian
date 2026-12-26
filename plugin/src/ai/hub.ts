// 主页上「叫 AI 做事」的唯一入口：卡片只说要哪个动作、带什么参数。
//   电脑：调用本机 AI 命令行（命令模板在设置里，默认 claude -p … acceptEdits），工作目录是库，同时只跑一个。
//   手机、iPad：写一个请求文件到 整理/待 AI/，电脑下次打开主页时处理。
import { nodeRequire, openTerminalScript, vaultBase } from "../desktopCommand";
import { Notice, Platform, TFile, type App, type TAbstractFile } from "obsidian";
import type { ObsidianStore } from "../obsidianStore";
import { buildArgv } from "./command";
import { DEFAULT_ACTIONS, composePrompt, needsPortrait, parseActions } from "./actions";
import { recordVaultEvent, type AiChange } from "./changes";
import { parseFrontmatter, setFrontmatter, unquote } from "../frontmatter";
import { PHONE_QUEUE_NOTE, parseRequest, enqueueRequests, jobKey, listPending, settleRequest, writeRequest } from "./requests";
import { beforeRun, type RunCheckResult } from "./runChecks";
import { syncCli } from "./cliCopy";
import { appendAiJournal, archiveAnsweredAsk, markVisionStart } from "./postRun";
import { updateDeviceState } from "../deviceState";
import { nodeSnapshot } from "./snapshot";
import { AiRunner, type RunResult } from "./runner";
import { AiQueue, type Job, type JobResult } from "./queue";
import { parseStreamLine, type AiEvent } from "./stream";
import { F } from "../paths";
import { inboxPrefix } from "../import/batch";
export type { LoginState } from "./doctor";
import { type LoginState, parseLoginStatus, AUTH_PROMPT, HEALTH_TEXT, candidates, classify, cleanStderr, isRegionError, loginScript, maskSecrets, plainReason, saysWhy, type AiHealth } from "./doctor";
import { parseCodexModels, parseAgyModels, type Engine, type ModelInfo } from "./engines";

/** 找到的 claude 完整路径：只存在这台设备（本地存储），换设备各找各的 */
const BIN_KEY = "lifesystem-ai-bin";


const dirOf = (full: string) => full.slice(0, full.lastIndexOf("/"));
/** Obsidian 启动的进程里没有 shell 的 PATH：把命令所在目录（AI 动作还有 node 所在目录，nvm、fnm 装的不在常见位置）和常见安装位置放到最前 */
const binEnv = (...full: string[]): NodeJS.ProcessEnv => ({ ...process.env, PATH: [...full.map(dirOf), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH ?? ""].join(":") });

export interface AiSettings {
  template: string;
  timeoutMin: number;
  /** 选的是哪个 AI（登录用哪个命令、提示怎么说）；自定义时为 null */
  engine: Engine | null;
}

/** 登录的三步：① 打开登录 ② 在终端里登录（插件每 5 秒查一次，最多 5 分钟）③ 已连接（自动重跑刚才那件事） */
export interface LoginFlow {
  step: 1 | 2 | 3;
  /** 刚点了「打开登录」：这几秒里按钮不能再点 */
  openedAt: number | null;
  /** 还在每 5 秒查一次 */
  polling: boolean;
  /** 查过了但还没连上（5 分钟到了） */
  gaveUp: boolean;
}

export interface AiLog {
  action: string;
  /** 这次运行的参数：没做完时右上角「重试」据此找回队里那件 */
  param: string;
  started: number;
  events: AiEvent[];
  changes: AiChange[];
  result: RunResult | null;
  /** 守护（ADR-0001）：跑完以后 我的/ 里正文改动超出允许范围的文件；null = 检查出错 */
  added?: RunCheckResult["added"];
  guard?: RunCheckResult["guard"];
  validation?: RunCheckResult["validation"];
  fixed?: RunCheckResult["fixed"];
  lost?: RunCheckResult["lost"];
}

type Listener = (log: AiLog | null) => void;

/** 参数是一轮询问的路径、要它还是「已答」才跑的动作 */
const ASK_ACTIONS = new Set(["批改并出下一轮"]);
export async function answeredAsk(store: Pick<ObsidianStore, "state" | "read">, path: string): Promise<boolean> {
  if (!path.endsWith(".md")) return true;
  const state = await store.state(path).catch(() => "local" as const);
  if (state === "missing") return false;
  if (state === "remote") return true; // 还没下载下来：照常跑，AI 那边会等它
  const text = await store.read(path).catch(() => null);
  return text !== null && unquote(parseFrontmatter(text).fm["状态"] ?? "") === "已答";
}

export class AiHub {
  log: AiLog | null = null;
  private runner: AiRunner | null = null;
  private listeners = new Set<Listener>();
  private bin = new Map<string, string>();
  /** AI 动作要用的 node：找过一次就记住（找不到是 null，这次打开 Obsidian 不再找，免得每次动作都等 shell 超时） */
  private nodeBin: string | null | undefined;
  /** 本机命令行列出的模型（每家查一次，插件重载前不再查） */
  private modelLists = new Map<string, Promise<ModelInfo[]>>();
  pending = 0;
  /** 排进队列的手机请求：任务键 → 请求文件，跑通后据此标「已处理」 */
  private phoneJobs = new Map<string, string>();
  /** 上一次跑出了「没登录」「额度用完」「找不到命令」：面板上显示怎么办；跑通了就清掉 */
  health: { kind: AiHealth; detail: string } | null = null;
  /** 上一次叫的动作（「再试一次」、登录好以后自动重跑用） */
  private last: { action: string; param: string } | null = null;
  login: LoginFlow = { step: 1, openedAt: null, polling: false, gaveUp: false };
  /** 动作开跑前插件先做的事（「导入」先把原件转成文字）；在改动记录开始之前，转出来的 .txt 不算 AI 改的 */
  prepare: (action: string, param: string) => Promise<string | void> = async () => {};
  private backgroundText: Set<string> | null = null;
  generatedText(path: string) { this.backgroundText?.add(path); }
  private poll: number | null = null;

  /** 电脑上的任务队列：一次只跑一件，其余排队；关掉面板不中断 */
  queue = new AiQueue((j) => this.runJob(j), () => this.runner?.cancel(), () => this.emit());

  /** version：插件版本，库版本和它一样才写 .lifesystem/cli.mjs */
  constructor(private app: App, private store: ObsidianStore, private settings: () => AiSettings, private onFinish: () => void, private version: string) {}

  /** 队列里一件事的实际运行：没登录、找不到命令时留下提示，别的错误当失败（队里保留，可以重试） */
  private async runJob(j: Job): Promise<JobResult> {
    try {
      // 排队期间这一轮被删了、或在原处重新答了（又变回待答）：不再批改，手机请求一并收掉
      if (ASK_ACTIONS.has(j.action) && !(await answeredAsk(this.store, j.param))) {
        await settleRequest(this.store, this.phoneJobs, j, true).catch((e) => console.error("[咕咕] 手机请求收尾", e));
        return { ok: true, cancelled: true };
      }
      const param = await this.prepare(j.action, j.param);
      if (typeof param === "string" && param !== j.param) {
        // 老的手机请求没有批次参数。第一次建批后记住它，登录重试和重开插件都只接回这一批。
        const oldKey = jobKey(j.action, j.param), phone = this.phoneJobs.get(oldKey);
        if (phone) {
          await this.store.update(phone, text => {
            const request = text && parseRequest(text);
            if (!request || request.status !== "待处理" || jobKey(request.action, request.param) !== oldKey) throw new Error("手机请求已变化，请刷新");
            return setFrontmatter(text!, { 参数: param });
          });
          this.phoneJobs.delete(oldKey);
          this.phoneJobs.set(jobKey(j.action, param), phone);
        }
        if (this.last?.action === j.action && this.last.param === j.param) this.last.param = param;
        j.param = param;
      }
      const r = await this.run(j.action, j.param);
      await settleRequest(this.store, this.phoneJobs, j, r.ok).catch((e) => console.error("[咕咕] 手机请求收尾", e));
      return { ok: r.ok, cancelled: r.cancelled, error: r.error || r.result };
    } catch (e) {
      const msg = (e as Error).message;
      const kind = classify(msg, null);
      if (kind !== "ok" && kind !== "error") this.health = { kind, detail: msg };
      this.emit();
      return { ok: false, error: msg };
    }
  }

  get canRun() {
    return Platform.isDesktopApp;
  }
  get busy() {
    return this.runner?.busy ?? false;
  }

  on(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const fn of this.listeners) fn(this.log);
  }

  private readonly actions = parseActions(DEFAULT_ACTIONS);

  /** 卡片上的按钮、AI 栏都走这里 */
  async request(action: string, param = "", onSuccess?: Job["onSuccess"]) {
    if (!this.canRun) {
      if (onSuccess) throw new Error("请在电脑上运行这个动作");
      await writeRequest(this.store, new Date(), action, param);
      // 所有入口（按钮、菜单、弹框）都走这里：手机上点了给一句回执，不然像没反应
      new Notice(`已排到电脑。${PHONE_QUEUE_NOTE}`, 6000);
      return;
    }
    this.last = { action, param };
    this.queue.enqueue(action, param, onSuccess);
  }

  /** 「再试一次」：重跑上一次的动作 */
  async retry() {
    this.health = null;
    this.emit();
    if (this.last) await this.request(this.last.action, this.last.param);
  }

  cancel() {
    this.runner?.cancel();
  }

  /** 删一轮询问之前：AI 正在处理它就返回 false，不让删；排着的、失败的、「再试一次」、手机排给电脑的请求都清掉 */
  async forgetAsk(path: string): Promise<boolean> {
    if (this.queue.jobs.some((j) => j.param === path && j.status === "运行中")) return false;
    for (const j of this.queue.jobs.filter((x) => x.param === path)) {
      if (j.status === "失败") this.queue.dismiss(j.id);
      else this.queue.cancel(j.id);
    }
    for (const key of [...this.phoneJobs.keys()]) if (key.endsWith(jobKey("", path))) this.phoneJobs.delete(key);
    if (this.last?.param === path) this.last = null;
    for (const r of await listPending(this.store)) if (r.param === path) await this.store.trash(r.path);
    await this.pendingRequests().catch(() => {});
    this.emit();
    return true;
  }
  retryJob(id: number) {
    this.queue.retry(id);
  }

  private node() {
    if (!Platform.isDesktopApp) throw new Error("手机上不能跑 AI");
    return {
      cp: nodeRequire<typeof import("child_process")>("child_process"),
      fs: nodeRequire<typeof import("fs")>("fs"),
      os: nodeRequire<typeof import("os")>("os"),
      path: nodeRequire<typeof import("path")>("path"),
    };
  }

  /** 库的绝对路径（AI 命令和脚本的工作目录） */
  private get base() {
    const base = vaultBase(this.app);
    if (!base) throw new Error("找不到本地库路径");
    return base;
  }

  /** 库的路径和它的真实路径（路径里有替身时两个不一样） */
  private roots() {
    return [...new Set([this.base, this.node().fs.realpathSync(this.base)])];
  }

  /** 电脑上：找到命令的完整路径，找不到就报错 */
  private async resolve(cmd: string): Promise<string> {
    if (cmd.includes("/")) return cmd;
    const found = (await this.locate([cmd])).get(cmd);
    if (!found) throw new Error(`找不到命令「${cmd}」：在设置里写完整路径`);
    return found;
  }

  /** 一次找几个命令。Obsidian 启动的进程里没有 shell 的 PATH（比如 ~/.local/bin 写在 ~/.zshrc 里）：
   *  先问登录 shell，再看常见安装位置，最后问交互 shell；几个命令合着问，每种 shell 只起一次。找到的存在这台设备的本地存储里 */
  async locate(cmds: string[]): Promise<Map<string, string>> {
    const { cp, fs, os } = this.node();
    const ok = (p: string) => {
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    };
    const saved = (this.app.loadLocalStorage(BIN_KEY) as Record<string, string> | null) ?? {};
    const safe = (c: string) => c.replace(/[^\w.-]/g, "");
    const found = new Map<string, string>();
    for (const c of cmds) {
      const known = this.bin.get(c) ?? (saved[c] && ok(saved[c]) ? saved[c] : "");
      if (known) found.set(c, known);
    }
    const left = () => cmds.filter((c) => !found.has(c) && safe(c));
    const ask = (flags: string) => {
      const todo = left();
      if (!todo.length) return Promise.resolve();
      return new Promise<void>((res) =>
        // 命令没找到时退出码不是 0，但前面找到的照样打印出来
        cp.execFile("/bin/zsh", [flags, todo.map((c) => `command -v ${safe(c)}`).join("; ")], { timeout: 8000 }, (_err, out) => {
          for (const line of String(out ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("/"))) {
            const c = todo.find((x) => safe(x) === line.slice(line.lastIndexOf("/") + 1));
            if (c && !found.has(c)) found.set(c, line);
          }
          res();
        }),
      );
    };
    await ask("-lc");
    for (const c of left()) {
      const hit = candidates(os.homedir(), safe(c)).find(ok);
      if (hit) found.set(c, hit);
    }
    await ask("-lic");
    for (const [c, p] of found) this.bin.set(c, p);
    this.app.saveLocalStorage(BIN_KEY, { ...saved, ...Object.fromEntries(found) });
    return found;
  }

  /** 模板里的命令（默认 claude） */
  private commandName() {
    return buildArgv(this.settings().template, { prompt: "", tools: [] }).cmd;
  }

  /** 「打开登录」：在「终端」里打开选的那个 AI（或指定的那一家）的登录（插件不碰账号和密码）；poll 时每 5 秒查一次 */
  async openLogin(poll = true, engine?: Engine) {
    if (this.login.openedAt && Date.now() - this.login.openedAt < 6000) return; // 刚打开过：不再开一个
    const eng = engine ?? this.settings().engine;
    const path = await this.resolve(engine?.bin ?? this.commandName());
    await openTerminalScript("AI登录", loginScript(path, eng?.loginArgs ?? [], eng?.loginHint));
    this.login = { step: 2, openedAt: Date.now(), polling: poll, gaveUp: false };
    this.emit();
    this.stopPolling();
    if (poll) this.startPolling();
  }

  /** 每 5 秒查一次连接，最多 5 分钟；连上了 → 第 3 步「已连接」，过一会儿自动重跑刚才那件事 */
  private startPolling() {
    this.stopPolling();
    const started = Date.now();
    const tick = async () => {
      if (!this.login.polling) return;
      const ok = await this.checkNow();
      if (ok) return;
      if (Date.now() - started > 5 * 60_000) {
        this.login = { ...this.login, polling: false, gaveUp: true };
        this.emit();
        return;
      }
      this.poll = window.setTimeout(() => void tick(), 5000);
    };
    this.poll = window.setTimeout(() => void tick(), 5000);
  }
  private stopPolling() {
    if (this.poll !== null) window.clearTimeout(this.poll);
    this.poll = null;
  }

  /** 查一次（「我登录好了」也走这里）；连上了返回 true，并安排重跑 */
  async checkNow(): Promise<boolean> {
    const r = await this.check();
    if (r.kind !== "ok") return false;
    this.stopPolling();
    this.login = { step: 3, openedAt: null, polling: false, gaveUp: false };
    this.health = null;
    this.emit();
    window.setTimeout(() => {
      this.login = { step: 1, openedAt: null, polling: false, gaveUp: false };
      if (this.last) void this.request(this.last.action, this.last.param);
      else this.emit();
    }, 1500);
    return true;
  }

  /** 不花额度地查登录：跑各家的状态命令；不传就是设置里选的那个 */
  async loginStatus(engine?: Engine): Promise<LoginState> {
    if (!this.canRun) return { state: "unknown", detail: "在电脑上检查登录" };
    let path: string;
    const { fs } = this.node();
    try {
      path = await this.resolve(engine?.bin ?? this.commandName());
      fs.accessSync(path, fs.constants.X_OK);
    } catch (e) { return { state: "noCommand", detail: (e as Error).message }; }
    const id = (engine ?? this.settings().engine)?.id;
    if (!id) return { state: "unknown", detail: "已找到命令，登录状态待验证" };
    return new Promise(resolve => this.node().cp.execFile(path, { claude: ["auth", "status"], codex: ["login", "status"], agy: ["login", "--status"] }[id], { env: binEnv(path), timeout: 10000 }, (err, out, stderr) => {
      resolve(parseLoginStatus(id, err ? err.code ?? null : 0, id === "claude" ? out.trim() : [out, stderr].join("\n").trim()));
    }));
  }

  /** 这家能选的模型，不花额度：Claude 用固定别名（就是最新版）；Codex 读它缓存的模型目录（没有再跑 codex debug models）；
   *  agy 跑 agy models。查不到给空列表（下拉只剩「默认」和已选的） */
  listModels(engine: Engine): Promise<ModelInfo[]> {
    if (engine.models.length) return Promise.resolve(engine.models.map((id) => ({ id })));
    if (!this.canRun) return Promise.resolve([]);
    let p = this.modelLists.get(engine.id);
    if (!p) {
      p = this.readModels(engine).catch(() => []);
      this.modelLists.set(engine.id, p);
      // 查不到的不留缓存，下次再试（比如刚装好、刚登录）
      void p.then((l) => { if (!l.length) this.modelLists.delete(engine.id); });
    }
    return p;
  }

  private async readModels(engine: Engine): Promise<ModelInfo[]> {
    const { cp, fs, os } = this.node();
    if (engine.id === "codex") {
      try {
        const list = parseCodexModels(fs.readFileSync(os.homedir() + "/.codex/models_cache.json", "utf8"));
        if (list.length) return list;
      } catch { /* 没有缓存就问命令行 */ }
    }
    const path = await this.resolve(engine.bin);
    const args = engine.id === "codex" ? ["debug", "models"] : ["models"];
    return new Promise((resolve) => cp.execFile(path, args, { env: binEnv(path), timeout: 20_000 }, (err, out) => {
      resolve(err ? [] : engine.id === "codex" ? parseCodexModels(out) : parseAgyModels(out));
    }));
  }

  /** 设置里的「检查连接」：跑一次 claude -p "ok"，看是已连接、未登录还是找不到命令 */
  async check(): Promise<{ kind: AiHealth; text: string; path: string | null; raw?: string }> {
    let path: string;
    try {
      path = await this.resolve(this.commandName());
    } catch (e) {
      return { kind: "missing", text: (e as Error).message, path: null };
    }
    const { cp } = this.node();
    // spawn 边跑边看输出：命令行停下来等人登录就马上停掉、算没登录；最多等 60 秒
    return new Promise((res) => {
      let out = "", errOut = "", done = false;
      const finish = (kind: AiHealth | null, code: number | string | null, extra = "") => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const text = [out, errOut, extra].join("\n");
        const k = kind ?? classify(text, typeof code === "number" ? code : 1);
        if (k === "ok") this.health = null;
        if (k === "ok") return res({ kind: k, text: HEALTH_TEXT.ok, path });
        // 命令自己说的话：先找输出流里报的错，再找它说的第一句、报错输出的第一行；一行行的 JSON 不给人看
        const events = out.split("\n").flatMap((l) => parseStreamLine(l));
        const said = events.filter((e) => e.kind === "error" && saysWhy(e.text)).pop()?.text
          ?? events.find((e) => e.kind === "text")?.text
          ?? cleanStderr(errOut).split("\n").find((l) => l.trim())?.trim();
        const raw = maskSecrets(said ?? extra);
        const shown = k === "login" ? "要在终端里登录一次" : plainReason(k, `${said ?? ""}\n${text}`) ?? (raw || HEALTH_TEXT[k]);
        res({ kind: k, text: shown, path, ...(raw && raw !== shown && { raw }) });
      };
      const child = cp.spawn(path, buildArgv(this.settings().template, { prompt: "只回复两个字母：ok", tools: [], root: this.roots() }).args, { cwd: this.base, env: binEnv(path), stdio: ["ignore", "pipe", "pipe"] });
      const stop = () => { try { child.kill("SIGKILL"); } catch { /* 已经退出 */ } };
      const timer = setTimeout(() => { stop(); finish("error", null, "超过 60 秒没回应"); }, 60_000);
      const watch = (d: string) => { if (AUTH_PROMPT.test(d)) { stop(); finish("login", null); } };
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => { out += d; watch(d); });
      child.stderr?.on("data", (d: string) => { errOut += d; watch(d); });
      child.on("error", (e) => finish(null, (e as NodeJS.ErrnoException).code ?? 1, e.message));
      child.on("close", (code) => finish(null, code ?? 1));
    });
  }

  private async run(action: string, param: string) {
    const node = this.node();
    if (this.busy) throw new Error("AI 正在做另一件事，等它做完");
    const base = this.base;
    const withPortrait = needsPortrait(action, param);
    const portraitText = withPortrait ? await this.store.read(F.portrait).catch(() => null) : null;
    const { prompt, tools } = composePrompt(
      this.actions,
      action,
      param,
      withPortrait ? { read: (rel) => (rel === F.portrait ? portraitText : null) } : undefined,
    );
    const s = this.settings();
    // AI 要跑 node .lifesystem/cli.mjs：找不到 node 也照常跑，AI 自己会报
    if (this.nodeBin === undefined) this.nodeBin = await this.resolve("node").catch(() => null);
    const nodeBin = this.nodeBin;
    const read = nodeBin ? [...new Set([dirOf(nodeBin), dirOf(node.fs.realpathSync(nodeBin))])] : [];
    const { cmd, args } = buildArgv(s.template, { prompt, tools, root: this.roots(), read });
    const full = await this.resolve(cmd);
    const env = nodeBin ? binEnv(full, nodeBin) : binEnv(full);
    if (!this.store.readOnly) syncCli(node, base, this.version);

    let originalInbox: Set<string> | undefined;
    this.runner = new AiRunner({
      spawn: node.cp.spawn,
      cwd: base,
      env,
      snapshot: () => {
        const snapshot = nodeSnapshot(base, node.fs);
        if (action === "导入" && !originalInbox) originalInbox = new Set([...snapshot.keys()].filter(p => p.startsWith(inboxPrefix)));
        return snapshot;
      },
      timeoutMs: Math.max(1, s.timeoutMin) * 60_000,
      realpath: node.fs.realpathSync,
    });
    this.health = null;
    const log: AiLog = (this.log = { action, param, started: Date.now(), events: [], changes: [], result: null });
    this.emit();
    this.backgroundText = action === "导入" ? new Set() : null;
    const visible = (path: string) => action !== "导入" || ((!path.startsWith(inboxPrefix) || !!originalInbox?.has(path)) && !this.backgroundText?.has(path));
    // 跑的时候用户自己在主页上改的（记一笔、打勾、心情）：不算 AI 改的；AI 也动过的照算
    const mine = new Set<string>(), others = new Set<string>();
    const stopTracking = this.trackChanges(log, visible, (path) => {
      const own = this.store.justWrote(path);
      (own ? mine : others).add(path);
      return own;
    });
    try {
      const finish = await beforeRun({ base, env, ...node });
      const result = await this.runner.run(full, args, (e) => {
        log.events.push(e);
        this.emit();
      });
      Object.assign(log, await finish(result.changes));
      if (action === "导入") {
        result.changes.added = result.changes.added.filter(visible);
        result.changes.changed = result.changes.changed.filter(visible);
        result.changes.removed = result.changes.removed.filter(visible);
        if (log.added) log.added = log.added.filter(f => visible(f.path));
      }
      const byAi = (path: string) => !mine.has(path) || others.has(path);
      result.changes = { added: result.changes.added.filter(byAi), changed: result.changes.changed.filter(byAi), removed: result.changes.removed.filter(byAi) };
      if (!this.store.readOnly) {
        await archiveAnsweredAsk(this.store, param, result).catch((e) => console.error("[咕咕] 归档询问", e));
        await appendAiJournal(this.store, { action, param, result }).catch((e) => console.error("[咕咕] 追加日志", e));
        await markVisionStart(this.store, result).catch((e) => console.error("[咕咕] 勾开始清单", e));
        if (action === "整理笔记" && result.ok && !result.cancelled) {
          await updateDeviceState(this.app, (st) => {
            st.ideaAnswersDoneAt = Math.max(st.ideaAnswersDoneAt ?? 0, Date.now());
          }).catch((e) => console.error("[咕咕] 记录整理回答时间", e));
        }
      }
      // 没跑通：认一认是不是没登录、额度用完、找不到命令，面板上给出怎么办
      if (!result.ok && !result.denied) {
        // 自动重试过的只看最后一次：前面几次的报错不算这一次的原因
        const last = log.events.slice(log.events.findLastIndex((e) => !!e.retry) + 1);
        const text = [result.error, result.raw ?? "", result.result, ...last.slice(-8).map((e) => e.text)].join("\n");
        let kind = classify(text, result.code || 1);
        // 「某某在你的地区没有」也可能是 AI 在说笔记里的事：命令行自己报的才算
        if (kind === "region" && !isRegionError(`${result.error}\n${result.raw ?? ""}`)) kind = "error";
        if (kind !== "error") this.health = { kind, detail: text };
        // 任务列表和面板上写人话，原文留在 result.raw
        result.error = plainReason(kind, text) ?? result.error;
      }
      log.result = result;
      this.emit();
      this.onFinish();
      return result;
    } finally {
      stopTracking();
      this.backgroundText = null;
    }
  }

  /** 跑的时候听库里的文件事件（own 说是插件自己写的不算），记进这次的改动列表（面板上实时显示）；返回停止监听 */
  private trackChanges(log: AiLog, visible: (path: string) => boolean, own: (path: string) => boolean) {
    const record = (path: string, kind: AiChange["kind"], from?: string) => {
      if (own(path) || !visible(path)) return;
      const next = recordVaultEvent(log.changes, path, kind, from);
      if (next === log.changes) return;
      log.changes = next;
      this.emit();
    };
    const refs = [
      this.app.vault.on("create", (f: TAbstractFile) => { if (f instanceof TFile) record(f.path, "新建"); }),
      this.app.vault.on("modify", (f: TAbstractFile) => { if (f instanceof TFile) record(f.path, "修改"); }),
      this.app.vault.on("delete", (f: TAbstractFile) => { if (f instanceof TFile) record(f.path, "删除"); }),
      this.app.vault.on("rename", (f: TAbstractFile, oldPath: string) => { if (f instanceof TFile) record(f.path, "改名", oldPath); }),
    ];
    return () => {
      for (const ref of refs) this.app.vault.offref(ref);
    };
  }

  /** 手机、iPad 发来的请求（状态: 待处理） */
  async pendingRequests() {
    const out = await listPending(this.store);
    this.pending = out.length;
    return out;
  }

  /** 这件手机请求已经排进队列（在跑或等着跑） */
  isQueued(action: string, param: string) {
    return this.phoneJobs.has(jobKey(action, param));
  }

  /** 把手机请求逐条排进队列（和电脑上点的按钮同一个队列，一次只跑一件） */
  async processRequests() {
    if (!this.canRun) return;
    await enqueueRequests(this.store, this.queue, this.phoneJobs);
    await this.pendingRequests();
    this.emit();
  }
}
