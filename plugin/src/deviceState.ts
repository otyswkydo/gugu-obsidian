// 跨设备的业务状态（.lifesystem/state.json）：随库同步，读写走 Obsidian 的 vault.adapter（点目录不被 vault 收录）。
// 只放跨设备要一致的业务进度；本机专属信息（AI 登录态、AI 命令路径、视图展开等偏好）仍留本机 localStorage。
import type { App, Events } from "obsidian";
import { isDate } from "./day";
import { LS_DIR } from "./upgrade/version";
import { withStateLock } from "./stateLock";
import { cloneAskHistory, parseAskHistory, type AskHistoryState } from "./vault/askHistory";
import { STEPS, stepIndex, type StepId } from "./modules/onboarding/copy";
import { migrateProgress } from "./modules/onboarding/progress";

export const STATE_PATH = `${LS_DIR}/state.json`;

/** 本机 AI 登录态（不跨设备，留本机 localStorage） */
export const AI_LOGIN_OK_KEY = "lifesystem-ai-login-ok";

const LEGACY_ONBOARDING_KEY = "lifesystem-onboarding-v1";
const LEGACY_OPENQ_SEEN_KEY = "lifesystem-openq-seen";
const LEGACY_ANSWERS_SENT_KEY = "lh-idea-answers-sent";
const MIGRATED_KEY = "lifesystem-device-state-migrated";

interface OnboardingState {
  step?: StepId;
  skipped?: StepId[];
}

export interface AutoReviewState {
  /** 已自动排过 AI 的周编号（如 2026-W50） */
  weeklyQueued?: string[];
  /** 因数据太少跳过自动出题的周编号 */
  weeklyThin?: string[];
  /** 用户删掉/放弃的周编号 */
  weeklySkipped?: string[];
  /** 连续一题没答的周数（达到 2 时暂停自动出题） */
  weeklyZeroStreak?: number;
  /** 已自动排过 AI 的季度编号（如 2026-Q4） */
  quarterQueued?: string[];
  /** 因数据太少跳过自动出题的季度编号 */
  quarterThin?: string[];
  /** 用户删掉/放弃的季度编号 */
  quarterSkipped?: string[];
}

interface AutoOrganizeState {
  /** 已自动排过 AI「整理笔记」的逻辑日（如 2026-12-22） */
  queuedDays?: string[];
}

export interface DeviceState {
  version: 1;
  onboarding?: OnboardingState;
  openqSeen?: Record<string, string>;
  ideaAnswersDoneAt?: number;
  autoReview?: AutoReviewState;
  autoOrganize?: AutoOrganizeState;
  askHistory?: AskHistoryState;
}

const VALID_STEPS = new Set<string>(STEPS.map((s) => s.id));
const isStepId = (x: unknown): x is StepId => typeof x === "string" && VALID_STEPS.has(x);
const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const ISO_WEEK_RE = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;
const QUARTER_RE = /^\d{4}-Q[1-4]$/;
const MAX_WEEKS = 16;
const MAX_QUARTERS = 8;
const MAX_ORGANIZE_DAYS = 14;

function cleanPeriods(raw: unknown, re: RegExp, max: number): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = [...new Set(raw.filter((x): x is string => typeof x === "string" && re.test(x)))].sort().slice(-max);
  return list.length ? list : undefined;
}

function parseAutoOrganize(raw: unknown): AutoOrganizeState | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.queuedDays)) return undefined;
  const queuedDays = [...new Set(raw.queuedDays.filter((x): x is string => typeof x === "string" && isDate(x)))].sort().slice(-MAX_ORGANIZE_DAYS);
  return queuedDays.length ? { queuedDays } : undefined;
}

function parseAutoReview(raw: unknown): AutoReviewState | undefined {
  if (!isRecord(raw)) return undefined;
  const weeklyQueued = cleanPeriods(raw.weeklyQueued, ISO_WEEK_RE, MAX_WEEKS);
  const weeklyThin = cleanPeriods(raw.weeklyThin, ISO_WEEK_RE, MAX_WEEKS);
  const weeklySkipped = cleanPeriods(raw.weeklySkipped, ISO_WEEK_RE, MAX_WEEKS);
  const weeklyZeroStreak = typeof raw.weeklyZeroStreak === "number" && Number.isInteger(raw.weeklyZeroStreak) && raw.weeklyZeroStreak > 0
    ? raw.weeklyZeroStreak
    : undefined;
  const quarterQueued = cleanPeriods(raw.quarterQueued, QUARTER_RE, MAX_QUARTERS);
  const quarterThin = cleanPeriods(raw.quarterThin, QUARTER_RE, MAX_QUARTERS);
  const quarterSkipped = cleanPeriods(raw.quarterSkipped, QUARTER_RE, MAX_QUARTERS);
  const out: AutoReviewState = {
    ...(weeklyQueued ? { weeklyQueued } : {}),
    ...(weeklyThin ? { weeklyThin } : {}),
    ...(weeklySkipped ? { weeklySkipped } : {}),
    ...(weeklyZeroStreak !== undefined ? { weeklyZeroStreak } : {}),
    ...(quarterQueued ? { quarterQueued } : {}),
    ...(quarterThin ? { quarterThin } : {}),
    ...(quarterSkipped ? { quarterSkipped } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** 解析 state.json；文件为空、写坏或格式不对时当成空状态 */
export function parseDeviceState(raw: string | null): DeviceState {
  const empty: DeviceState = { version: 1 };
  if (!raw) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!isRecord(parsed)) return empty;

  const out: DeviceState = { version: 1 };

  if (isRecord(parsed.onboarding)) {
    const step = isStepId(parsed.onboarding.step) ? parsed.onboarding.step : undefined;
    const skipped = Array.isArray(parsed.onboarding.skipped)
      ? [...new Set(parsed.onboarding.skipped.filter(isStepId))]
      : undefined;
    if (step !== undefined || (skipped && skipped.length > 0)) {
      out.onboarding = {
        ...(step !== undefined ? { step } : {}),
        ...(skipped && skipped.length > 0 ? { skipped } : {}),
      };
    }
  }

  if (isRecord(parsed.openqSeen)) {
    const seen: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.openqSeen)) {
      if (typeof v === "string" && v) seen[k] = v;
    }
    if (Object.keys(seen).length > 0) out.openqSeen = seen;
  }

  if (typeof parsed.ideaAnswersDoneAt === "number" && Number.isFinite(parsed.ideaAnswersDoneAt) && parsed.ideaAnswersDoneAt >= 0) {
    out.ideaAnswersDoneAt = parsed.ideaAnswersDoneAt;
  }

  const autoReview = parseAutoReview(parsed.autoReview);
  if (autoReview) out.autoReview = autoReview;

  const autoOrganize = parseAutoOrganize(parsed.autoOrganize);
  if (autoOrganize) out.autoOrganize = autoOrganize;
  const askHistory = parseAskHistory(parsed.askHistory);
  if (askHistory) out.askHistory = askHistory;

  return out;
}

function mergeOnboarding(a?: OnboardingState, b?: OnboardingState): OnboardingState | undefined {
  if (!a && !b) return undefined;
  const skipped = [...new Set([...(a?.skipped ?? []), ...(b?.skipped ?? [])])];
  let step: StepId | undefined = a?.step;
  if (b?.step !== undefined) {
    step = step === undefined || stepIndex(b.step) > stepIndex(step) ? b.step : step;
  }
  if (step === undefined && skipped.length === 0) return undefined;
  return {
    ...(step !== undefined ? { step } : {}),
    ...(skipped.length > 0 ? { skipped } : {}),
  };
}

function mergeOpenqSeen(a?: Record<string, string>, b?: Record<string, string>): Record<string, string> | undefined {
  if (!a && !b) return undefined;
  const out: Record<string, string> = { ...(a ?? {}) };
  for (const [k, v] of Object.entries(b ?? {})) {
    if (!out[k] || v > out[k]) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function cloneState(st: DeviceState): DeviceState {
  return {
    version: 1,
    ...(st.onboarding
      ? {
          onboarding: {
            ...(st.onboarding.step !== undefined ? { step: st.onboarding.step } : {}),
            ...(st.onboarding.skipped ? { skipped: [...st.onboarding.skipped] } : {}),
          },
        }
      : {}),
    ...(st.openqSeen ? { openqSeen: { ...st.openqSeen } } : {}),
    ...(st.ideaAnswersDoneAt !== undefined ? { ideaAnswersDoneAt: st.ideaAnswersDoneAt } : {}),
    ...(st.autoReview
      ? {
          autoReview: {
            ...(st.autoReview.weeklyQueued ? { weeklyQueued: [...st.autoReview.weeklyQueued] } : {}),
            ...(st.autoReview.weeklyThin ? { weeklyThin: [...st.autoReview.weeklyThin] } : {}),
            ...(st.autoReview.weeklySkipped ? { weeklySkipped: [...st.autoReview.weeklySkipped] } : {}),
            ...(st.autoReview.weeklyZeroStreak !== undefined ? { weeklyZeroStreak: st.autoReview.weeklyZeroStreak } : {}),
            ...(st.autoReview.quarterQueued ? { quarterQueued: [...st.autoReview.quarterQueued] } : {}),
            ...(st.autoReview.quarterThin ? { quarterThin: [...st.autoReview.quarterThin] } : {}),
            ...(st.autoReview.quarterSkipped ? { quarterSkipped: [...st.autoReview.quarterSkipped] } : {}),
          },
        }
      : {}),
    ...(st.autoOrganize
      ? {
          autoOrganize: {
            ...(st.autoOrganize.queuedDays ? { queuedDays: [...st.autoOrganize.queuedDays] } : {}),
          },
        }
      : {}),
    ...(st.askHistory ? { askHistory: cloneAskHistory(st.askHistory) } : {}),
  };
}

/** 供同步界面代码（如 loadProgress）读取最近一次从磁盘读到的快照 */
const cache = new WeakMap<object, DeviceState>();
/** 本次会话已完成旧 localStorage 迁移的 app */
const migratedApps = new WeakSet<object>();
const migratingApps = new WeakMap<object, Promise<void>>();
/** 监听着 state.json 改动的 app（电脑端，vault 的 raw 事件连点目录也报）；在这里的才信缓存 */
const watched = new WeakSet<object>();
/** 读过以后 state.json 没再变：readDeviceState 直接给缓存，不读盘 */
const fresh = new WeakSet<object>();
/** state.json 变过几次：读盘期间又变了，读到的不算新 */
const changes = new WeakMap<object, number>();

/** 电脑端：state.json 一变（本机写、别的设备同步来）就作废缓存。手机不注册，照旧每次读盘 */
export function watchDeviceState(app: App, register: (ref: ReturnType<Events["on"]>) => void) {
  watched.add(app);
  register((app.vault as unknown as Events).on("raw", (path: unknown) => {
    if (path !== STATE_PATH) return;
    fresh.delete(app);
    changes.set(app, (changes.get(app) ?? 0) + 1);
  }));
}

async function readRaw(app: App): Promise<DeviceState> {
  const a = app.vault?.adapter;
  const before = changes.get(app);
  let raw: string | null = null;
  try {
    if (a?.exists && await a.exists(STATE_PATH)) raw = await a.read(STATE_PATH);
  } catch {
    raw = null;
  }
  const st = parseDeviceState(raw);
  cache.set(app, st);
  if (watched.has(app) && changes.get(app) === before) fresh.add(app);
  return st;
}

async function writeWithLock(app: App, mutator: (cur: DeviceState) => DeviceState | void): Promise<DeviceState> {
  return withStateLock(async () => {
    const cur = await readRaw(app);
    const draft = cloneState(cur);
    const res = mutator(draft) ?? draft;
    const next = parseDeviceState(JSON.stringify({ ...res, version: 1 }));
    const a = app.vault.adapter;
    if (typeof a.mkdir === "function" && !(await a.exists(LS_DIR))) {
      await a.mkdir(LS_DIR).catch(() => {});
    }
    await a.write(STATE_PATH, JSON.stringify(next, null, 2) + "\n");
    cache.set(app, next);
    return next;
  });
}

/** 第一次运行时把本机旧 localStorage 键合并进 .lifesystem/state.json（并把 loginOk 留在本机新键），之后不再读旧键 */
async function ensureMigrated(app: App, readOnly = false): Promise<void> {
  if (readOnly || migratedApps.has(app)) return;
  if (typeof app.loadLocalStorage !== "function" || typeof app.saveLocalStorage !== "function") {
    migratedApps.add(app);
    return;
  }
  if (app.loadLocalStorage(MIGRATED_KEY)) {
    migratedApps.add(app);
    return;
  }
  const existing = migratingApps.get(app);
  if (existing) return existing;

  const job = (async () => {
    const rawOnb = app.loadLocalStorage(LEGACY_ONBOARDING_KEY);
    const rawSeen = app.loadLocalStorage(LEGACY_OPENQ_SEEN_KEY);
    const rawSent = app.loadLocalStorage(LEGACY_ANSWERS_SENT_KEY);

    let legOnb: OnboardingState | undefined;
    if (rawOnb != null) {
      const p = migrateProgress(rawOnb);
      if (p.loginOk && !app.loadLocalStorage(AI_LOGIN_OK_KEY)) {
        app.saveLocalStorage(AI_LOGIN_OK_KEY, p.loginOk);
      }
      const step = isStepId(p.step) ? p.step : undefined;
      const skipped = (p.skipped ?? []).filter(isStepId);
      if (step !== undefined || skipped.length > 0) {
        legOnb = { ...(step !== undefined ? { step } : {}), ...(skipped.length > 0 ? { skipped: [...new Set(skipped)] } : {}) };
      }
    }

    let legSeen: Record<string, string> | undefined;
    if (isRecord(rawSeen)) {
      const seen: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawSeen)) {
        if (typeof v === "string" && v) seen[k] = v;
      }
      if (Object.keys(seen).length > 0) legSeen = seen;
    }

    const sentNum = rawSent != null ? Number(rawSent) : NaN;
    const legSent = Number.isFinite(sentNum) && sentNum > 0 ? sentNum : undefined;

    if (legOnb || legSeen || legSent !== undefined) {
      await writeWithLock(app, (cur) => {
        const mergedOnb = mergeOnboarding(cur.onboarding, legOnb);
        if (mergedOnb) cur.onboarding = mergedOnb;
        const mergedSeen = mergeOpenqSeen(cur.openqSeen, legSeen);
        if (mergedSeen) cur.openqSeen = mergedSeen;
        if (legSent !== undefined) {
          cur.ideaAnswersDoneAt = Math.max(cur.ideaAnswersDoneAt ?? 0, legSent);
        }
      });
    }

    app.saveLocalStorage(LEGACY_ONBOARDING_KEY, null);
    app.saveLocalStorage(LEGACY_OPENQ_SEEN_KEY, null);
    app.saveLocalStorage(LEGACY_ANSWERS_SENT_KEY, null);
    app.saveLocalStorage(MIGRATED_KEY, 1);
    migratedApps.add(app);
  })();

  migratingApps.set(app, job);
  try {
    await job;
  } finally {
    migratingApps.delete(app);
  }
}

/** 从磁盘读取最新的跨设备状态（首次运行自动合并旧 localStorage） */
export async function readDeviceState(app: App, opts?: { readOnly?: boolean }): Promise<DeviceState> {
  await ensureMigrated(app, opts?.readOnly);
  const hit = fresh.has(app) ? cache.get(app) : undefined;
  // 给一份拷贝：调用方改了也不会弄脏缓存
  return hit ? cloneState(hit) : readRaw(app);
}

/** 读-改-写更新跨设备状态，只改 mutator 动到的字段，不覆盖其他字段 */
export async function updateDeviceState(
  app: App,
  mutator: (cur: DeviceState) => DeviceState | void,
  opts?: { readOnly?: boolean },
): Promise<DeviceState> {
  if (opts?.readOnly) return readRaw(app);
  await ensureMigrated(app, false);
  return writeWithLock(app, mutator);
}

/** 同步读取最近一次读/写缓存的跨设备状态 */
export function cachedDeviceState(app: App): DeviceState {
  return cache.get(app) ?? { version: 1 };
}
