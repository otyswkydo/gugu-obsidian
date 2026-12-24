// 不花额度的 AI 可用性检查：自动回顾（ADR-0018）与收件箱自动整理（ADR-0019）共用。
import type { AiHealth, LoginState } from "./doctor";
import type { Job } from "./queue";

export interface AutoAiHub {
  readonly canRun: boolean;
  readonly health: { kind: AiHealth; detail: string } | null;
  readonly queue: { readonly jobs: readonly Job[] };
  loginStatus(): Promise<LoginState>;
  request(action: string, param?: string): Promise<void>;
}

/** 按 hub 记住最近一次不花额度登录检查是否不可用，供只读渲染判断「未连接 AI」 */
const aiDownByHub = new WeakMap<object, boolean>();

export function isAiUnavailable(hub: Pick<AutoAiHub, "health"> | null | undefined): boolean {
  if (!hub) return false;
  if (hub.health?.kind === "login" || hub.health?.kind === "missing") return true;
  if (hub.health?.kind === "ok") return false;
  return aiDownByHub.get(hub) ?? false;
}

/** 不花额度地检查 AI 是否可用（未装命令或未登录返回 false） */
export async function checkAiAvailable(hub: AutoAiHub): Promise<boolean> {
  if (hub.health?.kind === "login" || hub.health?.kind === "missing") {
    aiDownByHub.set(hub, true);
    return false;
  }
  const st = await hub.loginStatus().catch((): LoginState => ({ state: "unknown", detail: "" }));
  if (st.state === "noCommand" || st.state === "loggedOut") {
    aiDownByHub.set(hub, true);
    return false;
  }
  if (st.state === "ok") aiDownByHub.set(hub, false);
  return true;
}
