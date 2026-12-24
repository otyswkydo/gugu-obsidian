import { addDays } from "../../day";
import type { CalEvent } from "./caldav";

type EventTime = Pick<CalEvent, "start" | "end" | "allDay">;

/** 事件占的第一天和最后一天（含）。全天的 end 已含最后一天；定时事件在午夜结束不占次日。 */
export function eventDays(e: EventTime): { first: string; last: string } {
  const first = e.start.slice(0, 10);
  const endDay = e.end.slice(0, 10);
  const last = !e.allDay && endDay > first && e.end.slice(11) === "00:00" ? addDays(endDay, -1) : endDay;
  return { first, last };
}

export function coversDay(e: EventTime, day: string): boolean {
  const { first, last } = eventDays(e);
  return first <= day && day <= last;
}

export function isMultiDay(e: EventTime): boolean {
  const { first, last } = eventDays(e);
  return first < last;
}

export interface Bar<T> { item: T; startCol: number; endCol: number; lane: number; continuesBefore: boolean; continuesAfter: boolean }

/** 把事件截到一行连续日期内；列和层从 0 开始，末列含当天。放不下的事件按天计数。 */
export function layoutBars<T>(items: T[], days: string[], range: (t: T) => { first: string; last: string }, maxLanes: number): { bars: Bar<T>[]; hidden: Record<string, number> } {
  const bars: Bar<T>[] = [];
  const hidden: Record<string, number> = {};
  if (!days.length) return { bars, hidden };
  const from = days[0], to = days[days.length - 1];
  const entries = items.map((item) => ({ item, ...range(item) }))
    .filter(({ first, last }) => first <= to && last >= from && first <= last)
    .sort((a, b) => a.first.localeCompare(b.first) || b.last.localeCompare(a.last));
  const laneEnds: number[] = [];
  for (const { item, first, last } of entries) {
    const continuesBefore = first < from, continuesAfter = last > to;
    const startCol = continuesBefore ? 0 : days.indexOf(first);
    const endCol = continuesAfter ? days.length - 1 : days.indexOf(last);
    const free = laneEnds.findIndex((end) => end < startCol);
    const lane = free < 0 ? laneEnds.length : free;
    if (lane >= maxLanes) {
      for (let col = startCol; col <= endCol; col++) hidden[days[col]] = (hidden[days[col]] ?? 0) + 1;
      continue;
    }
    laneEnds[lane] = endCol;
    bars.push({ item, startCol, endCol, lane, continuesBefore, continuesAfter });
  }
  return { bars, hidden };
}
