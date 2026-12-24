// 「复制给 AI」的指令：只说库在哪、先读哪几个文件、要做什么，不把内容贴进去，AI 自己去读（省 token，也总是最新的）。
// 流程台卡片的指令在 flow/navpage.ts 的 continueInstruction，同一个写法。
import { F, P } from "../paths";
import { logPath } from "../modules/projects/logfile";

const at = (vault?: string | null) => (vault ? `库在 ${vault}。` : "");

export const projectHandoff = (path: string, title: string, vault?: string | null) =>
  `${at(vault)}接着做项目「${title}」。读 ${path} 和 ${logPath(path)} 最近几条，别的用到再读。先用三行说停在哪、还差什么、现在能做的 2–3 件，让我选。要结束时我会说「收工」，读 系统/技能/wrap-up/SKILL.md 收尾。`;

export const writeExperienceHandoff = (path: string, title: string, vault?: string | null) =>
  `${at(vault)}给项目「${title}」写经历。读 ${path}、${logPath(path)}，照 ${P.experience}/索引.md 的格式写。`;

export const experienceHandoff = (vault?: string | null) =>
  `${at(vault)}我的经历在 ${P.experience}/。先读 索引.md，照里面的「读法」按我接下来要写的东西挑几条再打开。`;

export const portraitHandoff = (vault?: string | null) =>
  `${at(vault)}先读 ${F.portrait} 和 ${F.preferences}，了解我是什么样的人、怎么跟我打交道，再听我说要做什么。`;
