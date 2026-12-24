// 贴进来的短信 → 日历事件。本地解析，不用 AI。纯函数。
import { addDays, dateOfWeekday, isDate, p2 } from "../../day";
import { dayRule } from "./evedit";
//   认得具体日期、相对日期、周几和日期区间；没有钟点就按全天记。
//   只有开始时间时默认 1 小时。标题取最具体的那个说法（科目三考试），整条短信放进事件备注。

export interface Pasted {
  date: string;
  endDate: string;
  allDay: boolean;
  start: string;
  end: string;
  title: string;
}

const CN: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const num = (s: string) => (/^\d+$/.test(s) ? +s : s.length === 1 ? CN[s] ?? NaN : s[0] === "十" ? 10 + (CN[s[1]] ?? 0) : (CN[s[0]] ?? 0) * 10 + (CN[s[2]] ?? 0));

const DATE = String.raw`(?:(?<![\d:])(?:(?:(?<year>\d{4})[-/.年](?<fullMonth>\d{1,2})[-/.月]|(?<month>\d{1,2})[月/])(?<day>\d{1,2})[日号]?(?![\d/])|(?<dayOnly>\d{1,2})[日号])|(?<relative>前天|昨天|今天|明天|后天)|(?:(?<week>上|这|下|本)个?)?(?:周|星期)(?<weekday>[一二三四五六日天]))`;
const DATE_AT = new RegExp(DATE, "u");
const DATE_END = new RegExp(String.raw`^\s*(?:-|–|—|~|～|至|到)\s*${DATE}`, "u");
const RELATIVE: Record<string, number> = { 前天: -2, 昨天: -1, 今天: 0, 明天: 1, 后天: 2 };
const WEEK_OFFSET: Record<string, number> = { 上: -1, 这: 0, 本: 0, 下: 1 };

function readDate(match: RegExpExecArray, today: string, from = today): string | null {
  const { year, fullMonth, month, day, dayOnly, relative, week, weekday } = match.groups!;
  if (relative) return addDays(today, RELATIVE[relative]);
  if (weekday) return week ? dateOfWeekday(today, weekday, WEEK_OFFSET[week]) : dateOfWeekday(from, weekday);
  const md = `${p2(+(fullMonth ?? month ?? from.slice(5, 7)))}-${p2(+(day ?? dayOnly))}`;
  // 没写年时取不早于起算日的月日；只写「23号」时沿用起算日的年月。
  const y = year ?? (+from.slice(0, 4) + (month && md < from.slice(5) ? 1 : 0));
  const date = `${y}-${md}`;
  return isDate(date) ? date : null;
}

const TIME = String.raw`(上午|早上|中午|下午|晚上)?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:[:：](\d{2})|点\s*(半|\d{1,2}分?)?)`;
function hm(ampm: string | undefined, h: string, mm: string | undefined, dian: string | undefined): string | null {
  let H = num(h);
  let M = mm ? +mm : dian === "半" ? 30 : dian ? parseInt(dian) : 0;
  if (Number.isNaN(H) || H > 24 || M > 59) return null;
  if ((ampm === "下午" || ampm === "晚上") && H < 12) H += 12;
  if (ampm === "中午" && H < 6) H += 12;
  return `${p2(H)}:${p2(M)}`;
}

function findTime(t: string): { start: string; end: string | null; at: number; len: number } | null {
  const range = new RegExp(`${TIME}\\s*(?:-|–|—|~|～|至|到)\\s*${TIME}`).exec(t);
  if (range) {
    const s = hm(range[1], range[2], range[3], range[4]);
    const e = hm(range[5] ?? (range[1] === "下午" || range[1] === "晚上" ? range[1] : undefined), range[6], range[7], range[8]);
    if (s && e) return { start: s, end: e, at: range.index, len: range[0].length };
  }
  const one = new RegExp(TIME).exec(t);
  if (!one) return null;
  // 「3点」这种没有冒号的，要有上午下午或者「点」，避免把「第3点」当时间：已经要求了 点 或 冒号
  const s = hm(one[1], one[2], one[3], one[4]);
  return s ? { start: s, end: null, at: one.index, len: one[0].length } : null;
}

const SUBJECT = /科目[一二三四1-4](?:考试)?/u;
const KEY = /[\p{Script=Han}A-Za-z0-9]{0,6}?(?:考试|面试|复诊|门诊|体检|会议|讲座|答辩|培训|上课|聚会|面谈|演出|比赛|航班|列车|高铁)/gu;
const NOISE = /^(您已?成功?|您的|您|已成功|成功|提醒您?|温馨提示|请于|请您|将于|参加|预约了?|已预约|定于|于)+/u;

/** 标题：最具体的说法；找不到就用去掉日期时间后的第一句（16 个字以内） */
export function titleOf(text: string): string {
  const clean = text.replace(/【[^】]*】|\[[^\]]*\]/g, " ");
  const sub = SUBJECT.exec(clean)?.[0];
  if (sub) return /考试$/.test(sub) || !/考试/.test(clean) ? sub : sub + "考试";
  for (const k of clean.matchAll(KEY)) {
    const x = k[0].replace(NOISE, "");
    if (x.length >= 2) return x;
  }
  const first = clean
    .split(/[，。,；;！!？?\n]/)
    .map((x) => x.replace(NOISE, "").trim())
    .find((x) => x.length >= 2);
  return (first ?? "日程").slice(0, 16);
}

/** 一段字里有日期就给出一个事件；没有钟点按全天记。 */
export function parsePaste(text: string, today: string): Pasted | null {
  const t = text.replace(/\s+/g, " ");
  const first = DATE_AT.exec(t);
  if (!first) return null;
  const date = readDate(first, today);
  if (!date) return null;
  const tail = t.slice(first.index + first[0].length);
  const last = DATE_END.exec(tail);
  const endDate = last ? readDate(last, today, date) : date;
  if (!endDate || endDate < date) return null;
  const rest = t.slice(0, first.index) + " " + tail.slice(last?.[0].length ?? 0);
  const tm = findTime(rest);
  if (!tm) return { date, endDate, allDay: true, start: "", end: "", title: titleOf(rest) };
  const sm = +tm.start.slice(0, 2) * 60 + +tm.start.slice(3);
  const end = tm.end && (endDate > date || tm.end > tm.start) ? tm.end : `${p2(Math.min(23, Math.floor((sm + 60) / 60)))}:${p2(sm + 60 >= 24 * 60 ? 59 : (sm + 60) % 60)}`;
  const without = rest.slice(0, tm.at) + " " + rest.slice(tm.at + tm.len);
  return dayRule({ date, endDate, allDay: false, start: tm.start, end, title: titleOf(without) }); // 写了几天的固定全天
}

/** 记一笔提示「加到日历」：有钟点，或写了日期区间（周五到周日去成都）；只有一个日期（今天心情不错、明天交报告）不提示，那是日记或待办 */
export function suggestEvent(text: string, today: string): Pasted | null {
  const event = parsePaste(text, today);
  return event && event.date >= today && (!event.allDay || event.endDate > event.date) ? event : null;
}

/** 「记一笔」边打字边提示：只看短文（≤ 60 字、不超过 2 行） */
export function looksLikeEvent(text: string, today: string): Pasted | null {
  if ([...text].length > 60 || text.split(/\r\n?|\n/u).length > 2) return null;
  return suggestEvent(text, today);
}

/** 和哪个在做的项目有关：事件标题（或去掉考试 / 预约这些尾巴）出现在项目名、阶段名、行动里 */
export function matchProject(title: string, projects: { path: string; texts: string[] }[]): string | null {
  const core = title.replace(/(考试|预约|面试|会议|课程?)$/u, "");
  const keys = [title, core].filter((k) => k.length >= 2);
  for (const p of projects) if (p.texts.some((x) => keys.some((k) => x.includes(k)))) return p.path;
  return null;
}
