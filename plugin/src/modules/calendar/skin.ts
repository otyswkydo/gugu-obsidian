// 日历样式（设置 → 日历）：body 上有没有 ls-cal-solid。画法只有一份，铺色全由样式表决定（styles/calendar-solid.css 盖在原来的淡色上）；
// 挂在 body 上，浮层和拖动影子也跟着换。
export const CALENDAR_STYLES = ["色块", "淡色"] as const;
export type CalendarStyle = (typeof CALENDAR_STYLES)[number];

/** 设置里没有、或是不认得的值：用默认的「色块」 */
export const calendarStyle = (saved: unknown): CalendarStyle => (saved === "淡色" ? "淡色" : "色块");

const CLS = "ls-cal-solid";
export const applyCalendarStyle = (doc: Document, saved: unknown) => doc.body.classList.toggle(CLS, calendarStyle(saved) === "色块");
export const clearCalendarStyle = (doc: Document) => doc.body.classList.remove(CLS);
export const isSolid = (doc: Document | null | undefined) => !!doc?.body?.classList.contains(CLS);
