// 凭据存放：App 专用密码放 Obsidian 钥匙串（app.secretStorage），不写进库里的任何文件。
// 钥匙串隔离成 SecretBox 接口，测试里注入假的。

export interface SecretBox {
  get(id: string): string | null;
  set(id: string, value: string): void;
}

export interface CalCreds {
  user: string;
  pass: string;
  /** 服务器地址，平时不填；测试时连本地的假服务器 */
  base?: string;
}

export const CREDS_ID = "lifesystem-caldav";

const isCreds = (v: unknown): v is CalCreds => !!v && typeof (v as CalCreds).user === "string" && typeof (v as CalCreds).pass === "string";

export function readCreds(box: SecretBox): CalCreds | null {
  const raw = box.get(CREDS_ID);
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return isCreds(v) ? v : null;
  } catch {
    return null;
  }
}

/** 存；传 null 就清空（钥匙串没有删除接口，写空串） */
export function writeCreds(box: SecretBox, creds: CalCreds | null) {
  box.set(CREDS_ID, creds ? JSON.stringify(creds) : "");
}

/** 已保存的状态：设置页据此显示「已保存在 Obsidian 钥匙串中」 */
export const hasCreds = (box: SecretBox) => readCreds(box) !== null;

/** Obsidian 的 app.secretStorage 适配成 SecretBox */
export const keychain = (s: { getSecret(id: string): string | null; setSecret(id: string, v: string): void }): SecretBox => ({
  get: (id) => s.getSecret(id),
  set: (id, v) => s.setSecret(id, v),
});

/** 订阅日历的链接（常带访问令牌，按密码对待）：手填的 + iCloud 自动发现的，都存钥匙串 */
export interface SubLinks {
  manual: string[];
  found: { name: string; url: string; color: string }[];
  /** 在设置里关掉、不在主页显示的（链接） */
  off?: string[];
}
const SUBS_ID = "lifesystem-subscriptions";

export function readSubs(box: SecretBox): SubLinks {
  const empty: SubLinks = { manual: [], found: [] };
  const raw = box.get(SUBS_ID);
  if (!raw) return empty;
  try {
    const v = JSON.parse(raw) as Partial<SubLinks>;
    const strs = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []);
    const found = Array.isArray(v.found) ? v.found.filter((f) => f && typeof f.url === "string" && typeof f.name === "string").map((f) => ({ name: f.name, url: f.url, color: typeof f.color === "string" ? f.color : "" })) : [];
    const off = strs(v.off);
    return { manual: strs(v.manual), found, ...(off.length ? { off } : {}) };
  } catch {
    return empty;
  }
}
export const writeSubs = (box: SecretBox, subs: SubLinks) => box.set(SUBS_ID, JSON.stringify(subs));

/** 设置页只显示链接开头一段 */
export const maskLink = (u: string) => (u.length > 22 ? u.slice(0, 22) + "…" : u);
