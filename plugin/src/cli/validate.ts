// 只检查这次改过的文件，以及插件或模块索引明确要求的结构。
import { isIndex } from "../files";
import { F, P, TIDY, under } from "../paths";
import { flowNameOf, isFlowPath, parseFlow } from "../flow/flowfile";
import { isImportRound } from "../attachment/importCleanup";
import { confirmTypeOk, DELETE, isAskPath, parseAsk, SCALE, SKIPPED } from "../modules/ask/askfile";
import { parseOpenQ } from "../modules/direction/openq";
import { cardIssues } from "../modules/ideas/ideafile";
import { isBadRating } from "../modules/ideas/works";
import { isProjectFile, parseProject } from "../modules/projects/projfile";
import { QUARTER_DIR } from "../modules/week/cycle";
import { isQuarter, quarterReportPath } from "../modules/week/quarter";
import { REPORT_DIR, parseReport, reportPath } from "../modules/week/report";
import { parseFrontmatter, setFrontmatter, unquote } from "../frontmatter";
import { upsertReminder } from "../modules/routines/table";
import type { ConfirmOp } from "../modules/ask/askfile";

interface Issue { path: string; reason: string }

const askPath = (path: string, parts = path.split("/")) => under(path, TIDY) && parts[parts.length - 2] === "询问";
const within = (path: string, dir: string) => under(path, dir) && !path.slice(dir.length + 1).includes("/");
const PROJECT_STATES = ["想做", "排队", "在做", "暂停", "完成", "放弃"];
const ASK_STATES = ["待答", "已答", "已结论"];
const QUESTION_PREFIX = new Map([["决定题", "D"], ["提议题", "D"], ["事实题", "F"], ["想象题", "F"], ["追问题", "S"]]);

type Read = (path: string) => string | null;

/** 确认后的每种改动只能指向对应种类的文件，免得把别的文件的状态改掉 */
const CONFIRM_TARGET: Record<Exclude<ConfirmOp["kind"], "例行" | "整理知识" | "不整理知识">, (path: string) => boolean> = {
  项目: isProjectFile,
  愿景: (path) => within(path, P.vision) && !isIndex(path),
  周报: (path) => within(path, REPORT_DIR),
  开放问题: (path) => within(path, P.openq),
  季报: (path) => within(path, QUARTER_DIR),
};

function askIssues(ask: ReturnType<typeof parseAsk>, read: Read, path: string): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  const laterRound = / 第\d+轮(?:-\d+)?\.md$/.test(path);
  const firstVision = !laterRound && within(path, `${P.vision}/询问`) && /\/\d{4}-\d{2}-\d{2} [^/]+愿景\.md$/.test(path);
  const knownRound = laterRound || /(?:^|[ /])(?:规划|第一个项目|快速开始)\.md$/.test(path) || !!ask.survey;
  for (const q of ask.questions) {
    const issue = (reason: string) => issues.push(`${q.id}：${reason}`);
    // 题号是写回答案的键：重复了，答第二题会写进第一题
    if (seen.has(q.id)) issue("题号和前面的题重复，请换一个");
    if (q.after !== undefined && !seen.has(q.after)) issue("「接着:」请填本文件里前面的题号");
    if (q.type === "想象题" && !firstVision && (ask.request || knownRound)) issue("想象题只用于插件写的愿景第一轮");
    seen.add(q.id);
    const prefix = QUESTION_PREFIX.get(q.type);
    if (!prefix && q.type !== SCALE) issue("「题型:」应填决定题、事实题、想象题、追问题、提议题或量表题");
    if (!q.why && q.type !== SCALE && !ask.survey) issue("请补上「为什么问:」");
    if (prefix && !/^[CQ]\d+$/.test(q.id) && !new RegExp(`^${prefix}\\d+$`).test(q.id)) {
      issue(`${q.type}的题号请用 ${prefix} 加数字`);
    }
    if (q.type === "决定题" || q.type === "提议题") {
      if (!q.options.length || q.options.some(({ key }, i) => key !== "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[i])) {
        issue("选项请用从 A 开始连续的大写字母");
      }
    }
    if (q.type === "决定题" || q.type === "提议题") {
      const recommended = /^[A-Z](?=$|[\s（(])/.exec(q.recommend ?? "")?.[0];
      if (!q.recommend) issue(`${q.type}缺「推荐:」`);
      else if (!q.options.some((option) => option.key === recommended)) issue("「推荐:」请用本题已有的选项字母开头");
    }
    if (q.type === "决定题" && ask.status === "待答" && isImportRound(path)) {
      const has = (label: string) => q.options.some((option) => option.label === label);
      if (/放(?:到|在)?哪/u.test(q.prompt ?? "") && !(has(SKIPPED) && has(DELETE))) issue("问放到哪的导入题，最后两个选项固定写「跳过」「删除」");
      const key = (q.recommend ?? "")[0];
      if (q.options.some((option) => option.key === key && option.label === DELETE)) issue("「推荐:」不能是删除，换一个去处或跳过");
      if (q.material.some((line) => /\|\s*删[除掉][^|]*\|?\s*$/u.test(line))) issue("「按推荐放」的表里不能有删除，单独出一题");
    }
    if (q.type === "提议题") {
      const [a, b, c] = q.options;
      if (q.options.length !== 3 || a?.label !== "同意" || b?.label !== "不同意" || !c?.label.startsWith("改成")) {
        issue("提议题请写「A: 同意」「B: 不同意」「C: 改成……」");
      }
    }
    if (q.type === "追问题" && !q.material.some((line) => line.trim())) issue("请在「- 材料:」下缩进写至少一行「> 原话」");
    for (const line of q.badConfirm) issue(`请改正「确认后:」下无法识别的行「${line}」`);
    if (q.confirm && !q.confirm.size && !q.badConfirm.length) issue("「确认后:」下面至少写一行「  - 字母: 改动」，不需要就删掉这一行");
    for (const [key, ops] of q.confirm ?? []) {
      if (!q.options.some((option) => option.key === key)) issue(`「确认后:」的 ${key} 请改为本题已有的选项字母`);
      let table: string | undefined;
      for (const op of ops) {
        if (op.kind === "例行") {
          try { table = upsertReminder(table ?? read(F.routineTable) ?? "", op, { has: name => read(`${P.projects}/${name}/项目.md`) !== null }); }
          catch (e) { issue(`「确认后:」的例行「${op.name}」：${(e as Error).message}`); }
          continue;
        }
        if (op.kind === "整理知识" || op.kind === "不整理知识") continue; // 文件夹，插件执行时再看
        const target = CONFIRM_TARGET[op.kind](op.path) ? read(op.path) : null;
        if (!CONFIRM_TARGET[op.kind](op.path)) issue(`「确认后:」的「${op.kind}」不能指向「${op.path}」`);
        else if (target === null) issue(`请修正「确认后:」的目标路径「${op.path}」，该文件读不到`);
        else if (!confirmTypeOk(op, target)) issue(`「确认后:」的目标「${op.path}」不是${op.kind}文件（属性「类型」不是「${op.kind}」）`);
      }
    }
  }
  return issues;
}

function formatIssues(path: string, text: string, read: Read, notes: Issue[]): string[] {
  const lines = text.split(/\r?\n/);
  const { fm, end } = parseFrontmatter(text);
  if (lines[0]?.trim() === "---" && end > lines.length) return ["属性区缺少结尾的「---」"];
  const issues: string[] = [];
  const type = (expected: string, actual = fm["类型"]) => {
    if (actual?.replace(/^(["'])(.*)\1$/, "$2") !== expected) issues.push(`属性「类型」应填「${expected}」`);
  };
  const state = (raw: string | null | undefined, allowed: string[]) => {
    const actual = raw?.replace(/^(["'])(.*)\1$/, "$2");
    if (!actual || !allowed.includes(actual)) issues.push(`属性「状态」应填：${allowed.join("、")}`);
  };

  if (isAskPath(path)) {
    const ask = parseAsk(text);
    type("询问", ask.kind ?? "");
    state(ask.status, ASK_STATES);
    if (!ask.questions.some((q) => (q.prompt || q.name) && q.at.answer >= 0)) {
      issues.push("没读到可作答的题目，请检查题目和「- 回答:」");
    }
    issues.push(...askIssues(ask, read, path));
  } else if (isProjectFile(path)) {
    const actions: string[] = [];
    const p = parseProject(text, actions);
    type("项目", p.kind ?? "");
    state(p.status, PROJECT_STATES);
    if (p.status === "排队" && unquote(fm["状态"] ?? "") !== p.status) {
      notes.push({ path, reason: "旧项目状态已自动按「排队」读取，原文件保留。" });
    }
    issues.push(...p.badStages, ...actions);
    // 每个阶段写清为什么排这里、做到什么算过（project 技能 references/规划.md「查资料、排路线」）；做完的阶段不再查
    for (const st of p.stages.filter((x) => !x.done))
      for (const field of ["为什么排这里", "做到什么算过"] as const)
        if (!st.route[field]) issues.push(`阶段 ${st.n}「${st.name}」缺「- ${field}：」一行`);
  } else if (within(path, P.vision)) {
    type("愿景");
    if (fm["状态"] !== undefined) state(fm["状态"], ["还没聊过", "草稿", "已确认"]);
  } else if (within(path, P.cards)) {
    type("想法卡");
    issues.push(...cardIssues(text));
  } else if (within(path, REPORT_DIR)) {
    type("周报");
    state(fm["状态"], ["草稿", "已确认"]);
    const week = unquote(fm["周"] ?? "");
    if (!week || !/^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(week) || path !== reportPath(week)) {
      issues.push("属性「周」应为 YYYY-Www，且与文件名一致");
    }
    if (fm["覆盖"] !== undefined && !/^\d{4}-\d{2}-\d{2} 至 \d{4}-\d{2}-\d{2}$/.test(unquote(fm["覆盖"]))) {
      issues.push("属性「覆盖」请写成 YYYY-MM-DD 至 YYYY-MM-DD");
    }
    parseReport(text, week, issues);
  } else if (within(path, QUARTER_DIR)) {
    type("季报");
    state(fm["状态"], ["草稿", "已确认"]);
    const quarter = unquote(fm["季度"] ?? "");
    if (!isQuarter(quarter) || path !== quarterReportPath(quarter)) issues.push("属性「季度」应为 YYYY-Qn，且与文件名一致");
  } else if (within(path, P.openq)) {
    parseOpenQ(path, text, issues);
  } else if (isFlowPath(path)) {
    type("流程");
    const beat = fm["节拍"];
    if (beat && (!/^\d+$/.test(beat) || Number(beat) < 1 || Number(beat) > 60)) {
      issues.push("属性「节拍」应填 1–60 的整数天数");
    }
    if (lines.slice(end).some((line) => /^##\s+步骤\s*$/.test(line)) && !parseFlow(text, flowNameOf(path), issues)) {
      issues.push("「步骤」里没有可识别的步骤，请用「- 步骤名」");
    }
  } else if (under(path, P.works)) {
    if (isBadRating(unquote(fm["评分"] ?? ""))) issues.push("评分应填 1–5 的整数");
    if (fm["状态"]) state(fm["状态"], ["想看", "在看", "看完"]);
  } else if (within(path, P.knowledge)) {
    type("知识");
  } else if (within(path, P.experience)) {
    type("经历");
    if (!/\d{4}-\d{2}/.test(fm["时间"] ?? "")) issues.push("属性「时间」请写起止年月，如「2026-11 ～ 2027-03」");
  }
  return issues;
}

/** 这个路径的文件该填的「类型」；validate 不查的路径是 null */
function expectedType(path: string): string | null {
  if (isAskPath(path)) return "询问";
  if (isProjectFile(path)) return "项目";
  if (isFlowPath(path)) return "流程";
  const dirs: [string, string][] = [[P.vision, "愿景"], [P.cards, "想法卡"], [P.openq, "开放问题"], [P.knowledge, "知识"], [P.experience, "经历"], [REPORT_DIR, "周报"], [QUARTER_DIR, "季报"]];
  return dirs.find(([dir]) => within(path, dir))?.[1] ?? null;
}

/** 答案只由路径决定的格式问题当场改好：属性「类型」、周报的「周」、季报的「季度」，
 *  以及没写「状态」、一题都没答的询问（刚出的一轮只能是待答）。别的问题要内容或要用户拿主意，不改。返回改后的全文和改了哪几项（没改是空数组） */
export function fixFormat(path: string, text: string): { text: string; fixed: string[] } {
  const parts = path.split("/");
  if (!path.endsWith(".md") || isIndex(path) || path === F.queue || parts.includes("归档")) return { text, fixed: [] };
  const type = expectedType(path);
  if (!type) return { text, fixed: [] };
  const { fm, end } = parseFrontmatter(text);
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() === "---" && end > lines.length) return { text, fixed: [] };
  const changes: Record<string, string> = {};
  if (unquote(fm["类型"] ?? "") !== type) changes["类型"] = type;
  const name = parts[parts.length - 1].replace(/\.md$/, "");
  if (type === "周报" && /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(name) && unquote(fm["周"] ?? "") !== name) changes["周"] = name;
  if (type === "季报" && isQuarter(name) && unquote(fm["季度"] ?? "") !== name) changes["季度"] = name;
  if (type === "询问" && !fm["状态"] && !parseAsk(text).questions.some((q) => q.answer.trim())) changes["状态"] = "待答";
  const fixed = Object.keys(changes);
  if (!fixed.length) return { text, fixed };
  const base = lines[0]?.trim() === "---" ? text : `---\n---\n${text}`;
  return { text: setFrontmatter(base, changes), fixed: fixed.map((key) => `属性「${key}」改成「${changes[key]}」`) };
}

export function validateFiles(paths: string[], read: Read, notes: Issue[] = []): Issue[] {
  return [...new Set(paths)].flatMap((path) => {
    const parts = path.split("/");
    if (/[\\:\x00-\x1f]/.test(path) || parts.some((part) => !part || part === "." || part === "..")) {
      return [{ path, reason: "请用库内相对路径" }];
    }
    if (!path.endsWith(".md") || isIndex(path) || path === F.queue || parts.includes("归档")) return [];
    if (askPath(path, parts) && !isAskPath(path)) return [{ path, reason: "询问文件要放在模块或项目的 询问/ 下" }];
    if (!(isAskPath(path) || isProjectFile(path) || isFlowPath(path) || under(path, P.works) ||
      [P.vision, P.cards, P.knowledge, P.experience, REPORT_DIR, QUARTER_DIR, P.openq].some((dir) => within(path, dir)))) return [];

    const text = read(path);
    const reasons = text === null ? ["读不到这个文件"] : formatIssues(path, text, read, notes);
    return reasons.map((reason) => ({ path, reason }));
  });
}

/** 格式检查（命令行 validate 和插件 AI 收尾共用）：fix 时先改好答案只由路径决定的项，再查剩下的。
 *  locate 给出库内相对路径的真实位置（不在库内是 null），read、write 按真实位置读写 */
export function checkFiles(
  files: string[],
  io: { locate: (rel: string) => string | null; read: (at: string) => string | null; write: (at: string, text: string) => void },
  fix: boolean,
): { issues: Issue[]; fixed: Issue[]; notes: Issue[] } {
  const fixed: Issue[] = [];
  if (fix) for (const path of new Set(files)) {
    const at = io.locate(path);
    const text = at === null ? null : io.read(at);
    if (at === null || text === null) continue;
    const out = fixFormat(path, text);
    if (!out.fixed.length) continue;
    io.write(at, out.text);
    fixed.push(...out.fixed.map((reason) => ({ path, reason })));
  }
  const notes: Issue[] = [];
  const issues = validateFiles(files, (rel) => { const at = io.locate(rel); return at === null ? null : io.read(at); }, notes);
  return { issues, fixed, notes };
}
