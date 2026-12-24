// 库里所有路径都在这一张表里（库按谁写的分成 我的 / 整理 / 系统）。别的文件不要再写死路径。
//   我的/   人写的、人收集的原件：收件箱、想法、笔记、作品、问答、资料
//   整理/   AI 写和维护的，插件显示：画像 … 复盘（保留数字编号）、待 AI
//   系统/   规则：技能、脚本、模板、插件说明
// 当前目录树见 #139。

import map from "./paths.json";
import { CLI_PATH } from "./upgrade/version";

export const MINE = map.mine;
export const TIDY = map.tidy;
export const SYS = map.sys;
export const TRASH = ".trash";

/** 路径映射表在 src/paths.json（稳定英文 id → 中文路径），脚本也读那一份。这里只导出给插件用。 */
export const P = {
  inbox: map.inbox,
  importDir: map.importDir,
  /** 所有附件的总文件夹（「记下」存附件也用这里） */
  attachments: map.attachments,
  ideas: map.ideas,
  works: map.works,
  notes: map.notes,
  /** 资料按个人/<种类>/、项目/<项目或课程名>/、参考资料/ 归位；导入/ 存批次，询问附件/ 按询问分组。 */
  materials: map.materials,
  topics: map.topics,
  cards: map.cards,
  qa: map.qa,
  qaCards: map.qaCards,
  qaOpenq: map.qaOpenq,
  diary: map.diary,
  portrait: map.portrait,
  vision: map.vision,
  openq: map.openq,
  schedule: map.schedule,
  routines: map.routines,
  routineRecords: `${map.routines}/记录`,
  projects: map.projects,
  flows: map.flows,
  experience: map.experience,
  knowledge: map.knowledge,
  checkin: map.checkin,
  review: map.review,
  journalDir: `${map.review}/日志`,
  /** 手机发来的 AI 请求 */
  aiRequests: map.aiRequests,
  system: SYS,
  skills: map.skills,
  flowTemplates: map.flowTemplates,
  /** 外部 AI 和主页动作跑的命令行（库根的 .lifesystem/，不在 系统/脚本/） */
  cliScript: CLI_PATH,
} as const;

/** 具体文件 */
export const F = {
  preferences: `${P.portrait}/偏好.md`,
  portrait: `${P.portrait}/画像.md`,
  /** 只给自己用的技能清单 */
  personalSkills: `${P.portrait}/个人技能.md`,
  /** 导入时记下、还没写进画像的自我描述（每周回顾怎么消化见 review 技能） */
  importClues: `${P.portrait}/导入线索.md`,
  /** 现状：「开始」清单（第一个项目和加深做到哪）也在这里 */
  status: `${P.portrait}/现状.md`,
  queue: `${P.projects}/排队.md`,
  todo: `${P.schedule}/待办.md`,
  routineTable: `${P.routines}/例行表.md`,
  routineJoins: `${P.routineRecords}/加入日期.md`,
} as const;

/** 系统日志按月分文件：整理/41 复盘/日志/YYYY-MM.md */
export const journalPath = (day: string) => `${P.journalDir}/${day.slice(0, 7)}.md`;

/** 待办归档按完成年份分文件：整理/21 日程/归档/待办-YYYY.md */
export const todoArchivePath = (year: string) => `${P.schedule}/归档/待办-${year}.md`;

/** 放进正则用 */
export const re = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** path 在 dir 下面（dir 本身不算） */
export const under = (path: string, dir: string) => path.startsWith(dir + "/");

/** 库还是旧布局（有 00 收件箱/，没有 我的/）：插件只显示「库还没迁移」，什么都不写 */
export const isOldLayout = (exists: (p: string) => boolean) => exists("00 收件箱") && !exists(MINE);

// 现在按年份分子文件夹（我的/日记/YYYY/YYYY-MM-DD.md），旧日记可能直接放在根下
const diaryFile = new RegExp(`^${re(P.diary)}/(?:\\d{4}/)?\\d{4}-\\d{2}-\\d{2}\\.md$`);
export const isDiaryPath = (path: string) => diaryFile.test(path);
