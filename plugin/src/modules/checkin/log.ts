// 签到的月文件：整理/22 例行/签到/YYYY-MM.md，每天一行「- 2026-11-14 周六：心情 4」。
// 和例行的按月记录一样：看不懂的行原样保留，不认识的项（旧库的喝水）和旧的 ｜原因： 也保留。
import { P } from "../../paths";
import type { Bad } from "../routines/records";
import { isDate, weekday } from "../../day";

export const CHECKIN_DIR = P.checkin;
export const CHECKIN_HEADER = "---\n类型: 签到\n---\n";
export const checkinPath = (day: string) => `${CHECKIN_DIR}/${day.slice(0, 7)}.md`;
/** 一行里各项的顺序 */
const ORDER = ["心情", "喝水"];
const SEP = "、";

export interface CheckinMonth {
  head: string[];
  days: Map<string, Map<string, number>>;
  /** 签到行末尾的 ｜原因：…（心情的原因，可没有） */
  reasons: Map<string, string>;
  bad: Bad[];
}

const DAY_LINE = /^-\s+(\d{4}-\d{2}-\d{2})(?:\s*周[一二三四五六日天])?\s*[：:]\s*(.*?)\s*$/;
const REASON = /\s*[｜|]\s*原因\s*[：:]\s*(.*)$/;
const ITEM = /^(\S+?)\s*(\d+)$/;

export function parseCheckin(text: string): CheckinMonth {
  const m: CheckinMonth = { head: [], days: new Map(), reasons: new Map(), bad: [] };
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line && !m.days.size && !m.bad.length) {
      if (m.head.length) m.head.push(raw);
      return;
    }
    if (!line) return;
    const d = DAY_LINE.exec(line);
    if (d && isDate(d[1])) {
      const rm = REASON.exec(d[2]);
      const body = rm ? d[2].slice(0, rm.index) : d[2];
      const items = body.split(SEP).map((s) => s.trim()).filter(Boolean).map((s) => ITEM.exec(s));
      if ((items.length && items.every(Boolean)) || (!items.length && rm?.[1].trim())) {
        const vals = m.days.get(d[1]) ?? new Map<string, number>();
        for (const it of items) vals.set(it![1], parseInt(it![2], 10));
        if (rm?.[1].trim()) m.reasons.set(d[1], rm[1].trim());
        m.days.set(d[1], vals);
        return;
      }
    }
    if (/^[-*]\s/.test(line)) m.bad.push({ n: i + 1, text: raw });
    else m.head.push(raw);
  });
  while (m.head.length && !m.head[m.head.length - 1].trim()) m.head.pop();
  return m;
}

const sortKeys = (keys: string[]) =>
  [...keys].sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));

export function renderCheckin(m: CheckinMonth): string {
  const lines = [...m.head];
  for (const day of [...m.days.keys()].sort()) {
    const vals = m.days.get(day)!;
    const reason = m.reasons.get(day);
    if (!vals.size && !reason) continue;
    const items = sortKeys([...vals.keys()]).map((k) => `${k} ${vals.get(k)}`);
    lines.push(`- ${day} ${weekday(day)}：${items.join(SEP)}${reason ? `｜原因：${reason}` : ""}`);
  }
  for (const b of m.bad) lines.push(b.text);
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** 改某天的一项；value 为 null 或 0 = 清掉这一项（那天什么都没了就没有这一行） */
export function setCheckin(text: string | null, day: string, key: string, value: number | null): string {
  const m = parseCheckin(text ?? CHECKIN_HEADER);
  const vals = m.days.get(day) ?? new Map<string, number>();
  if (value) vals.set(key, value);
  else vals.delete(key);
  m.days.set(day, vals);
  return renderCheckin(m);
}
