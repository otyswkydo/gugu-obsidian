import type { App } from "obsidian";
import { vaultBase } from "../../desktopCommand";
import { makeScale, scoreScale } from "../../scales";
import { unmaskIcloud, mustBeLocal, perStore, type Store } from "../../store";
import { archiveFile } from "../../vault/archive";
import { parseAsk, plan } from "../ask/askfile";
import { REVIEW_ASK_DIR } from "./cycle";
import { quarterHasScale, quarterOf, quarterRange, quarterReportPath, quarterScaleHistory, recordQuarterScale } from "./quarter";
import { addDays, isDate } from "../../day";

export const SURVEY = "季度量表";
const SURVEY_FILE = /^(\d{4}-\d{2}-\d{2}) 问卷 季度量表(?: \d+)?\.md$/;
const pending = perStore(() => new Map<string, Promise<unknown>>());
const scoreHooks = new WeakMap<Store, (quarter: string) => Promise<unknown> | unknown>();

/** 注册季度量表计分成功后的回调（插件加载时挂上，用于自动排 AI「季度回顾」第 1 轮） */
export function setQuarterScoreHook(store: Store, fn: (quarter: string) => Promise<unknown> | unknown) {
  scoreHooks.set(store, fn);
}

function runOnce<T>(store: Store, key: string, work: () => Promise<T>): Promise<T> {
  const running = pending(store);
  const active = running.get(key) as Promise<T> | undefined;
  if (active) return active;
  const job = work().finally(() => running.delete(key));
  running.set(key, job);
  return job;
}

/** 按日期命名，按季度检查待答与归档，跨年季末仍归到正在回顾的季度。返回新建或已存在的待答量表路径；跳过返回 null。 */
export async function makeQuarterScales(
  app: App,
  store: Store,
  quarter: string,
  today: string,
  opts: { force?: boolean } = {},
): Promise<string | null> {
  try {
    if (!vaultBase(app)) return null;
    return await runOnce(store, `make:${quarter}`, async () => {
      const findIn = async (folder: string) => {
        for (const file of await store.list(folder)) {
          const name = unmaskIcloud(file);
          const date = SURVEY_FILE.exec(name)?.[1];
          if (date && isDate(date) && quarterOf(date) === quarter) return `${folder}/${name}`;
        }
        return null;
      };
      const inPending = await findIn(REVIEW_ASK_DIR);
      if (inPending) return inPending;
      if (quarterHasScale(await store.read(quarterReportPath(quarter)))) return null;
      if (!opts.force) {
        if (await quarterScaleHistory(store, quarter)) return null;
      }
      const { start, end } = quarterRange(quarter);
      const date = today < start ? start : today > end ? end : today;
      const survey = makeScale(date, "季度");
      await store.update(survey.file, (cur) => (cur === null ? survey.text : null));
      return survey.file;
    });
  } catch (e) {
    console.error("[咕咕] 生成季度量表", e);
    return null;
  }
}

const TITLE = "## 状态量表";

function sectionBounds(lines: string[]): [number, number] | null {
  const start = lines.findIndex((line) => line.trimEnd() === TITLE);
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^#{1,2}[ \t]/.test(lines[end])) end++;
  return [start, end];
}

function sectionLines(text: string | null): string[] {
  const lines = (text ?? "").split(/\r?\n/);
  const bounds = sectionBounds(lines);
  return bounds ? lines.slice(bounds[0] + 1, bounds[1]) : [];
}

function total(lines: string[], name: string, code: string) {
  const pattern = new RegExp(`^[-*]\\s+${name}(?:[（(]${code}[）)])?[：:]\\s*(\\d+)\\s*/\\s*(\\d+)`);
  for (const line of lines) {
    const match = pattern.exec(line);
    if (match) return { score: Number(match[1]), max: Number(match[2]) };
  }
  return null;
}

function writeSection(text: string | null, quarter: string, scores: string[]): string {
  const original = text ?? `---\n类型: 季报\n季度: ${quarter}\n状态: 草稿\n---\n# ${quarter} 季报\n`;
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const lines = original.split(/\r?\n/);
  const bounds = sectionBounds(lines);
  const section = [TITLE, ...scores, ""];
  if (!bounds) return original.trimEnd() + eol + eol + section.join(eol);
  lines.splice(bounds[0], bounds[1] - bounds[0], ...section);
  return lines.join(eol);
}

/** 心理繁荣 8 题里最低的两题（4 分及以下，即「既不同意也不反对」或更低），季度回顾据此指到具体领域；都高于 4 分返回 null */
function lowFlourishing(items: NonNullable<ReturnType<typeof scoreScale>["flourishing"]>["items"]): string | null {
  const low = items
    .flatMap(({ text, score, max }) => score !== null && score <= 4 ? [{ text, score, max }] : [])
    .sort((a, b) => a.score - b.score).slice(0, 2);
  return low.length ? `- 偏低的题：${low.map((i) => `「${i.text}」${i.score} / ${i.max}`).join("、")}` : null;
}

/** 答完或重试时调用；只有季报写成功才归档，计分失败保留原询问。计分成功后调回调（自动排 AI「季度回顾」第 1 轮）。 */
export async function scoreQuarterScales(
  app: App,
  store: Store,
  file: string,
  opts?: { onScored?: (quarter: string) => Promise<unknown> | unknown },
): Promise<string | null> {
  if (!vaultBase(app) || !file.startsWith(`${REVIEW_ASK_DIR}/`)) return null;
  const name = file.slice(REVIEW_ASK_DIR.length + 1);
  const date = SURVEY_FILE.exec(name)?.[1];
  if (!date || !isDate(date)) return null;
  const quarter = quarterOf(date);
  return runOnce(store, `score:${file}`, async () => {
    await mustBeLocal(store, file, "季度量表询问还没下载");
    const text = await store.read(file);
    if (text === null) return null;
    const doc = parseAsk(text);
    if (doc.survey !== SURVEY || doc.status !== "已答" || plan(doc).next) return null;
    const { flourishing } = scoreScale(text);
    if (!flourishing?.total) throw new Error("季度量表缺少「心理繁荣量表」的总分");
    const previous = quarterReportPath(quarterOf(addDays(quarterRange(quarter).start, -1)));
    await mustBeLocal(store, previous, "上一季季报还没下载");
    const current = flourishing.total;
    const prior = total(sectionLines(await store.read(previous)), "心理繁荣量表", "FS");
    let line = current.line;
    if (prior?.max === current.max) {
      const change = current.score - prior.score;
      line += `｜较上季 ${change > 0 ? "+" : ""}${change} 分`;
    }
    const scores = [line];
    const low = lowFlourishing(flourishing.items);
    if (low) scores.push(low);
    const report = quarterReportPath(quarter);
    await mustBeLocal(store, report, "当季季报还没下载");
    if (await store.read(file) !== text) throw new Error("季度量表询问在计分时已变动，请重新计分");
    await store.update(report, (cur) => writeSection(cur, quarter, scores));
    await archiveFile(store, file);
    await recordQuarterScale(store, quarter, "scored");
    const hook = opts?.onScored ?? scoreHooks.get(store);
    if (hook) {
      try {
        await hook(quarter);
      } catch (e) {
        console.error("[咕咕] 季度量表计分后触发回顾", e);
      }
    }
    return quarter;
  });
}
