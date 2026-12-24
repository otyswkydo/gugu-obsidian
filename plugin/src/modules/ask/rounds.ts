// 三种固定首轮共用同一入口：先接回待答，再接回已答，最后才读 .lifesystem/state.json 历史记录或新写固定题。
// 决定 1：不再每次扫 询问/归档/；旧库没有记录时扫一次归档补上。
import type { Store } from "../../store";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { readAskHistory, updateAskHistory, type AskRoundRecord } from "../../vault/askHistory";
import { P } from "../../paths";
import { archiveFile } from "../../vault/archive";
import { conflictBase } from "./askfile";

type Entry = { path: string } | { archived: string } | { next: true };

const roundNumber = (name: string) => Number(/ 第(\d+)轮/.exec(name)?.[1] ?? 1);

function latestFirst(a: string, b: string): number {
  return b.slice(0, 10).localeCompare(a.slice(0, 10))
    || roundNumber(b) - roundNumber(a)
    || b.localeCompare(a, "zh", { numeric: true });
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** 按询问路径和正文算出稳定的历史键（同主题多轮共用一个键） */
function askRoundKey(dir: string, name: string, text?: string | null): string {
  if (dir === `${P.projects}/询问` && (/(?:第一个项目|快速开始)/.test(name) || /^按 start 技能「(?:第一个项目|快速开始)」/.test(parseFrontmatter(text ?? "").fm["原请求"] ?? ""))) {
    return `${dir}::第一个项目`;
  }
  if (dir.startsWith(`${P.projects}/`) && dir.endsWith("/询问") && (/规划(?: 第\d+轮)?(?:-\d+)?\.md$/.test(name) || (parseFrontmatter(text ?? "").fm["原请求"] ?? "").startsWith("按 project 技能「新建项目」第 3 步规划"))) {
    return `${dir}::规划`;
  }
  if (dir === `${P.vision}/询问`) {
    const about = unquote(parseFrontmatter(text ?? "").fm["关于"] ?? "");
    const m = /^\[\[([^\]|#]+)\]\]$/.exec(about);
    const domain = m?.[1].startsWith(`${P.vision}/`) ? m[1].slice(P.vision.length + 1) : null;
    if (domain) return `${dir}::${domain}愿景`;
  }
  const stem = name
    .replace(/^\d{4}-\d{2}-\d{2}\s+/, "")
    .replace(/\s+第\d+轮/, "")
    .replace(/-\d+(?=\.md$)/, "")
    .replace(/\.md$/, "");
  return `${dir}::${stem}`;
}

function pickNewer(prev: AskRoundRecord | undefined, next: AskRoundRecord): AskRoundRecord {
  if (!prev) return next;
  return latestFirst(baseName(next.path), baseName(prev.path)) <= 0 ? next : prev;
}

async function saveRoundRecord(store: Store, key: string, rec?: AskRoundRecord): Promise<void> {
  try {
    await updateAskHistory(store, (h) => {
      const checked = new Set(h.roundsChecked ?? []);
      checked.add(key);
      h.roundsChecked = [...checked].sort();
      if (rec) {
        h.rounds = { ...(h.rounds ?? {}), [key]: pickNewer(h.rounds?.[key], rec) };
      }
    });
  } catch {
    // 只读库或测试最小实现写不进 state.json 时不挡主流程
  }
}

export async function archiveAsk(store: Store, path: string): Promise<string> {
  const dir = path.slice(0, path.lastIndexOf("/"));
  const name = path.slice(dir.length + 1);
  const text = await store.read(path).catch(() => null);
  const key = askRoundKey(dir, name, text);
  const round = roundNumber(name);
  // 插件自己归档：改名事件不重画页面，答题面板的结束页才不会被关掉（关面板时会刷新）
  const dest = await archiveFile(store, path, { quiet: true });
  await saveRoundRecord(store, key, { path: dest, round });
  return dest;
}

async function findArchivedOnce(
  store: Store,
  dir: string,
  matches: (name: string, text: string) => boolean,
): Promise<AskRoundRecord | null> {
  const sub = `${dir}/归档`;
  const names = (await store.list(sub)).filter((n) => n.endsWith(".md")).sort(latestFirst);
  for (const name of names) {
    const path = `${sub}/${name}`;
    const text = await store.read(path);
    if (text === null || !matches(name, text)) continue;
    return { path, round: roundNumber(name) };
  }
  return null;
}

/** 读取某个询问主题已归档的最高轮次记录（读 .lifesystem/state.json；旧库无记录且提供 matches 时扫一次归档补录） */
export async function recordedRound(
  store: Store,
  dir: string,
  historyKey: string,
  matches?: (name: string, text: string) => boolean,
): Promise<AskRoundRecord | null> {
  const h = await readAskHistory(store);
  const existing = h.rounds?.[historyKey];
  if (existing) return existing;
  if (!matches || h.roundsChecked?.includes(historyKey)) return null;
  const found = await findArchivedOnce(store, dir, matches);
  await saveRoundRecord(store, historyKey, found ?? undefined);
  return found;
}

export async function ensureRound(
  store: Store,
  dir: string,
  first: string,
  matches: (name: string, text: string) => boolean,
  write: () => Promise<string> | string,
  hasHistory?: () => Promise<boolean>,
  historyKey?: string,
): Promise<Entry> {
  let answered: string | undefined;
  const names = (await store.list(dir)).filter((n) => n.endsWith(".md")).sort(latestFirst);
  for (const name of names) {
    if (conflictBase(name, names)) continue;
    const path = `${dir}/${name}`;
    const text = await store.read(path);
    if (text === null || !matches(name, text)) continue;
    const status = unquote(parseFrontmatter(text).fm["状态"] ?? "");
    if (status === "待答") return { path };
    if (status === "已答" || status === "已结论") answered ??= path;
  }
  if (answered) return { path: answered };

  const key = historyKey ?? askRoundKey(dir, first);
  const archived = await recordedRound(store, dir, key, matches);
  if (archived) return { archived: archived.path };

  if (await hasHistory?.()) return { next: true };
  const path = `${dir}/${first}`;
  const text = await write();
  await store.update(path, (cur) => cur ?? text);
  return { path };
}
