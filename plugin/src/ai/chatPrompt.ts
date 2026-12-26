// 「复制 AI 指令」的指令文本（按钮在 ui/chatPromptButton.ts）：导入、第一个项目、开始弹窗的加深三步、新项目、聊经历给用户复制一段指令，到 AI 桌面应用里打开库文件夹后粘贴发送。
// 不开终端：库在 iCloud 云盘时 macOS 不让「终端」读这个目录（EPERM），AI 应用里用选择文件夹窗口选库才有权限。
// 指令只写真实信息（库路径、文件数、项目名），不放示例话术，免得用户没改就发出去。
import { batchRoot } from "../import/batch";
import { P } from "../paths";

/** 贴进了读不到库的聊天窗口：让 AI 停下、告诉用户先在应用里打开文件夹，不凭空编结果 */
const NO_ACCESS = "如果你读不到这个文件夹，先停下，什么都别做，告诉我：在你的应用里选择打开这个文件夹，再把这段话重新发一次。";
const ASK = "拿不准的在对话里问我，一次最多 3 个问题。";
const head = (base: string, skill: string) =>
  `我的「咕咕」库在：${base}\n${NO_ACCESS}\n请在这个文件夹里工作：先读 AGENTS.md 和 系统/技能/${skill}/SKILL.md。`;

export type ImportState = { files: number; unfinished: boolean };

export function importPrompt(base: string, s: ImportState): string {
  const what = s.unfinished
    ? `${batchRoot}/ 里有一批没导完，按导入技能从清单里还没定去处的块接着做。`
    : s.files
      ? `按导入技能的步骤，把 ${P.importDir}/ 里的 ${s.files} 个文件导入。`
      : `${P.importDir}/ 现在是空的：先问我旧材料在哪、是什么，再按导入技能的步骤导入。`;
  return `${head(base, "import")}\n${what}${ASK}`;
}

export const quickPrompt = (base: string) =>
  `${head(base, "start")}\n按 start 技能「第一个项目」带我建好第一个项目和今天的下一步。${ASK}`;

export function projectPrompt(base: string, name: string, why: string): string {
  const n = name.trim(), w = why.replace(/\s+/g, " ").trim();
  const what = n
    ? `按新建项目帮我规划「${n}」${w ? `，为什么想做：${w}` : ""}。`
    : "我想新建一个项目，先问我想做什么，再按新建项目帮我规划。";
  return `${head(base, "project")}\n${what}${ASK}`;
}

/** 细则在 project 技能「写经历」指向的 references/聊经历.md；草稿那句留着保底，技能没读到也不会直接写库 */
export const experiencePrompt = (base: string) =>
  `${head(base, "project")}\n我想聊一段经历，按这份技能的「写经历」做。有材料（简历、证书、总结、聊天截图等）我会发给你，或告诉你文件在哪。先给我看草稿，我同意后再写进文件。`;
