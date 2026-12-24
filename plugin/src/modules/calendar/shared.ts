import { isDate } from "../../day";
import { LS_DIR } from "../../upgrade/version";
import type { CalEvent } from "./caldav";

export const SHARED_CALENDAR_PATH = `${LS_DIR}/calendar.json`;

export type SharedEvent = Pick<CalEvent, "uid" | "title" | "start" | "end" | "allDay" | "calendar" | "color" | "source">;

export interface SharedCalendar {
  version: 1;
  updatedAt: number;
  from: string;
  to: string;
  events: SharedEvent[];
}

const sharedEvent = ({ uid, title, start, end, allDay, calendar, color, source }: SharedEvent): SharedEvent =>
  ({ uid, title, start, end, allDay, calendar, color, source });

export function toShared(events: CalEvent[], from: string, to: string, now: number): SharedCalendar {
  const projected = events.map(sharedEvent).sort((a, b) => a.start.localeCompare(b.start) || JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return { version: 1, updatedAt: now, from, to, events: projected };
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const date = (v: unknown): v is string => typeof v === "string" && isDate(v);
const eventDate = (v: unknown, allDay: boolean): v is string =>
  allDay ? date(v) : typeof v === "string" && date(v.slice(0, 10)) && /^[T ](?:[01]\d|2[0-3]):[0-5]\d$/u.test(v.slice(10));

export function isSharedEvent(v: unknown): v is SharedEvent {
  if (!record(v)) return false;
  const { uid, title, start, end, allDay, calendar, color, source } = v;
  return typeof uid === "string" && typeof title === "string" && typeof calendar === "string" && typeof color === "string"
    && (source === "caldav" || source === "subscription") && typeof allDay === "boolean"
    && eventDate(start, allDay) && eventDate(end, allDay) && start.replace(" ", "T") <= end.replace(" ", "T");
}

export function parseShared(text: string): SharedCalendar | null {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { return null; }
  if (!record(value)) return null;
  const { version, updatedAt, from, to, events } = value;
  if (version !== 1 || typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt) || updatedAt < 0
    || updatedAt > 8.64e15 || !date(from) || !date(to) || from > to
    || !Array.isArray(events) || !events.every(isSharedEvent)) return null;
  return { version, updatedAt, from, to, events: events.map(sharedEvent) };
}
