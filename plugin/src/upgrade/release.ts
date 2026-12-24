// 从公开仓库的 GitHub release 找新版（ADR-0006）。纯函数，不联网；联网在 updater.ts。
import { cmpVersion, sha256Hex } from "./version";

export const RELEASES_URL = "https://api.github.com/repos/otyswkydo/gugu-obsidian/releases?per_page=30";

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

/** GitHub 给的 digest 形如 sha256:<hex>；没有给就只靠包里的版本号校验 */
export async function digestMatches(data: Uint8Array, digest: string | null): Promise<boolean> {
  if (!digest) return true;
  const m = /^sha256:([0-9a-f]{64})$/i.exec(digest);
  if (!m) return false;
  return (await sha256Hex(data)) === m[1].toLowerCase();
}
