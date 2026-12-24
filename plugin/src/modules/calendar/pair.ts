import type { CalCreds, SubLinks } from "../../credentials";
import { LS_DIR } from "../../upgrade/version";

export const PAIR_PATH = `${LS_DIR}/calendar-pair.json`;
export const PAIR_TTL = 10 * 60_000;

/** 点目录用 vault.adapter 读写，测试可注入内存实现。 */
export interface PairFiles {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export interface PairPayload { creds: CalCreds; subs: SubLinks }

interface PairRecord {
  v: 1;
  id: string;
  iv: string;
  data: string;
  expiresAt: number;
}

const CODE_PREFIX = "咕咕日历:";
/** 改名以前发的连接码 */
const OLD_CODE_PREFIX = "人生系统日历:";
// 32 字节的 base64url 去掉填充后有 43 个字符，末字符低两位为零。
const CODE = /^([a-f0-9]{16})\.([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/u;
const WRONG_CODE = "连接码无效，请重新复制";
const encoder = new TextEncoder();

/** 这台设备上还没有这个码对应的密文（iCloud 还在同步）：等一会再读能好 */
class PairNotReady extends Error {}
/** 等同步最多等多久、隔多久再读一次 */
export const PAIR_WAIT = 2 * 60_000;
const PAIR_POLL = 3_000;

function matchCode(text: string): RegExpExecArray | null {
  const code = text.trim();
  const prefix = [CODE_PREFIX, OLD_CODE_PREFIX].find((p) => code.startsWith(p));
  return prefix ? CODE.exec(code.slice(prefix.length)) : null;
}

export function looksLikePairCode(text: string): boolean {
  return matchCode(text) !== null;
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromBase64(text: string) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

// 把编号和到期时间一并认证，改文件里的到期时间不能延长兑换期限。
function cipherParams(v: number, id: string, expiresAt: number, iv: Uint8Array<ArrayBuffer>): AesGcmParams {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify([v, id, expiresAt])) };
}

function parseRecord(raw: string): PairRecord | null {
  try {
    const record = JSON.parse(raw) as PairRecord | null;
    return record?.v === 1 && typeof record.id === "string" && /^[a-f0-9]{16}$/u.test(record.id)
      && typeof record.iv === "string" && typeof record.data === "string" && Number.isFinite(record.expiresAt)
      ? record : null;
  } catch {
    return null;
  }
}

function isPayload(value: unknown): value is PairPayload {
  const payload = value as Partial<PairPayload> | null;
  const creds = payload?.creds;
  const subs = payload?.subs;
  return typeof creds?.user === "string" && typeof creds.pass === "string"
    && (creds.base === undefined || typeof creds.base === "string")
    && Array.isArray(subs?.manual) && subs.manual.every((link) => typeof link === "string")
    && Array.isArray(subs.found) && subs.found.every((link) =>
      typeof link?.name === "string" && typeof link.url === "string" && typeof link.color === "string");
}

async function removePair(files: PairFiles, raw: string): Promise<void> {
  try {
    // 解密期间电脑可能重新发码，只清理这次读到的文件。
    if (await files.exists(PAIR_PATH) && await files.read(PAIR_PATH) === raw) await files.remove(PAIR_PATH);
  } catch {
    console.warn("[咕咕] 日历连接码文件清理失败");
  }
}

/** 生成连接码并覆盖旧密文文件，密钥只通过返回值交给调用方。 */
export async function createPair(files: PairFiles, payload: PairPayload, now: number): Promise<string> {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt"]);
  const v = 1;
  const expiresAt = now + PAIR_TTL;
  const ciphertext = await crypto.subtle.encrypt(cipherParams(v, id, expiresAt, iv), key, encoder.encode(JSON.stringify(payload)));
  const record: PairRecord = { v, id, iv: toBase64(iv), data: toBase64(new Uint8Array(ciphertext)), expiresAt };
  await files.write(PAIR_PATH, JSON.stringify(record));
  const codeKey = toBase64(secret).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
  return `${CODE_PREFIX}${id}.${codeKey}`;
}

/** 已发的连接码还能用（库里的密文就是它那一份、离过期还有 margin 以上）：再点「复制连接码」时沿用它，不覆盖密文，免得别的设备手里那份失效 */
export async function pairStillValid(files: PairFiles, code: string, now: number, margin = 2 * 60_000): Promise<boolean> {
  const match = matchCode(code);
  if (!match || !(await files.exists(PAIR_PATH))) return false;
  const record = parseRecord(await files.read(PAIR_PATH));
  return !!record && record.id === match[1] && now < record.expiresAt - margin;
}

/** 校验连接码并解密（10 分钟内可以在几台设备上各用一次）。 */
export async function redeemPair(files: PairFiles, code: string, now: number): Promise<PairPayload> {
  const match = matchCode(code);
  if (!match) throw new Error("这不是连接码，请在已连上的设备上复制（开始弹窗「同步日历」那一步、设置 → 日历都有「复制连接码」）");
  if (!(await files.exists(PAIR_PATH))) {
    throw new PairNotReady("连接码还没同步到这台设备");
  }
  const raw = await files.read(PAIR_PATH);
  const record = parseRecord(raw);
  if (!record) throw new Error(WRONG_CODE);
  const [, id, codeKey] = match;
  // 库里是另一个码的密文：多半是刚复制的新码还没同步过来（也可能粘的是旧码），先当没同步等
  if (id !== record.id) throw new PairNotReady("连接码已失效，请用最新的");
  if (now >= record.expiresAt) {
    await removePair(files, raw);
    throw new Error("连接码已过期，请重新复制");
  }

  let payload: unknown;
  try {
    const secret = fromBase64(codeKey.replace(/-/gu, "+").replace(/_/gu, "/") + "=");
    const iv = fromBase64(record.iv);
    if (iv.length !== 12) throw new Error(WRONG_CODE);
    const key = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["decrypt"]);
    const plaintext = await crypto.subtle.decrypt(cipherParams(record.v, id, record.expiresAt, iv), key, fromBase64(record.data));
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  } catch {
    throw new Error(WRONG_CODE);
  }
  if (!isPayload(payload)) throw new Error(WRONG_CODE);
  // 不在兑换后删：10 分钟内手机、iPad 可以用同一个连接码，到期由 cleanupPair 删
  return payload;
}

/** 粘贴后立刻兑换常常比 iCloud 同步快：没同步到就每 PAIR_POLL 再读一次，最多等 PAIR_WAIT；开始等时调一次 onWait */
export async function redeemPairWaiting(
  files: PairFiles,
  code: string,
  clock: { now(): number; sleep(ms: number): Promise<void> },
  onWait?: () => void,
): Promise<PairPayload> {
  const until = clock.now() + PAIR_WAIT;
  let waited = false;
  for (;;) {
    try {
      return await redeemPair(files, code, clock.now());
    } catch (e) {
      if (!(e instanceof PairNotReady)) throw e;
      if (clock.now() >= until) {
        throw new Error(e.message === "连接码已失效，请用最新的" ? e.message : "等了 2 分钟连接码还没同步过来。看看复制连接码的那台设备 Obsidian 开着、iCloud 在同步，再粘贴一次");
      }
      if (!waited) { waited = true; onWait?.(); }
      await clock.sleep(PAIR_POLL);
    }
  }
}

/** 没有文件或未到期时保留现状。 */
export async function cleanupPair(files: PairFiles, now: number): Promise<void> {
  if (!(await files.exists(PAIR_PATH))) return;
  const raw = await files.read(PAIR_PATH);
  const record = parseRecord(raw);
  if (record && now >= record.expiresAt) await removePair(files, raw);
}
