// 签到的读写：心情存在 整理/22 例行/签到/YYYY-MM.md。
import { mustBeLocal, type Store } from "../../store";
import { checkinPath, parseCheckin, setCheckin } from "./log";

export class CheckinService {
  constructor(private store: Store, private opts: { timeoutMs?: number } = {}) {}

  private local(path: string) {
    return mustBeLocal(this.store, path, `iCloud 文件还没下载下来：${path.split("/").pop()}`, this.opts.timeoutMs);
  }

  private async month(path: string) {
    const s = await this.store.state(path);
    if (s === "missing") return parseCheckin("");
    if (s === "remote") await this.local(path);
    return parseCheckin((await this.store.read(path)) ?? "");
  }

  async get(day: string): Promise<Map<string, number>> {
    return (await this.month(checkinPath(day))).days.get(day) ?? new Map();
  }

  /** 改某天的一项（读-改-写，只动那一行）；value 为 0 / null 清掉 */
  async set(day: string, key: string, value: number | null): Promise<void> {
    const path = checkinPath(day);
    await this.local(path);
    await this.store.update(path, (cur) => setCheckin(cur, day, key, value));
  }
}
