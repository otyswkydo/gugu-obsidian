// 导航页的标记块（#152）。纯函数。
//   标记块：<!-- lifesystem:nav --> 到 <!-- /lifesystem:nav -->，每次换步骤整块重写：
//   步骤导航（做完的 ✓、当前一步 →）、当前一步的完成标准和清单（只看不勾，不带复选框）、「继续」指令代码块。
//   不建步骤文件：产物自由命名放在卡片文件夹里，记录写导航页的 ## 记录。
import { P, re } from "../paths";
import { FLOW_DIR, cardName, folderOf, linkName, skillPath, type Flow } from "./flowfile";
import { parseFrontmatter, unquote } from "../frontmatter";

export const NAV_OPEN = "<!-- lifesystem:nav -->";
export const NAV_CLOSE = "<!-- /lifesystem:nav -->";
const BLOCK = new RegExp(`${re(NAV_OPEN)}[\\s\\S]*?${re(NAV_CLOSE)}`);

/** 去掉标记块（卡面摘要不该读到步骤导航） */
export const stripNavBlock = (text: string) => text.replace(BLOCK, "");


type NavEnv = { hasSetting: boolean };
export const settingPath = (flow: Flow) => `${FLOW_DIR}/${flow.name}/参考/设定.md`;

function continueText(flow: Flow, dir: string, name: string, step: string, project: string | null, assess: string, env: NavEnv): string {
  const nav = `${dir}/${name}.md`;
  const setting = env.hasSetting ? `、${settingPath(flow)}` : "";
  if (step === flow.steps[0]?.name && assess === "模糊") {
    return `评估「${name}」（${flow.name}）。读 ${nav} 的素材${setting}，照 ${P.skills}/project/references/流程台.md「评估」做。要结束时我会说「收工」，读 系统/技能/wrap-up/SKILL.md 收尾。`;
  }
  const skill = flow.skill ? `、${skillPath(flow)}` : "";
  const proj = project ? `关联项目「${project}」：读它的 项目.md 和日志近期行。` : "";
  const out = flow.outDir ? `${flow.outDir.replace(/\/+$/, "")}/${name}` : dir;
  return `继续「${name}」（${flow.name}，步骤以导航页为准）。读 ${nav}${skill}${setting}；${proj}产物写 ${out}/。要结束时我会说「收工」，读 系统/技能/wrap-up/SKILL.md 收尾。`;
}

function navFields(flow: Flow, navPath: string, text: string) {
  const { fm } = parseFrontmatter(text);
  return { dir: folderOf(navPath), name: cardName(navPath), step: unquote(fm["步骤"] || flow.steps[0]?.name || ""),
    project: linkName(fm["项目"]), assess: unquote(fm["评估"] ?? "") };
}

export function continueInstruction(flow: Flow, navPath: string, text: string, env: NavEnv = { hasSetting: false }, vaultPath?: string): string {
  const { dir, name, step, project, assess } = navFields(flow, navPath, text);
  return (vaultPath ? `库在 ${vaultPath}。` : "") + continueText(flow, dir, name, step, project, assess, env);
}

/** 整个标记块：做完的步骤打勾，当前一步带箭头，后面的步骤只写名字；下面是当前一步的完成标准和清单 */
export function navBlock(flow: Flow, dir: string, name: string, step: string, project: string | null = null, env: NavEnv = { hasSetting: false }, assess = ""): string {
  const at = flow.steps.findIndex((s) => s.name === step);
  const rows = flow.steps.map((s, i) => (at >= 0 && i < at ? `- ✓ ${s.name}` : i === at ? `- → ${s.name}` : `- ${s.name}`));
  const cur = at >= 0 ? flow.steps[at] : null;
  const items = flow.checklists.get(step) ?? [];
  const now: string[] = [];
  if (cur?.done) now.push(`「${step}」完成：${cur.done}`);
  if (items.length) now.push(...(cur?.done ? [] : [`「${step}」清单：`]), ...items.map((x) => `- ${x}`));
  return [NAV_OPEN, ...rows, ...(now.length ? ["", ...now] : []), "", "```", continueText(flow, dir, name, step, project, assess, env), "```", NAV_CLOSE].join("\n");
}

/** 按导航页现在的属性（步骤、项目）重算标记块；步骤为空用第一步 */
export function navBlockFor(flow: Flow, navPath: string, text: string, env: NavEnv = { hasSetting: false }): string {
  const { dir, name, step, project, assess } = navFields(flow, navPath, text);
  return navBlock(flow, dir, name, step, project, env, assess);
}

/** 把标记块放进导航页：已有就整块换掉，没有就放在标题（没有标题就是属性区）后面。别的内容不动 */
export function withNavBlock(text: string, block: string): string {
  if (BLOCK.test(text)) return text.replace(BLOCK, () => block);
  const lines = text.split("\n");
  const from = parseFrontmatter(text).end;
  const h = lines.findIndex((l, i) => i >= from && /^#\s+/.test(l));
  const at = h >= 0 ? h + 1 : from;
  lines.splice(at, 0, "", ...block.split("\n"));
  return lines.join("\n");
}

/** 懒更新：补上缺失的块，更新旧块；相同 → null（不写） */
export function refreshNavBlock(flow: Flow, navPath: string, text: string, env: NavEnv = { hasSetting: false }): string | null {
  const next = withNavBlock(text, navBlockFor(flow, navPath, text, env));
  return next === text ? null : next;
}
