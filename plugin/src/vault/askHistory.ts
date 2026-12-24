// 问卷轮次与季度量表的轻量历史记录（存在 .lifesystem/state.json 的 askHistory 字段）。
// 独立于 deviceState.ts 的旧迁移逻辑，避免与 onboarding / planAsk / rounds 形成依赖环。
import type { Store } from "../store";
import { LS_DIR } from "../upgrade/version";
import { withStateLock } from "../stateLock";

const STATE_PATH = `${LS_DIR}/state.json`;
const QUARTER_RE = /^\d{4}-Q[1-4]$/;
const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

export interface AskRoundRecord {
  path: string;
  round: number;
}

export interface AskHistoryState {
  /** 已归档询问的最新轮次记录：key → { path, round } */
  rounds?: Record<string, AskRoundRecord>;
  /** 已从旧库归档目录补查过的 key */
  roundsChecked?: string[];
  /** 已完成计分或放弃的季度量表：YYYY-Qn → "scored" | "discarded" */
  quarterScales?: Record<string, "scored" | "discarded">;
  /** 是否已从旧库 整理/41 复盘/询问/归档/ 补录过季度量表记录 */
  quarterScalesBackfilled?: boolean;
}

export function parseAskHistory(raw: unknown): AskHistoryState | undefined {
  if (!isRecord(raw)) return undefined;
  let rounds: Record<string, AskRoundRecord> | undefined;
  if (isRecord(raw.rounds)) {
    const map: Record<string, AskRoundRecord> = {};
    for (const [k, v] of Object.entries(raw.rounds)) {
      if (isRecord(v) && typeof v.path === "string" && v.path && typeof v.round === "number" && Number.isInteger(v.round) && v.round >= 1) {
        map[k] = { path: v.path, round: v.round };
      }
    }
    if (Object.keys(map).length > 0) rounds = map;
  }
  const roundsChecked = Array.isArray(raw.roundsChecked)
    ? [...new Set(raw.roundsChecked.filter((x): x is string => typeof x === "string" && !!x))].sort()
    : undefined;
  let quarterScales: Record<string, "scored" | "discarded"> | undefined;
  if (isRecord(raw.quarterScales)) {
    const map: Record<string, "scored" | "discarded"> = {};
    for (const [k, v] of Object.entries(raw.quarterScales)) {
      if (QUARTER_RE.test(k) && (v === "scored" || v === "discarded")) map[k] = v;
    }
    if (Object.keys(map).length > 0) quarterScales = map;
  }
  const quarterScalesBackfilled = raw.quarterScalesBackfilled === true ? true : undefined;
  const out: AskHistoryState = {
    ...(rounds ? { rounds } : {}),
    ...(roundsChecked?.length ? { roundsChecked } : {}),
    ...(quarterScales ? { quarterScales } : {}),
    ...(quarterScalesBackfilled ? { quarterScalesBackfilled } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

export function cloneAskHistory(h: AskHistoryState): AskHistoryState {
  return {
    ...(h.rounds ? { rounds: Object.fromEntries(Object.entries(h.rounds).map(([k, v]) => [k, { ...v }])) } : {}),
    ...(h.roundsChecked ? { roundsChecked: [...h.roundsChecked] } : {}),
    ...(h.quarterScales ? { quarterScales: { ...h.quarterScales } } : {}),
    ...(h.quarterScalesBackfilled ? { quarterScalesBackfilled: true } : {}),
  };
}


function parseRoot(raw: string | null): Record<string, unknown> {
  if (!raw) return { version: 1 };
  try {
    const parsed = JSON.parse(raw);
    return isRecord(parsed) ? { version: 1, ...parsed } : { version: 1 };
  } catch {
    return { version: 1 };
  }
}

export async function readAskHistory(store: Store): Promise<AskHistoryState> {
  const raw = await store.read(STATE_PATH).catch(() => null);
  return parseAskHistory(parseRoot(raw).askHistory) ?? {};
}

export async function updateAskHistory(
  store: Store,
  mutator: (cur: AskHistoryState) => AskHistoryState | void,
): Promise<AskHistoryState> {
  return withStateLock(async () => {
    let result: AskHistoryState = {};
    await store.update(STATE_PATH, (raw) => {
      const root = parseRoot(raw);
      const cur = parseAskHistory(root.askHistory) ?? {};
      const draft = cloneAskHistory(cur);
      const next = parseAskHistory(mutator(draft) ?? draft);
      result = next ?? {};
      if (next) root.askHistory = next;
      else delete root.askHistory;
      const out = JSON.stringify(root, null, 2) + "\n";
      return raw === out ? null : out;
    });
    return result;
  });
}
