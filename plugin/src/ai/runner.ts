// 报「所在地区用不了」时自己再试几次（agy 时好时坏）：只在这一次确定没动过文件时；别的错不重试。
// 跑 AI 命令行：工作目录是库；同时只跑一个；有超时和取消；输出一行行交给界面；跑完列出改了哪些文件。
// spawn 和快照由调用方传进来（电脑上用 Node 的，测试里也用 Node 的，手机上不会用到这里）。
import type { ChildProcess, SpawnOptions } from "child_process";
import { parseStreamLine, type AiEvent } from "./stream";
import { diffSnapshots, type Snapshot } from "./snapshot";
import { AUTH_PROMPT, cleanStderr, isRegionError, maskSecrets, saysWhy } from "./doctor";

export interface RunResult {
  ok: boolean;
  code: number | null;
  timedOut: boolean;
  cancelled: boolean;
  error: string;
  /** 命令行报错的原文（遮掉了密钥和邮箱）；没报错就没有这个键 */
  raw?: string;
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
  /** 地区错误重试前等多久（测试里调短） */
  retryMs?: number;
}

const OFFLINE_MS = 60_000;
const REGION_RETRIES = 3;
const RETRY_MS = 2000;

/** 跑一次命令的结果；mayWrite：用过可能改文件的工具 */
interface Attempt { code: number | null; error: string; raw: string; result: string; denied: string; timedOut: boolean; mayWrite: boolean }

export class AiRunner {
  busy = false;
  private child: ChildProcess | null = null;
  private cancelled = false;
  /** 正在等下一次重试：调它就不等了 */
  private wake: (() => void) | null = null;
  constructor(private o: RunnerOpts) {}

  cancel() {
    if (!this.child && !this.wake) return;
    this.cancelled = true;
    this.wake?.();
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
    const deadline = Date.now() + this.o.timeoutMs; // 重试也算在同一个时限里
    try {
      const before = this.o.snapshot();
      let a = await this.attempt(cmd, args, onEvent, deadline);
      for (let n = 1; n <= REGION_RETRIES && this.retryable(a, before); n++) {
        onEvent({ kind: "tool", text: `所在地区用不了，重试 ${n}/${REGION_RETRIES}`, retry: true });
        await this.pause(this.o.retryMs ?? RETRY_MS);
        if (this.cancelled) break;
        a = await this.attempt(cmd, args, onEvent, deadline);
      }
      const error = this.cancelled ? "已取消" : a.timedOut ? "超时，已经停下" : maskSecrets(a.error);
      const raw = this.cancelled ? "" : maskSecrets(a.raw);
      const changes = diffSnapshots(before, this.o.snapshot());
      return { ok: a.code === 0 && !error, code: a.code, timedOut: a.timedOut, cancelled: this.cancelled, error, ...(raw && { raw }), result: a.result, ...(a.denied && { denied: a.denied }), changes };
    } finally {
      this.child = null;
      this.busy = false;
    }
  }

  /** 能不能重试：确实是地区错误，而且确定没动过文件（没用过可能写的工具，库里的文件也一个没变；快照拍不成就当动过） */
  private retryable(a: Attempt, before: Snapshot): boolean {
    if (this.cancelled || a.timedOut || a.mayWrite || a.denied || (a.code === 0 && !a.error) || !isRegionError(`${a.error}\n${a.raw}`)) return false;
    try {
      const d = diffSnapshots(before, this.o.snapshot());
      return !d.added.length && !d.changed.length && !d.removed.length;
    } catch {
      return false;
    }
  }

  private async pause(ms: number) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => { clearTimeout(timer); resolve(); };
    });
    this.wake = null;
  }

  /** 起一次命令行，读到它退出 */
  private async attempt(cmd: string, args: string[], onEvent: (e: AiEvent) => void, deadline: number): Promise<Attempt> {
    const roots = [this.o.cwd, this.o.realpath?.(this.o.cwd) ?? ""];
    let timedOut = false;
    let error = "";
    let raw = "";
    let result = "";
    let lastText = "";
    let denied = "";
    let stopped = "";
    let reason = "";
    let mayWrite = false;
    let code: number | null = null;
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
      }, Math.max(0, deadline - Date.now()));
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
        if (e.kind === "error" && !e.denied && saysWhy(e.text)) reason = e.text;
        mayWrite ||= !!e.mayWrite;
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
        const said = cleanStderr(err);
        raw = [...new Set([reason, said])].filter(Boolean).join("\n");
        // 先用输出流里报的原因，再用报错输出；都没有时，它最后说的那句往往就是原因
        if (c !== 0 && !error) error = reason || said || (lastText ? `${lastText.slice(0, 200)}（退出码 ${c}）` : `退出码 ${c}`);
        // 退出码 0 也不一定做完了（agy 跳过没放行的步骤后照样报成功）
        if (c === 0 && !error) error = denied ? `没做完：「${denied}」没放行，AI 停在了这一步` : stopped;
        resolve();
      });
    });
    this.child = null;
    return { code, error, raw, result: result || lastText, denied, timedOut, mayWrite };
  }
}
