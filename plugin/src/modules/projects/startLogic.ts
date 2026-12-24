// 项目开工的纯逻辑（零 Obsidian 运行时依赖）：判定开工确认题、自动归档纯确认题轮次、识别规划完成项目。
import { setFrontmatter } from "../../frontmatter";
import { P, re } from "../../paths";
import type { Store } from "../../store";
import { conflictBase, parseAsk, type AskDoc, type Question } from "../ask/askfile";
import { archiveAsk } from "../ask/rounds";
import { isQuickStartRound } from "./planAsk";
import { captureProjectName, isProjectFile, parseProject } from "./projfile";

/** 这一题是不是只针对 projectPath 的开工确认题（有合法的 - 确认后:，且改动全都是项目状态、至少一项把该项目改为在做） */
function isStartConfirmQuestion(q: Question, projectPath: string): boolean {
  if (!q.confirm || q.confirm.size === 0 || q.badConfirm.length > 0) return false;
  let startsTarget = false;
  for (const ops of q.confirm.values()) {
    for (const op of ops) {
      if (op.kind !== "项目") return false;
      if (op.path === projectPath && op.status === "在做") startsTarget = true;
    }
  }
  return startsTarget;
}

/** 整轮待答询问是否只含该项目的开工确认题（含其他题则不动） */
export function isStartConfirmOnlyRound(doc: AskDoc, projectPath: string): boolean {
  return (
    doc.kind === "询问" &&
    doc.status === "待答" &&
    doc.questions.length > 0 &&
    doc.questions.every((q) => isStartConfirmQuestion(q, projectPath))
  );
}

/** 开工成功后，自动归档待答里只含本项目开工确认题的询问轮次（不叫 AI）；轮次里还有别的题不动 */
export async function archiveStartConfirmAsks(store: Store, projectPath: string): Promise<string[]> {
  const projDir = projectPath.slice(0, projectPath.lastIndexOf("/"));
  const dirs = [...new Set([`${projDir}/询问`, `${P.projects}/询问`])];
  const archived: string[] = [];
  for (const dir of dirs) {
    const names = (await store.list(dir).catch(() => [])).filter((n) => n.endsWith(".md"));
    for (const name of names) {
      if (conflictBase(name, names)) continue;
      const askPath = `${dir}/${name}`;
      const text = await store.read(askPath).catch(() => null);
      if (text === null) continue;
      if (!isStartConfirmOnlyRound(parseAsk(text), projectPath)) continue;
      await store.update(askPath, (cur) => (cur === null ? null : setFrontmatter(cur, { 状态: "已结论" })));
      archived.push(await archiveAsk(store, askPath));
    }
  }
  return archived;
}

export interface FinishedAiLog {
  action: string;
  param: string;
  result: {
    ok: boolean;
    cancelled?: boolean;
    changes: { added: string[]; changed: string[] };
  } | null;
}

const PROJECT_PATH_RE = new RegExp(`${re(P.projects)}/[^/｜。\\s]+/项目\\.md`, "g");

/** 判断一次刚跑完的 AI 动作是否把新项目规划成了「排队」（覆盖直接跑「规划项目」和批改规划询问/第一个项目） */
export async function plannedProjectFromLog(
  store: Pick<Store, "read">,
  log: FinishedAiLog,
): Promise<{ path: string; title: string } | null> {
  const r = log.result;
  if (!r?.ok || r.cancelled) return null;
  const touched = [...new Set([...r.changes.added, ...r.changes.changed])].filter(isProjectFile);
  const candidates = new Set<string>();

  if (log.action === "规划项目") {
    for (const p of touched) candidates.add(p);
    for (const m of log.param.matchAll(PROJECT_PATH_RE)) {
      if (isProjectFile(m[0])) candidates.add(m[0]);
    }
  } else if (log.action === "批改并出下一轮" || log.action === "开始") {
    const param = log.param.trim();
    const isProjAsk =
      isQuickStartRound(param) ||
      (param.startsWith(`${P.projects}/`) && /\/询问\/[^/]+\.md$/.test(param));
    if (isProjAsk || log.action === "开始") {
      for (const p of touched) candidates.add(p);
    }
  }

  for (const path of candidates) {
    const text = await store.read(path).catch(() => null);
    if (!text) continue;
    const project = parseProject(text);
    if (project.status === "排队") {
      return { path, title: project.title || captureProjectName(path) };
    }
  }
  return null;
}
