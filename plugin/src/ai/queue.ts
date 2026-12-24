// AI 任务队列：同一时间只跑一件，其余按先后排队；可以取消；失败的留在队里，用「重试」再跑。
// 运行本身（exec）由调用方传进来：电脑上是 AiHub 的一次命令行运行，测试里是假 AI。
export interface JobResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

type JobStatus = "排队" | "运行中" | "失败";

export interface Job {
  onSuccess?: () => Promise<void>;
  id: number;
  action: string;
  param: string;
  status: JobStatus;
  error: string;
}

export class AiQueue {
  jobs: Job[] = [];
  private seq = 0;
  private running: Job | null = null;
  private settle: (() => void)[] = [];

  constructor(
    private exec: (job: Job) => Promise<JobResult>,
    private stop: () => void,
    private onChange: () => void = () => {},
  ) {}

  /** 排一件事。同样的动作和参数已经在排队或在跑：不重复排。以前失败过的同一件：换成这次的 */
  enqueue(action: string, param = "", onSuccess?: Job["onSuccess"]): Job | null {
    const same = this.jobs.find((j) => j.action === action && j.param === param);
    if (same && same.status !== "失败") return null;
    if (same) this.jobs.splice(this.jobs.indexOf(same), 1);
    const job: Job = { id: ++this.seq, action, param, status: "排队", error: "", onSuccess: onSuccess ?? same?.onSuccess };
    this.jobs.push(job);
    this.onChange();
    void this.pump();
    return job;
  }

  /** 取消：排队的直接拿掉；在跑的结束进程（它跑完就从队里消失） */
  cancel(id: number) {
    const j = this.jobs.find((x) => x.id === id);
    if (!j) return;
    if (j.status === "运行中") return this.stop();
    this.jobs.splice(this.jobs.indexOf(j), 1);
    this.onChange();
  }

  /** 把失败的那件从队里拿掉 */
  private failed = (id: number) => this.jobs.find((x) => x.id === id && x.status === "失败");

  dismiss(id: number) {
    const j = this.failed(id);
    if (!j) return;
    this.jobs.splice(this.jobs.indexOf(j), 1);
    this.onChange();
  }

  /** 失败的那件再跑一次 */
  retry(id: number) {
    const j = this.failed(id);
    if (j) this.enqueue(j.action, j.param);
  }

  /** 排队和在跑的都做完（失败的不算）以后才返回 */
  idle(): Promise<void> {
    return this.jobs.some((j) => j.status !== "失败") ? new Promise((r) => this.settle.push(r)) : Promise.resolve();
  }

  private async pump() {
    if (this.running) return;
    for (let job = this.jobs.find((j) => j.status === "排队"); job; job = this.jobs.find((j) => j.status === "排队")) {
      this.running = job;
      job.status = "运行中";
      this.onChange();
      let r: JobResult;
      try {
        r = await this.exec(job);
      } catch (e) {
        r = { ok: false, error: (e as Error).message };
      }
      // AI 已经跑成功：收尾出错只记下来，不把这件事标成失败（不然重试会让 AI 再做一遍）
      if (r.ok && !r.cancelled) await job.onSuccess?.().catch((e) => console.error("[咕咕] AI 动作收尾", e));
      this.running = null;
      if (r.ok || r.cancelled) this.jobs.splice(this.jobs.indexOf(job), 1);
      else Object.assign(job, { status: "失败", error: r.error ?? "" });
      this.onChange();
    }
    for (const done of this.settle.splice(0)) done();
  }
}
