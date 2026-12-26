// 从公开仓库的 GitHub release 找新版（ADR-0006）。纯函数，不联网；联网在 updater.ts。
import { cmpVersion, sha256Hex } from "./version";

export const RELEASES_URL = "https://api.github.com/repos/otyswkydo/gugu-obsidian/releases?per_page=30";
/** 下面三个是网页地址，不占匿名接口每小时 60 次的额度：查询被限流时用 */
const WEB = "https://github.com/otyswkydo/gugu-obsidian/releases";
export const LATEST_MANIFEST_URL = `${WEB}/latest/download/manifest.json`;
const zipUrlOf = (version: string, lang: string) => `${WEB}/download/v${version}/${zipName(version, lang)}`;
/** 发布页的附件清单，里面有每个附件的 sha256 */
export const assetsUrl = (version: string) => `${WEB}/expanded_assets/v${version}`;

interface GhAsset { name: string; browser_download_url: string; digest?: string | null }
export interface GhRelease { tag_name: string; body?: string | null; draft?: boolean; prerelease?: boolean; assets?: GhAsset[] }

/** 有新版：最新版本、从当前版本到它之间每一版的更新说明（新的在前）、zip 地址和校验值 */
export interface Available { version: string; notes: { version: string; body: string }[]; zipUrl: string; digest: string | null }

const zipName = (version: string, lang: string) => `gugu-v${version}-${lang}.zip`;

/** 从 release 列表里挑比当前新、带本语言 zip 的最新一版；没有返回 null */
export function pickUpdate(list: GhRelease[], current: string, lang: string): Available | null {
  const newer = list
    .filter((r) => !r.draft && !r.prerelease && /^v?\d+\.\d+\.\d+$/.test(r.tag_name) && cmpVersion(r.tag_name, current) > 0)
    .map((r) => ({ r, version: r.tag_name.replace(/^v/, "") }))
    .sort((a, b) => cmpVersion(b.version, a.version));
  const top = newer.find(({ r, version }) => r.assets?.some((a) => a.name === zipName(version, lang)));
  if (!top) return null;
  const asset = top.r.assets!.find((a) => a.name === zipName(top.version, lang))!;
  return {
    version: top.version,
    notes: newer.filter(({ version }) => cmpVersion(version, top.version) <= 0).map(({ r, version }) => ({ version, body: (r.body ?? "").trim() })),
    zipUrl: asset.browser_download_url,
    digest: asset.digest ?? null,
  };
}

/** 限流时的另一条路：最新一版的 manifest.json → 新版。没有更新说明；校验值下载时再从发布页拿 */
export function updateFromManifest(manifest: unknown, current: string, lang: string): Available | null {
  const m = manifest as { id?: unknown; version?: unknown } | null;
  if (m?.id !== "gugu" || typeof m.version !== "string" || !/^\d+\.\d+\.\d+$/.test(m.version)) throw new Error("GitHub 返回的内容看不懂");
  return cmpVersion(m.version, current) > 0 ? { version: m.version, notes: [], zipUrl: zipUrlOf(m.version, lang), digest: null } : null;
}

/** 从发布页的附件清单里找这个 zip 的校验值；没有这个文件、页面改版认不出都返回 null */
export function digestFromAssets(html: string, zipUrl: string): string | null {
  const name = zipUrl.slice(zipUrl.lastIndexOf("/") + 1);
  // 一个附件一个 <li>：只在写着这个下载地址的那一段里找，不会拿到隔壁附件的
  const own = html.split(/<li\b/).filter((x) => x.includes(`/${name}"`));
  return own.length === 1 ? /sha256:[0-9a-f]{64}/i.exec(own[0])?.[0] ?? null : null;
}

/** 被限流时什么时候能再查（毫秒时间戳）；GitHub 没给就返回 null */
export function limitReset(headers: Record<string, string>, now: number): number | null {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const after = Number(h["retry-after"]);
  if (after > 0) return now + after * 1000;
  const reset = Number(h["x-ratelimit-reset"]);
  return h["x-ratelimit-remaining"] === "0" && reset * 1000 > now ? reset * 1000 : null;
}

/** GitHub 查询次数用完：写清多久后能再试 */
export function limitText(reset: number | null, now: number): string {
  if (reset !== null && reset <= now) return "GitHub 的查询次数恢复了，再点一次「检查更新」。";
  const min = reset === null ? 60 : Math.ceil((reset - now) / 60_000);
  const wait = reset === null ? "最多等 1 小时" : min >= 60 ? "大概 1 小时后" : `大概 ${min} 分钟后`;
  return `GitHub 的查询次数用完了，${wait}能再试。急的话用下面的「从本地包更新…」。`;
}

/** GitHub 给的 digest 形如 sha256:<hex>；没有给就只靠包里的版本号校验 */
export async function digestMatches(data: Uint8Array, digest: string | null): Promise<boolean> {
  if (!digest) return true;
  const m = /^sha256:([0-9a-f]{64})$/i.exec(digest);
  if (!m) return false;
  return (await sha256Hex(data)) === m[1].toLowerCase();
}
