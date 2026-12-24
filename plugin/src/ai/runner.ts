// 跑 AI 命令行：工作目录是库；同时只跑一个；有超时和取消；输出一行行交给界面；跑完列出改了哪些文件。
// spawn 和快照由调用方传进来（电脑上用 Node 的，测试里也用 Node 的，手机上不会用到这里）。
import type { ChildProcess, SpawnOptions } from "child_process";
import { parseStreamLine, type AiEvent } from "./stream";
import { diffSnapshots, type Snapshot } from "./snapshot";
import { AUTH_PROMPT } from "./doctor";

export interface RunResult {
  ok: boolean;
  code: number | null;
  timedOut: boolean;
  cancelled: boolean;
  error: string;
  /** AI 最后说的那句话（stream-json 的 result） */
  result: string;
  /** 有一步没放行、被跳过了：跳过的是什么（ok 一定是 false） */
  denied?: string;
  changes: { added: string[]; changed: string[]; removed: string[] };
}

export interface RunnerOpts {
  spawn: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;
  cwd: string;
  snapshot: () => Snapshot;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  realpath?: (p: string) => string;
  /** 连着重试多久还没连上就停（测试里调短） */
  offlineMs?: number;
}

const OFFLINE_MS = 60_000;

export class AiRunner {
  busy = false;
  private child: ChildProcess | null = null;
  private cancelled = false;
  constructor(private o: RunnerOpts) {}

  cancel() {
    if (!this.child) return;
    this.cancelled = true;
    this.kill();
  }

  private kill() {
    const c = this.child;
    if (!c) return;
    c.kill("SIGTERM");
    setTimeout(() => {
      if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
    }, 2000);
  }

  async run(cmd: string, args: string[], onEvent: (e: AiEvent) => void): Promise<RunResult> {
    if (this.busy) throw new Error("AI 正在跑另一件事，等它做完");
    this.busy = true;
    this.cancelled = false;
    const roots = [this.o.cwd, this.o.realpath?.(this.o.cwd) ?? ""];
    const before = this.o.snapshot();
    let timedOut = false;
    let error = "";
    let result = "";
    let lastText = "";
    let denied = "";
    let stopped = "";
    let code: number | null = null;
    try {
      await new Promise<void>((resolve) => {
        let child: ChildProcess;
        try {
          child = this.o.spawn(cmd, args, { cwd: this.o.cwd, env: this.o.env ?? process.env, stdio: ["ignore", "pipe", "pipe"] });
        } catch (e) {
          error = (e as Error).message;
          return resolve();
        }
        this.child = child;
        const timer = setTimeout(() => {
          timedOut = true;
          this.kill();
        }, this.o.timeoutMs);
        let buf = "";
        let offline: ReturnType<typeof setTimeout> | undefined;
        // 命令行停下来等人登录：马上停掉，报「没登录」（否则要等到超时）
        const watchAuth = (d: string) => {
          if (error || !AUTH_PROMPT.test(d)) return;
          error = "需要登录：opening authentication page（在终端里登录一次）";
          this.kill();
        };
        const take = (e: AiEvent) => {
          if (e.kind === "result" && e.text) result = e.text;
          if (e.kind === "text") lastText = e.text; // 没有专门的 result（Codex）时，用最后一句话
          denied ||= e.denied ?? ""; // 第一处最具体；最后的 result 只说得出种类
          if (e.stopped) stopped = e.text;
          onEvent(e);
        };
        // 断网：命令行会重试几分钟（Codex 一直等网）。连着重试 OFFLINE_MS 还没连上就停，不让后面排着的一直等
        const onEvents = (events: AiEvent[]) => {
          for (const e of events) {
            if (!e.offline) { clearTimeout(offline); offline = undefined; }
            else offline ??= setTimeout(() => {
              error = "连不上 AI（network error）";
              this.kill();
            }, this.o.offlineMs ?? OFFLINE_MS);
            take(e);
          }
        };
        child.stdout?.setEncoding("utf8");
        child.stdout?.on("data", (d: string) => {
          watchAuth(d);
          buf += d;
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const l of lines) onEvents(parseStreamLine(l, ...roots));
        });
        let err = "";
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", (d: string) => { watchAuth(d); err += d; });
        child.on("error", (e) => {
          error = e.message;
        });
        child.on("close", (c) => {
          clearTimeout(timer);
          clearTimeout(offline);
          for (const e of parseStreamLine(buf, ...roots)) take(e); // 最后半行：不再开断网计时
          code = c;
          if (c !== 0 && !error) error = err.trim() || (lastText ? `${lastText.slice(0, 200)}（退出码 ${c}）` : `退出码 ${c}`); // 没有报错输出时，它最后说的那句往往就是原因
          // 退出码 0 也不一定做完了（agy 跳过没放行的步骤后照样报成功）
          if (c === 0 && !error) error = denied ? `没做完：「${denied}」没放行，AI 停在了这一步` : stopped;
          resolve();
        });
      });
    } finally {
      this.child = null;
      this.busy = false;
    }
    if (!result) result = lastText;
    if (timedOut) error = "超时，已经停下";
    if (this.cancelled) error = "已取消";
    const changes = diffSnapshots(before, this.o.snapshot());
    return { ok: code === 0 && !timedOut && !this.cancelled && !error, code, timedOut, cancelled: this.cancelled, error, result, ...(denied && { denied }), changes };
  }
}
