// 插件里的一键更新（ADR-0006）：库的读写、每天查一次新版、下载校验、执行升级、重载插件。只在电脑上跑。
import { Platform, requestUrl, type App, type Plugin } from "obsidian";
import { nodeRequire, vaultBase } from "../desktopCommand";
import { logicalToday } from "../day";
import { mustBeLocal, type Store } from "../store";
import { apply, readPackage, scopePaths, undoLast, type Bytes, type UpgradeIO } from "./core";
import { BASELINE_PATH, LS_DIR, VERSION_PATH, type Baseline } from "./version";
import { LATEST_MANIFEST_URL, RELEASES_URL, assetsUrl, digestFromAssets, digestMatches, limitReset, limitText, pickUpdate, updateFromManifest, type Available, type GhRelease } from "./release";

/** 用 Obsidian 的 adapter 读写（.lifesystem、.obsidian 是点目录，vault 接口不收录） */
export class AdapterIO implements UpgradeIO {
  constructor(private app: App) {}
  private get a() {
    return this.app.vault.adapter;
  }
  async read(path: string) {
    return (await this.a.exists(path)) ? new Uint8Array(await this.a.readBinary(path)) : null;
  }
  async write(path: string, data: Bytes) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (!(await this.a.exists(dir))) await this.a.mkdir(dir);
    }
    await this.a.writeBinary(path, data.slice().buffer);
  }
  async remove(path: string) {
    if (await this.a.exists(path)) await this.a.remove(path);
    for (let dir = path.slice(0, path.lastIndexOf("/")); dir && dir !== LS_DIR; dir = dir.slice(0, Math.max(0, dir.lastIndexOf("/")))) {
      const r = await this.a.list(dir).catch(() => null);
      if (!r || r.files.length || r.folders.length) break;
      // 上面已确认是空的；Obsidian 1.15 的 rmdir(dir, false) 会报 EISDIR。收空文件夹失败不能让更新、回退整个中断
      if (!(await this.a.rmdir(dir, true).then(() => true, () => false))) break;
    }
  }
  async list(dir: string) {
    try {
      return (await this.a.list(dir)).files.map((p) => p.slice(p.lastIndexOf("/") + 1));
    } catch {
      return [];
    }
  }
  async chmodExec(path: string) {
    const base = vaultBase(this.app);
    if (!base) return;
    const fs = nodeRequire<typeof import("fs")>("fs");
    await fs.promises.chmod(`${base}/${path}`, 0o755);
  }
}

export interface UpdateState {
  /** 上次查成新版的日子（YYYY-MM-DD）；没查成不改 */
  checked: string;
  available: Available | null;
  /** 刚更新完、重载前记下的新版本号：重载后弹结果框，然后清掉 */
  justUpdated: string | null;
}
export const UPDATE_DEFAULTS: UpdateState = { checked: "", available: null, justUpdated: null };

/** 没查成的原因。text 每次显示时现算：限流的写还剩几分钟 */
export class CheckError extends Error {
  constructor(private why: string | { reset: number | null }) {
    super(typeof why === "string" ? why : limitText(why.reset, Date.now()));
  }
  text(now: number): string {
    return typeof this.why === "string" ? this.why : limitText(this.why.reset, now);
  }
}

/** 请求没发出去或没有回应：Chromium 的 net::ERR_…（证书问题不算断网） */
const offline = (e: unknown) => /net::ERR_(?!CERT|SSL)/.test(String((e as Error)?.message));

async function get(url: string, headers?: Record<string, string>) {
  try {
    return await requestUrl({ url, headers, throw: false });
  } catch (e) {
    console.error("[咕咕] 检查更新", e);
    throw new CheckError(offline(e) ? "连不上 GitHub。看看网络，或者用下面的「从本地包更新…」。" : `没查成：${(e as Error).message}`);
  }
}

function parse<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    console.error("[咕咕] 检查更新", e);
    throw new CheckError("没查成：GitHub 返回的内容看不懂。");
  }
}

async function findUpdate(current: string, lang: string): Promise<Available | null> {
  const res = await get(RELEASES_URL, { Accept: "application/vnd.github+json" });
  if (res.status === 200) return parse(() => pickUpdate(res.json as GhRelease[], current, lang));
  if (res.status !== 403 && res.status !== 429) throw new CheckError(`没查成：GitHub 出错了（${res.status}）。`);
  // 匿名查询次数用完：换不占次数的地址再查；那边也不行，说的还是限流（多久后能再试）
  const limited = new CheckError({ reset: limitReset(res.headers, Date.now()) });
  const web = await get(LATEST_MANIFEST_URL).catch(() => null);
  if (web?.status !== 200) throw limited;
  try {
    return updateFromManifest(web.json, current, lang);
  } catch {
    throw limited;
  }
}

/** 查新版。daily：一天只查一次、没查成不提示；手动检查时没查成抛 CheckError。没查成不动「上次检查」和查到的新版 */
export async function checkForUpdate(st: UpdateState, current: string, lang: string, daily: boolean): Promise<boolean> {
  if (!Platform.isDesktopApp || (daily && st.checked === logicalToday())) return false;
  try {
    st.available = await findUpdate(current, lang);
    st.checked = logicalToday();
    return true;
  } catch (e) {
    if (daily) return false;
    throw e;
  }
}

async function fetchOk(url: string) {
  const res = await requestUrl({ url, throw: false }).catch((e) => { throw new Error(offline(e) ? "连不上 GitHub" : (e as Error).message); });
  if (res.status !== 200) throw new Error(`GitHub 出错了（${res.status}）`);
  return res;
}

/** 下载更新包并核对 sha256；查新版时没拿到校验值的（限流时走的另一条路）先从发布页拿，拿不到就不下载 */
export async function download(a: Available): Promise<Bytes> {
  const digest = a.digest ?? digestFromAssets((await fetchOk(assetsUrl(a.version))).text, a.zipUrl);
  if (!digest) throw new Error("拿不到这一版的校验值，过一会儿再试");
  const res = await fetchOk(a.zipUrl);
  const zip = new Uint8Array(res.arrayBuffer);
  if (!(await digestMatches(zip, digest))) throw new Error("下载的更新包校验不对，可能没下完，请重试");
  return zip;
}

export interface Host {
  app: App;
  store: Store;
  plugin: Plugin;
  aiBusy: () => boolean;
}

/** 执行升级：AI 在运行时不开始 → 升级范围内文件先确认已下载（超时中止，不改文件）→ 备份、三方比对写入、替换插件、写快照和版本（core.apply，出错自动撤销）。返回保留了你的版本的文件 */
export async function runUpdate(h: Host, zip: Bytes, expect: string | null, step: (s: string) => void): Promise<{ version: string; kept: string[] }> {
  if (h.aiBusy()) throw new Error("AI 正在做事，等它做完再更新");
  step("读取更新包…");
  const pkg = readPackage(zip);
  if (expect && pkg.info.version !== expect) throw new Error(`更新包是 ${pkg.info.version}，不是 ${expect}`);
  step("确认文件都已从 iCloud 下载…");
  for (const p of [VERSION_PATH, BASELINE_PATH]) await mustDownloadForUpgrade(h.store, p);
  const io = new AdapterIO(h.app);
  const raw = await io.read(BASELINE_PATH);
  let old: Baseline | null = null;
  try {
    old = raw ? (JSON.parse(new TextDecoder().decode(raw)) as Baseline) : null;
  } catch {
    old = null;
  }
  const hasVersion = !!(await io.read(VERSION_PATH));
  const pluginDir = h.plugin.manifest.dir ?? `${h.app.vault.configDir}/plugins/${h.plugin.manifest.id}`;
  for (const p of [...scopePaths(pkg, old, !hasVersion), ...["main.js", "manifest.json", "styles.css"].map((f) => `${pluginDir}/${f}`)]) await mustDownloadForUpgrade(h.store, p);
  if (h.aiBusy()) throw new Error("AI 正在做事，等它做完再更新");
  step("备份并更新…");
  const res = await apply(io, pkg, { pluginDir });
  return { version: pkg.info.version, kept: res.kept };
}

function mustDownloadForUpgrade(store: Store, path: string) {
  return mustBeLocal(store, path, `「${path}」还没从 iCloud 下载下来，等同步完再试`, 30_000);
}

export async function rollBack(h: Host): Promise<{ from: string | null; kept: string[] }> {
  if (h.aiBusy()) throw new Error("AI 正在做事，等它做完再回退");
  const b = await undoLast(new AdapterIO(h.app));
  return { from: b.from, kept: b.kept };
}

/** 插件文件换过了：关掉再打开，加载新的代码。设置正开在咕咕这一页的，换好以后重新打开这一页，不留一片空白 */
export async function reloadPlugin(h: Pick<Host, "app" | "plugin">) {
  const { plugins, setting } = h.app as unknown as {
    plugins: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void>; loadManifests?(): Promise<void> };
    setting?: { activeTab?: { id: string } | null; openTabById(id: string): unknown };
  };
  const id = h.plugin.manifest.id;
  const showing = setting?.activeTab?.id === id;
  await plugins.disablePlugin(id);
  // Obsidian 记着旧的 manifest：不重读的话，更新完还自称旧版，一直提示重开
  await plugins.loadManifests?.();
  await plugins.enablePlugin(id);
  if (showing) setting?.openTabById(id);
}
