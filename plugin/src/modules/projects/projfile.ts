// 项目（#153）：整理/23 项目/<名字>/项目.md。学习、复习、备考也是项目，没有单独的科目。
//   属性：类型（项目）、状态（想做 / 排队 / 在做 / 暂停 / 完成 / 放弃）、领域、开始、截止、投入、颜色、摘要
//   ## 阶段 下面每个阶段：### n · 名字（YYYY-MM-DD ～ YYYY-MM-DD），做完的标题后加 ✓；只有当前阶段写行动 - [ ]
//   行动的日期用 Obsidian Tasks 的写法：📅 截止、⏳ 计划做、✅ 完成那天；放下的行动写 - [-] … ❌ 日期
import { unquote } from "../../frontmatter";
import { diffDays, normDue, slashDate } from "../../day";
import { isIndex } from "../../files";
import { plainText } from "../../today";
import { P, re } from "../../paths";
import { PALETTE } from "../../domains";
import { blockOf, crOf, findCheckLine, stripBlock, type BlockInfo } from "../../blocks";
import { readFrontmatter } from "../../frontmatter";

export interface Action {
  /** 复选框后面的原文，不含 ✅ 日期（写回时用来找这一行） */
  raw: string;
  text: string;
  done: boolean;
  due: string | null;
  scheduled: string | null;
  doneOn: string | null;
  /** 时间块：大小、🕐、↻ */
  block: BlockInfo;
}
interface Stage {
  n: number;
  name: string;
  from: string;
  to: string;
  done: boolean;
  actions: Action[];
  /** 路线说明（`- 为什么排这里：…` 这类不带勾的行，见 project 技能 references/规划.md「查资料、排路线」）；没写的键不在里面 */
  route: Partial<Record<RouteField, string>>;
}
/** 每个阶段写的路线说明；前两项必填（validate 查），弯路和出处查不到可以不写 */
const ROUTE_FIELDS = ["为什么排这里", "做到什么算过", "常见弯路", "出处"] as const;
type RouteField = (typeof ROUTE_FIELDS)[number];
const ROUTE = new RegExp(`^\\s*[-*]\\s+(${ROUTE_FIELDS.join("|")})[：:]\\s*(.+?)\\s*$`);
export interface Project {
  kind: string | null;
  status: string | null;
  title: string;
  domains: string[];
  start: string | null;
  due: string | null;
  budget: string | null;
  color: string | null;
  /** 没写 颜色 时插件配的颜色（assignColors），各页一样 */
  autoColor?: string;
  summary: string | null;
  /** 做这个项目时 AI 加载的技能（技能: <名>，写法同流程台，#153） */
  skill: string | null;
  why: string;
  /** 「做完的样子」下的每一条（完成标准），去掉行首的 - 和复选框 */
  criteria: string[];
  stages: Stage[];
  /** 格式不对的阶段标题（比如日期只写到月），给卡片提示用；它下面的行动不算任何阶段 */
  badStages: string[];
}

const LATER = /^###\s*(?:\d+\s*[·・.]\s*)?以后再说\s*$/;
const STAGE = /^###\s*(\d+)\s*[·・.]\s*(.+?)\s*[（(]\s*(\d{4}-\d{2}-\d{2})\s*[～~–-]\s*(\d{4}-\d{2}-\d{2})\s*[）)]\s*(✓)?\s*$/;
const CHECK = /^\s*-\s+\[([ xX])\]\s+(.*?)\s*$/;
/** 放下的行动（Obsidian Tasks 的已取消）：`- [-] … ❌ 日期`。不算行动、不算进度，也不报格式错 */
const CANCELLED = /^\s*-\s+\[-\]\s+\S/;
const DONE_MARK = /\s*✅\s*\d{4}-\d{2}-\d{2}/;
const date = (s: string, mark: string) => new RegExp(`${mark}\\s*(\\d{4}-\\d{2}-\\d{2})`).exec(s)?.[1] ?? null;

export const isProjectPath = (p: string) => new RegExp(`^${re(P.projects)}/[^/]+/项目\\.md$`).test(p);
/** 已归档的项目文件：整理/23 项目/归档/<名>/项目.md（路线图「全部」只读展示用） */
export const isArchivedProjectFile = (p: string) => new RegExp(`^${re(P.projects)}/归档/[^/]+/项目\\.md$`).test(p);
/** 项目随手记去向使用文件夹全名，不使用卡片短名。 */
export const captureProjectName = (path: string) => {
  const parts = path.split("/");
  return parts[parts.length - 2] ?? "";
};
/** 项目的 AI 动作（写下一步、规划、重排逾期）传的参数：项目路径，写了 技能: 的末尾加「按 <名> 技能做。」 */
export const projectAiParam = (path: string, p: Pick<Project, "skill">) => (p.skill ? `${path}。按 ${p.skill} 技能做。` : path);
export const isProjectFile = (p: string) => isProjectPath(p) && !isIndex(p) && !/\/归档\//.test(p);


/** 项目截止日：模板写 `截止:`，手写的 `截止日期`、`ddl`、`deadline` 也认 */
const DUE_KEYS = ["截止", "截止日期", "截止日", "ddl", "DDL", "Deadline", "deadline"];

export function parseProject(text: string, actionIssues?: string[]): Project {
  const lines = text.split(/\r?\n/);
  const { fm, body } = readFrontmatter(lines);
  const status = unquote(fm["状态"] ?? "");
  const p: Project = {
    kind: fm["类型"] || null,
    status: status === "规划好" ? "排队" : status || null,
    title: "",
    domains: (fm["领域"] ?? "").replace(/^\[|\]$/g, "").split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    start: fm["开始"] || null,
    due: normDue(fm[DUE_KEYS.find((k) => fm[k]) ?? ""]),
    budget: fm["投入"] || null,
    color: fm["颜色"] || null,
    summary: fm["摘要"] || null,
    skill: unquote(fm["技能"] ?? "") || null,
    why: "",
    criteria: [],
    stages: [],
    badStages: [],
  };
  let section = "";
  const why: string[] = [];
  let cur: Stage | null = null;
  let later = false;
  for (let i = body; i < lines.length; i++) {
    const l = lines[i];
    if (!p.title && /^#\s+/.test(l)) {
      p.title = l.replace(/^#\s+/, "").trim();
      continue;
    }
    if (/^##\s+/.test(l)) {
      section = l.replace(/^##\s+/, "").trim();
      later = false;
      cur = null;
      continue;
    }
    if (section === "为什么") why.push(l);
    if (section === "做完的样子") {
      const c = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/.exec(l);
      if (c) p.criteria.push(c[1]);
    }
    if (section !== "阶段") continue;
    const s = STAGE.exec(l.trim());
    if (s) {
      later = false;
      p.stages.push({ n: +s[1], name: s[2].trim(), from: s[3], to: s[4], done: !!s[5], actions: [], route: {} });
      cur = p.stages[p.stages.length - 1];
      continue;
    }
    // 「以后再说」是砍掉的范围，不写日期：不算阶段，不进路线图和进度，也不提示日期格式
    if (LATER.test(l.trim())) {
      later = true;
      cur = null;
      continue;
    }
    // 别的 ### 标题也结束上一阶段；写不对的记下来，不让它下面的行动并进上一阶段
    if (/^###\s/.test(l.trim())) {
      later = false;
      cur = null;
      p.badStages.push(`阶段 ${/^###\s*(\d+)/.exec(l)?.[1] ?? p.stages.length + p.badStages.length + 1} 的日期要写到日`);
      continue;
    }
    const c = CHECK.exec(l);
    const st = cur;
    const r = st && ROUTE.exec(l);
    if (st && r) st.route[r[1] as RouteField] = r[2];
    if (actionIssues && !later && !CANCELLED.test(l) && /^\s*(?:[-*+]|\d+[.)])\s*\[[ xX✓✔×*?-]{0,3}\]/u.test(l)) {
      if (!st) actionIssues.push(`第 ${i + 1} 行的行动需要放在可识别的阶段标题下`);
      else if (!c?.[2].trim()) actionIssues.push(`第 ${i + 1} 行的行动请写成「- [ ] 行动」`);
    }
    if (c && st) {
      const raw = c[2].replace(DONE_MARK, "").trim();
      const text = stripBlock(raw.replace(/\s*[📅⏳🛫➕]\s*\d{4}-\d{2}-\d{2}/gu, "")).trim();
      st.actions.push({ raw, text, done: c[1] !== " ", due: date(raw, "📅"), scheduled: date(raw, "⏳"), doneOn: date(c[2], "✅"), block: blockOf(raw) });
    }
  }
  p.why = why.join("\n").trim();
  return p;
}

export const currentStage = (p: Project) => p.stages.find((s) => !s.done) ?? null;
/** 截止日过了（只写到月份的，那个月过完才算） */
export function isOverdue(due: string | null, today: string): boolean {
  if (!due) return false;
  return due.length === 7 ? due < today.slice(0, 7) : due < today;
}

/** 卡片上的阶段：第 n / m 段、每段一个点（已完成 / 当前 / 未开始）、「这一段 x/y」（当前阶段打勾的行动 / 总数）。没有当前阶段 = null */
export const stageLine = (done: number, total: number) => `本段 ${done}/${total}`;
export function stageSummary(p: Project) {
  const cur = currentStage(p);
  if (!cur) return null;
  const i = p.stages.indexOf(cur);
  const dots = p.stages.map((s, j) => (s.done || j < i ? "done" : j === i ? "now" : "later") as "done" | "now" | "later");
  return { name: cur.name, n: i + 1, total: p.stages.length, dots, line: stageLine(cur.actions.filter((a) => a.done).length, cur.actions.length) };
}

/** 颜色：有 颜色 属性用它，没有用插件配的（assignColors），都没有按第一个领域 */
export const colorOf = (p: Project) => p.color ?? p.autoColor ?? p.domains[0] ?? "default";

/** 没写 颜色 的项目配色：按文件夹名固定取一个色（新加项目不会让别的项目变色）；在做的项目之间撞色就顺延到没人用的颜色，
 *  好一眼分开。list 按路径排好，结果每次一样 */
export function assignColors(list: { path: string; project: Project }[]) {
  const hash = (s: string) => [...s].reduce((h, c) => Math.imul(h ^ c.codePointAt(0)!, 0x01000193) >>> 0, 0x811c9dc5);
  const doing = new Set(list.filter(({ project: p }) => p.status === "在做").map(({ path }) => path));
  const taken = new Set(list.filter(({ path, project: p }) => doing.has(path) && p.color).map(({ project: p }) => p.color!));
  for (const { path, project: p } of list) {
    if (p.color) { delete p.autoColor; continue; }
    const name = path.split("/").slice(-2, -1)[0] ?? path;
    let i = hash(name) % PALETTE.length;
    if (doing.has(path)) {
      for (let k = 0; k < PALETTE.length && taken.has(PALETTE[i]); k++) i = (i + 1) % PALETTE.length;
      taken.add(PALETTE[i]);
    }
    p.autoColor = PALETTE[i];
  }
}

/** 第 at 行是某阶段下的行动：这一阶段的行动全勾完，标题末尾加 ✓（下一阶段自动成为当前阶段）；有没勾的（含取消最后一个勾），去掉 ✓ */
function markStageDone(lines: string[], at: number) {
  let head = at;
  while (head >= 0 && !/^###\s/.test(lines[head])) head--;
  if (head < 0 || !STAGE.test(lines[head].trim())) return;
  let end = at + 1;
  while (end < lines.length && !/^#{1,3}\s/.test(lines[end])) end++;
  const boxes = lines.slice(head + 1, end).map((l) => CHECK.exec(l.replace(/\r$/, ""))).filter((c) => c !== null);
  const all = boxes.length > 0 && boxes.every((c) => c![1] !== " ");
  const cr = lines[head].endsWith("\r") ? "\r" : "";
  const bare = lines[head].replace(/\r$/, "").replace(/\s*✓\s*$/, "");
  lines[head] = (all ? `${bare} ✓` : bare) + cr;
}

const allStagesDone = (p: Project) => !p.badStages.length && p.stages.length > 0 &&
  p.stages.every((stage) => stage.done && stage.actions.every((action) => action.done));

function updateCompletion(before: Project, lines: string[], today: string) {
  if (before.status !== "在做" && before.status !== "完成") return;
  const after = parseProject(lines.join("\n"));
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) return;
  const status = lines.findIndex((line, index) => index > 0 && index < end && /^状态\s*[:：]/.test(line));
  const completed = lines.findIndex((line, index) => index > 0 && index < end && /^完成\s*[:：]/.test(line));
  const cr = lines[status]?.endsWith("\r") ? "\r" : "";
  if (status < 0) return;
  if (before.status === "在做" && allStagesDone(after) && !allStagesDone(before)) {
    lines[status] = `状态: 完成${cr}`;
    if (completed < 0) lines.splice(end, 0, `完成: ${today}${cr}`);
    else lines[completed] = `完成: ${today}${cr}`;
  } else if (before.status === "完成" && completed >= 0 && allStagesDone(before) && !allStagesDone(after)) {
    lines[status] = `状态: 在做${cr}`;
    lines.splice(completed, 1);
  }
}

/** 打勾 / 取消：按复选框后面的原文（不含 ✅）找到那一行；勾上在行尾加 ✅ 日期，取消就去掉；阶段的 ✓ 跟着自动加 / 去（markStageDone） */
export function setActionDone(text: string, raw: string, done: boolean, today: string): string {
  const lines = text.split("\n");
  const i = findCheckLine(lines, raw, CHECK, "阶段");
  const base = lines[i].replace(/\r$/, "").replace(/\[[ xX]\]/, done ? "[x]" : "[ ]").replace(DONE_MARK, "").replace(/\s+$/, "");
  lines[i] = (done ? `${base} ✅ ${today}` : base) + crOf(lines[i]);
  markStageDone(lines, i);
  updateCompletion(parseProject(text), lines, today);
  return lines.join("\n");
}

/** 一行正文上的 ⏳ 换成这天（没有就加，排在 📅 前面） */
export const withScheduled = (body: string, date: string) =>
  /⏳\s*\d{4}-\d{2}-\d{2}/u.test(body) ? body.replace(/⏳\s*\d{4}-\d{2}-\d{2}/u, `⏳ ${date}`) : /\s📅/u.test(body) ? body.replace(/\s📅/u, ` ⏳ ${date} 📅`) : `${body} ⏳ ${date}`;

const withDue = (body: string, date: string) =>
  /📅\s*\d{4}-\d{2}-\d{2}/u.test(body) ? body.replace(/📅\s*\d{4}-\d{2}-\d{2}/u, `📅 ${date}`) : `${body} 📅 ${date}`;

/** 找「阶段」里复选框后面（去掉 ✅ 日期）正好是 raw 的那一行，交给 edit 改；找不到抛错 */
function editAction(text: string, raw: string, edit: (body: string) => string): string {
  const lines = text.split("\n");
  const i = findCheckLine(lines, raw, CHECK, "阶段");
  const l = lines[i].replace(/\r$/, "");
  lines[i] = edit(l.replace(DONE_MARK, "").replace(/\s+$/, "")) + (DONE_MARK.exec(l)?.[0] ?? "") + crOf(lines[i]);
  return lines.join("\n");
}

/** 日历里拖到别的天：改这一行的 ⏳ 日期（没有 ⏳ 就加在 📅 前面，没有 📅 加在行尾，✅ 之前）。按原文找行，同 setActionDone */
export const setScheduled = (text: string, raw: string, date: string): string => editAction(text, raw, (body) => withScheduled(body, date));

/** 改这一行的 📅 截止日（没有就加在行尾，✅ 之前）。点「截止 · X」小块换天时用 */
export const setDue = (text: string, raw: string, date: string): string => editAction(text, raw, (body) => withDue(body, date));

/** 撤销 setScheduled(text, raw, date)：那一行原样回到 raw。已经被改过就找不到，抛错 */
export function undoScheduled(text: string, raw: string, date: string): string {
  const bodyOf = (b: string) => b.replace(/^\s*-\s+\[[ xX]\]\s+/, "");
  const after = withScheduled(raw.trim(), date);
  return editAction(text, after, (body) => body.replace(bodyOf(body), () => raw.trim()));
}

/** 逾期的行动：没勾、📅 在今天之前 */
export const overdueActions = (p: Project, today: string) =>
  (currentStage(p)?.actions ?? []).filter((a) => !a.done && isOverdue(a.due, today));

/** 用描述开头作短标题。目录名保持稳定，面板始终读项目.md 的一级标题。 */
export function projectName(description: string, paths: string[]): string {
  const first = plainText(description).trim().split(/[，。！？；\n]/u)[0]
    .replace(/[\\/:：*?"<>|#^[\]\x00-\x1f]/gu, " ").replace(/\s+/gu, " ").trim()
    .replace(/^我想要?(?=.+)/u, "").trim();
  const short = Array.from(first).slice(0, 24).join("").replace(/^[.\s-]+|[.\s]+$/gu, "");
  const base = !short || short === "归档" ? "新项目" : short;
  const used = new Set(paths.map((path) => path.toLowerCase()));
  let name = base;
  for (let n = 2; used.has(projectPath(name).toLowerCase()); n++) name = base + " " + n;
  return name;
}

export const projectPath = (name: string) => `${P.projects}/${name.replace(/[\\/:*?"<>|#^[\]]/g, "-").trim()}/项目.md`;

/** ＋ 新项目：状态 想做，为什么写用户原话；做完的样子和阶段等 AI 规划时写 */
export function newProjectText(name: string, why: string, today: string): string {
  return `---\n类型: 项目\n状态: 想做\n领域: []\n摘要: ${name.replace(/\s*\n\s*/g, " ")}（${today} 在主页新建，等 AI 规划）\n---\n# ${name}\n\n## 为什么\n${why.trim()}\n\n## 做完的样子\n\n## 阶段\n`;
}

/** 摘要行：「排队 2 · 想做 4」，按状态出现的先后 */
/** 想做和排队的计数，方向页和工作台共用：固定按 排队 · 想做 · 暂停 的顺序，「排队 1 · 想做 2」 */
export function queueSummary(later: { project: { status: string | null } }[]) {
  const n = new Map<string, number>();
  for (const x of later) if (x.project.status) n.set(x.project.status, (n.get(x.project.status) ?? 0) + 1);
  const order = ["排队", "想做", "暂停"];
  return [...n].sort(([a], [b]) => (order.indexOf(a) + 1 || 9) - (order.indexOf(b) + 1 || 9)).map(([k, v]) => `${k} ${v}`).join("　");
}

/** 卡片上的短名：去掉括号；还太长就取第一个词（「吉他（网课）」→「吉他」，「水彩 静物和风景（网课）」→「水彩」） */
export const shortName = (title: string) => {
  const t = title.replace(/\s*[（(].*$/, "").trim();
  return t.length > 8 ? t.split(/\s+/)[0] : t;
};

/** 项目进度（0–100）：按阶段天数加权。做完的阶段算满；没做完的按已勾的行动占几成算，没写行动的不算。
 *  没有阶段是 null；还有阶段没做完就最多 99。项目卡、方向页、周报都只用这一个；「本段 x/y」是阶段自己的，不写成百分比 */
export function projectProgress(project: Project): number | null {
  let done = 0;
  let total = 0;
  for (const { from, to, done: isDone, actions } of project.stages) {
    const days = diffDays(to, from) + 1;
    if (!Number.isFinite(days) || days <= 0) continue;
    total += days;
    if (isDone) done += days;
    else if (actions.length) done += days * actions.filter((a) => a.done).length / actions.length;
  }
  if (!total) return null;
  const pct = Math.round(100 * done / total);
  const finished = !project.badStages.length && project.stages.every((s) => s.done);
  return finished ? pct : Math.min(99, pct);
}

/** 截止日的短写法：「12/5」，只写到月的写「12 月」（项目卡、路线图共用） */
export const dueShort = (d: string) => (d.length === 10 ? slashDate(d) : `${+d.slice(5, 7)} 月`);
