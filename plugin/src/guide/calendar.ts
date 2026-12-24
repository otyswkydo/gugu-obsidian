// 指南的 CalDAV 传输。合集和事件版本只存在于当前示例会话的内存中。
import type { Http } from "../modules/calendar/caldav";
import { OWN_CALENDAR } from "../modules/calendar/caldav";
import { newEventIcs } from "../modules/calendar/evedit";
import { addDays } from "../day";
import type { CalCreds, SubLinks } from "../credentials";
import { DEMO_TODAY } from "./vault";

const origin = "https://guide.example";
const principal = "/principal/";
const home = "/calendars/";
const subscriptionPath = "/team.ics";
const creds: CalCreds = { base: origin, user: "demo@guide.example", pass: "demo" };
export const demoEditableCalendars = ["个人", "学校", "行动"];

const collections = [
  { path: `${home}personal/`, name: "个人", color: "#FF2968" },
  { path: `${home}school/`, name: "学校", color: "#1BADF8" },
  { path: `${home}action/`, name: "行动", color: "#F2994A" },
  { path: `${home}lifesystem/`, name: OWN_CALENDAR, color: "#30B55D" },
];

function davAgenda() {
  return [
    { calendar: "学校", uid: "course", title: "课程 C 实地调研", allDay: true,
      properties: ["ORGANIZER:mailto:classmate@guide.example", `ATTENDEE:mailto:${creds.user}`] },
    { calendar: "个人", uid: "english", title: "英语角", start: "08:00", end: "09:00", properties: ["RRULE:FREQ=WEEKLY"] },
    { calendar: "个人", uid: "dentist", title: "牙医预约", start: "14:00", end: "15:00" },
    { calendar: "学校", uid: "library", title: "图书馆小组讨论", start: "19:00", end: "20:00", date: addDays(DEMO_TODAY, 1) },
    { calendar: "个人", uid: "class-notes", title: "和朋友语音对行程", start: "23:00", end: "23:30" },
    { calendar: "个人", uid: "late-diary", title: "抢音乐节门票", start: "00:30", end: "00:45" },
  ];
}

function eventIcs(event: Omit<Parameters<typeof newEventIcs>[0], "date"> & { date?: string }, properties: string[] = []) {
  return newEventIcs({ ...event, date: event.date ?? DEMO_TODAY }, new Date(`${DEMO_TODAY}T00:00:00Z`))
    .replace("END:VEVENT", [...properties, "END:VEVENT"].join("\r\n"));
}

export function demoIcs(): string {
  return eventIcs({ uid: "team", title: "团队例会", start: "09:00", end: "10:00", allDay: false })
    .replace("BEGIN:VEVENT", "X-WR-CALNAME:团队\r\nBEGIN:VEVENT");
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const response = (path: string, props: string) =>
  `<d:response><d:href>${xml(path)}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
const multistatus = (responses: string) => ({
  status: 207,
  text: `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/" xmlns:cs="http://calendarserver.org/ns/">${responses}</d:multistatus>`,
});
const empty = (status: number) => ({ status, text: "" });

export function demoCalendar(): { http: Http; creds: CalCreds | null; subs: SubLinks } {
  const resources = new Map<string, { ics: string; etag: string }>();
  let revision = 0;
  const write = (path: string, ics: string) => {
    const etag = `"demo-${++revision}"`;
    resources.set(path, { ics, etag });
    return etag;
  };
  for (const { calendar, uid, title, start, end, allDay, properties, date } of davAgenda()) {
    const collection = collections.find(c => c.name === calendar)!;
    write(`${collection.path}${uid}.ics`, eventIcs({ uid, title, start, end, date, allDay: allDay ?? false }, properties));
  }
  const feed = demoIcs();
  const colCtag = (colPath: string) =>
    `"demo-ctag-${[...resources].filter(([h]) => h.startsWith(colPath)).sort(([a], [b]) => a.localeCompare(b)).map(([h, v]) => `${h}=${v.etag}`).join("|")}"`;
  const http: Http = async ({ url, method, headers, body }) => {
    const { origin: requestedOrigin, pathname: path } = new URL(url);
    if (requestedOrigin !== origin) return empty(403);
    if (method === "GET" && path === subscriptionPath) return { status: 200, text: feed };
    if (method === "PROPFIND") {
      if (path === "/") return multistatus(response(path, `<d:current-user-principal><d:href>${principal}</d:href></d:current-user-principal>`));
      if (path === principal) return multistatus(response(path, `<c:calendar-home-set><d:href>${home}</d:href></c:calendar-home-set>`));
      if (path === home) return multistatus(collections.map(c => response(c.path,
        `<d:displayname>${xml(c.name)}</d:displayname><a:calendar-color>${c.color}</a:calendar-color><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><cs:getctag>${xml(colCtag(c.path))}</cs:getctag>`,
      )).join(""));
      if (collections.some(c => c.path === path)) return multistatus(response(path, `<cs:getctag>${xml(colCtag(path))}</cs:getctag>`));
    }
    if (method === "REPORT" && collections.some(c => c.path === path)) {
      return multistatus([...resources].filter(([href]) => href.startsWith(path)).map(([href, { etag, ics }]) =>
        response(href, `<d:getetag>${etag}</d:getetag><c:calendar-data>${xml(ics)}</c:calendar-data>`),
      ).join(""));
    }
    if (!collections.some(c => path.startsWith(c.path) && /^[^/]+\.ics$/.test(path.slice(c.path.length)))) return empty(404);
    const current = resources.get(path);
    if (method === "GET") {
      if (!current) return empty(404);
      return { status: 200, text: current.ics, headers: { ETag: current.etag } };
    }
    if (method === "PUT" && body !== undefined) {
      const create = headers["If-None-Match"] === "*";
      if (create ? current : !current || headers["If-Match"] !== current.etag) return empty(412);
      return { ...empty(create ? 201 : 204), headers: { ETag: write(path, body) } };
    }
    if (method === "DELETE") {
      if (!current || headers["If-Match"] !== current.etag) return empty(412);
      resources.delete(path);
      return empty(204);
    }
    return empty(405);
  };
  return { http, creds, subs: { manual: [origin + subscriptionPath], found: [] } };
}
