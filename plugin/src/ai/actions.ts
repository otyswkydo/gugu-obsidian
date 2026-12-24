// 动作模板：只用插件内置的 DEFAULT_ACTIONS（库里不能覆盖）。每个动作一节：
//   ## 动作名
//   - 工具: 放行的工具（逗号分开）
//   提示词（{参数} 换成卡片传来的东西，比如询问文件的路径、用户写的一句话）
// 「## 每次都加」是每个动作都带上的部分（省 token 的读法、写日志）。

import { P, under } from "../paths";
import { portraitOutput } from "../cli/portrait";

export interface ActionDef {
  tools: string[];
  prompt: string;
}
export interface Actions {
  base: ActionDef;
  actions: Map<string, ActionDef>;
}

/** 逗号分开，但括号和引号里的逗号不算 */
function splitTools(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let cur = "";
  for (const ch of s) {
    if (ch === '"') quote = !quote;
    if (!quote && ch === "(") depth++;
    if (!quote && ch === ")") depth--;
    if (!quote && depth === 0 && (ch === "," || ch === "，")) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function parseActions(md: string): Actions {
  const base: ActionDef = { tools: [], prompt: "" };
  const actions = new Map<string, ActionDef>();
  let cur: ActionDef | null = null;
  const body: string[] = [];
  const flush = () => {
    if (cur) cur.prompt = body.join("\n").trim();
    body.length = 0;
  };
  for (const line of md.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      flush();
      cur = h[1] === "每次都加" ? base : { tools: [], prompt: "" };
      if (cur !== base) actions.set(h[1], cur);
      continue;
    }
    if (!cur) continue;
    const t = /^-\s*工具\s*[:：]\s*(.*)$/.exec(line.trim());
    if (t) cur.tools.push(...splitTools(t[1]));
    else body.push(line);
  }
  flush();
  return { base, actions };
}

/** Claude Code 按字面前缀匹配：AI 常把技能里带引号的路径写成不带引号的，
 *  所以 Bash(… "没有空格的路径"…) 同时放行去掉引号的写法 */
function withUnquoted(tools: string[]): string[] {
  const out: string[] = [];
  for (const t of tools) {
    out.push(t);
    const bare = t.startsWith("Bash(") ? t.replace(/"([^"\s]+)"/g, "$1") : t;
    if (bare === t) continue;
    // 引号紧接 * 的（"脚本"*）：去掉引号后只放行这个脚本本身和「脚本 参数」，不放行同名开头的别的文件
    if (/"\*\)$/.test(t)) out.push(bare.replace(/\*\)$/, ")"), bare.replace(/\*\)$/, " *)"));
    else out.push(bare);
  }
  return [...new Set(out)];
}

/** 起动作时把画像直接拼进提示词的动作（终审决定 20，进程内算、不起子进程，ADR-0011） */
const PORTRAIT_ACTIONS = new Set([
  "规划项目", "规划下一阶段", "拆成项目", "重排逾期", "调整计划", "每周回顾", "季度回顾", "新建流程台", "开始",
]);
/** 批改项目的规划询问也要写计划，同样带上画像（参数是询问文件路径） */
export const needsPortrait = (action: string, param: string) =>
  PORTRAIT_ACTIONS.has(action) || (action === "批改并出下一轮" && under(param.trim(), P.projects));
const PORTRAIT_EMPTY = "画像还没有结论";

function portraitBlock(read?: (rel: string) => string | null): string {
  let out = "";
  if (read) {
    try {
      out = portraitOutput(read).trim();
    } catch {
      out = "";
    }
  }
  const body = !out || out === "无" ? PORTRAIT_EMPTY : out;
  return `用户画像（照『AI 怎么跟我打交道』做，相关结论用来判断；已经是最新的，原请求里要你先取画像的就用这份）：\n${body}`;
}

export function composePrompt(
  a: Actions,
  name: string,
  param: string,
  opts?: { read?: (rel: string) => string | null },
): ActionDef {
  const def = a.actions.get(name);
  if (!def) throw new Error(`内置 AI 动作里没有「${name}」`);
  const own = def.prompt.split("{参数}").join(param);
  const portrait = needsPortrait(name, param) ? portraitBlock(opts?.read) : "";
  return {
    prompt: [a.base.prompt, portrait, own].filter(Boolean).join("\n\n"),
    tools: withUnquoted([...a.base.tools, ...def.tools.filter((t) => !a.base.tools.includes(t))]),
  };
}

/** 只匹配具体脚本及其参数，不能匹配同名前缀的另一个文件。 */
function scriptTool(command: string, path: string, subcommand?: string): string {
  const script = `${command ? command + " " : ""}"${path}"${subcommand ? " " + subcommand : ""}`;
  return `Bash(${script}), Bash(${script} *)`;
}

const cliTool = (command: string) => scriptTool("node", P.cliScript, command);
const NOTE_TOOLS = [
  ...["audit", "rename-note", "trash", "related", "search", "texts"].map(cliTool),
  scriptTool("swift", "系统/技能/note-organizer/scripts/frames.swift"),
].join(", ");
const MOVE_TOOLS = cliTool("move-attachment");
const RENAME_TOOL = cliTool("rename-note");
const IMPORT_TOOLS = ["scan-secrets", "split-notes", "texts", "ocr", "related", "import-delete"].map(cliTool).join(", ");
const ARCHIVE_TOOL = cliTool("archive-project");
const SEARCH_TOOL = cliTool("search");
const KNOWLEDGE_BATCH_TOOL = cliTool("knowledge-batch");
const CLI_TOOLS = ["routines", "flow", "card-flow", "lint", "load", "validate", "review"].map(cliTool).join(", ");
const SCALES_MAKE = cliTool("scales make");
const SCALES_SCORE = cliTool("scales score");
/** validate 报了格式问题时去哪查规则（写询问动作和「修格式」共用） */
const FORMAT_RULES = "询问看 系统/技能/ask/SKILL.md，开放问题看 系统/技能/ask/references/开放问题.md，其余看 整理/ 里对应模块的 索引.md";
const VALIDATE_RULE = `结束前用一条命令查这次改过的全部 整理/ Markdown，照抄这个写法、不换子命令：node ${P.cliScript} validate --vault . --files <路径1>,<路径2>（路径里有逗号就改用多个 --file）；日志.md 和脚本生成的文件（主题页、索引）不查。有问题照 validate 给的原因当场改好（要查规则时，${FORMAT_RULES}；只改属性和结构，不改正文意思），再查一遍。`;

// ADR-0008：这里只列模板发布的、主页动作会跑到的脚本，不从用户的库里发现和放行新文件。
const BUNDLED_SCRIPT_TOOLS = [
  NOTE_TOOLS, MOVE_TOOLS, IMPORT_TOOLS, CLI_TOOLS, SCALES_MAKE, SCALES_SCORE, ARCHIVE_TOOL,
].join(", ");

/** 主页 AI 动作的提示词（只用插件自带的这份，库里不能覆盖） */
export const DEFAULT_ACTIONS = `# AI 动作

主页上的 AI 按钮用这里的提示词调用本机的 AI 命令行（默认 claude -p，工作目录是库，权限 acceptEdits）。
每个动作一节：「- 工具:」是这个动作额外放行的工具（逗号分开），下面是提示词，「{参数}」会换成卡片传来的东西。
「每次都加」是每个动作都带上的部分。没写的工具一律不放行；不要用 bypassPermissions，提示词里不要放任何密码或密钥。

## 每次都加

你在用户的「咕咕」库里工作，用户在主页上点了按钮叫你来。插件会对比你运行前后的 我的/；库不是 git 仓库，不跑 git，改了什么插件自己对比。
不为了接手去读 整理/41 复盘/日志/YYYY-MM.md。最后一条消息只写一句中文说做了什么（不列文件），插件会把它记进当月日志；要用户看的结论写进文件。写给用户看的文字（文件、询问、最后那句话）一律用中文。
跑技能里的脚本：工作目录就是库，照技能里的写法用相对路径（技能里写 <库> 的地方写 .），带空格的路径一律用双引号括起来、不用反斜杠转义；一条命令只跑一个脚本，不加 cd、不用绝对路径、Bash 里不用变量或 for 循环、不和别的命令用 && 串起来，改文件内容用 Edit/Write 不用 sed、perl、mv -n，否则会被拦下。脚本怎么用看技能里的写法或 --help，不读脚本源码。

## 整理笔记
- 工具: ${NOTE_TOOLS}, ${MOVE_TOOLS}, WebSearch, WebFetch

按 系统/技能/note-organizer/SKILL.md 整理收件箱（包括想法卡和 Q&A 里用户新写的回答）。处理过的笔记一篇不留在收件箱，空的、内容已经搬走的用 node ${P.cliScript} trash "<笔记>" "<笔记>" 移进 .trash/，不用 mv；没轮到的（一次最多 30 篇）、等「整理收件箱」答案的、10 分钟内还在改的留着。不处理 整理/待 AI/。链接、文章、PDF 按 note-organizer/SKILL.md 的「外部材料」处理，和在做项目有关的按 系统/技能/project/SKILL.md 的「收资料」处理。新存进 我的/资料 的短资料（不超过 30 页）接着按 系统/技能/note-organizer/references/knowledge.md 整理进 整理/32 知识，超过 30 页的只存原件，在整理收件箱的询问里问整理哪几章；用户上一轮答了「整理哪几章」的，只读那几章整理。参考文件用到才读，不要一开头全读；想法卡先列标题，要补原话的那张再打开。这批新素材里和某个流程台相关的，只读新素材的识别文字（node ${P.cliScript} texts），增量补进该流程台的 参考/偏好总结.md，相关的补进已有想法卡的「我的原话」。{参数}

## 整理知识
- 工具: ${NOTE_TOOLS}, ${MOVE_TOOLS}, ${KNOWLEDGE_BATCH_TOOL}, WebSearch, WebFetch

用户在自检里同意把这一组笔记和资料整理进 整理/32 知识，插件一批叫你一次：{参数}。先跑 node .lifesystem/cli.mjs knowledge-batch --folder "<参数里｜前面的文件夹>"，只整理它列出的这一批；它说「没有要整理的了」就直接结束，不读别的。照 系统/技能/note-organizer/references/knowledge.md 写（读一份写一份）；它说超过 30 页、留给自检的那几份不整理。

## 批改并出下一轮
- 工具: WebSearch, WebFetch, ${BUNDLED_SCRIPT_TOOLS}

先读询问文件 {参数} 的「原请求:」和本轮回答。原请求点名了文件或章节，就只读那些，另读 系统/技能/ask/SKILL.md 第 4 节「每一轮之后」。没有点名时按原请求找相应技能。愿景和项目规划的后续轮分别用 YYYY-MM-DD <领域>愿景 第N轮.md、YYYY-MM-DD 规划 第N轮.md。拆成项目用 YYYY-MM-DD <领域> 拆成项目 第N轮.md。N 从 2 起，接续目录和归档里的轮次，每轮新建一份，保留已有回答。
带「- 确认后:」的题先核对目标状态，已执行的改动不用重复；遇到在做名额满时出题问换下哪个。
处理完这一轮，按 系统/技能/ask/SKILL.md「每一轮之后」收尾（写新一轮时带上原请求；本轮文件由插件归档，不用移动）。
${VALIDATE_RULE}

## 补一轮愿景

按 系统/技能/ask/references/愿景追问.md 的「补一轮愿景」给这个领域出下一轮：{参数}。已确认且用户要改，按「已确认要改」；已答完第一轮固定题，按「第一轮答完」；只有草稿、没答过第一轮固定题，按「只有草稿」。写到 整理/12 愿景/询问/YYYY-MM-DD <领域>愿景 第N轮.md（N 从 2 起，接续已有轮次），属性 关于 链到 整理/12 愿景/<领域>，状态 待答，标题写成「<领域>愿景」。

## 拆成项目

这个领域的愿景已经确认：{参数}。先读 整理/12 愿景/ 里这个领域的文件，按 系统/技能/project/references/拆项目.md 出一轮拆项目询问（第一轮只问「想要一个具体成果，还是想把这件事留在生活里」），写到 整理/23 项目/询问/YYYY-MM-DD <领域> 拆成项目.md，属性 关于 链到 整理/12 愿景/<领域>，状态 待答，标题写成「拆成项目」。询问格式照 拆项目.md 的范例，不用读 ask 和 project 主文件。

## 规划项目
- 工具: WebSearch, WebFetch, ${BUNDLED_SCRIPT_TOOLS}

先读参数中的项目主文件和最新已答规划询问，依据其中的用户原话规划。按 系统/技能/project/SKILL.md「新建项目」第 3 步接着规划：{参数}
${VALIDATE_RULE}

## 重排逾期

按 系统/技能/project/references/重排逾期.md 处理这个项目逾期的行动（先砍范围，砍不了再给新日子）。只读那份参考、项目文件和项目 日志.md 最后 10 行，询问格式照那份参考里的范例，不用另读 ask 技能和各模块索引。{参数}

## 调整计划

用户在项目里记了补充或不满意的地方，要按这些调整计划：{参数}。只读项目文件、项目 日志.md 里最后一条「（AI）：调整计划」之后的用户行（没有这一条就读当前阶段开始以来的），和 系统/技能/project/SKILL.md「项目里记的事」「行动的标准」。每条按「项目里记的事」落到一处：只加减、改写当前阶段行动的直接改；要改阶段、终点或日期的，先在项目的 询问/YYYY-MM-DD 调整计划.md 出决定题（格式照 系统/技能/ask/SKILL.md「文件格式」），等用户答了再改。改完在 日志.md 追加一行「- YYYY-MM-DD（AI）：调整计划：<改了什么>」；没有要调整的也追加这一行，写「没有要调整的」。

## 规划下一阶段
- 工具: WebSearch, WebFetch, ${SEARCH_TOOL}

按 系统/技能/project/SKILL.md 规划下一阶段（当前阶段的行动已经全部打完勾）：{参数}

## 写下一步

给这个项目的当前阶段写具体行动。当前阶段 = 第一个没打 ✓ 的阶段；只读项目文件和 系统/技能/project/SKILL.md 的「行动的标准」，照它写 - [ ] 行动（可以带 📅 截止、⏳ 计划做），不用再查别的文件。项目：{参数}

## 挂开放问题
- 工具: ${CLI_TOOLS}

用户在方向页写了一段困扰，点了「交给 AI」；插件已经把原文原样记进当天日记：{参数}（日记文件#^块 id）。读这一块全文，按 系统/技能/ask/references/开放问题.md 的「从一段话挂上」办理。用户点这个按钮就是同意挂，不再问要不要挂。
${VALIDATE_RULE}

## 落地开放问题
- 工具: ${RENAME_TOOL}

用户已经选好去向，要把这个开放问题落地：{参数}（问题文件｜去向）。按 系统/技能/ask/references/开放问题.md 的「落地」办理，不再出题问去向。

## 合并开放问题

开放问题挂满 12 条了，用户想挂一条新的：{参数}（日记里那一条的引用，读它的原文；空着是要重新挂上一条已结束的）。按 系统/技能/ask/SKILL.md 的「开放问题」一节和 系统/技能/ask/references/开放问题.md，找出意思相近的开放问题，按 ask 技能格式在 整理/13 开放问题/询问/ 写一份提议题，写清保留哪条、并入哪条，以及给哪条新问题空出位置。文件属性写「状态: 待答」，「关于:」链接到拟保留的问题，「原请求:」记录合并请求、方案涉及的问题文件路径和拟挂新问题的日记引用。没有合适的合并对象时，写决定题请用户选择要结束哪一条或暂不挂新问题。
写完询问就停。用户在主页答完，插件会叫「批改并出下一轮」按原请求接着做。用户明确同意才按 系统/技能/ask/references/开放问题.md 的「待答确认后的合并」办理。

## 每周回顾
- 工具: ${BUNDLED_SCRIPT_TOOLS}

按 系统/技能/review/SKILL.md 做每周回顾：分轮出题写进 整理/41 复盘/询问/，每个周期一份周报，漏做的周期合并进这一次。要数据时一次跑 node ${P.cliScript} review --vault . --week <周期> --today <参数里的逻辑日> 拿全；只改周报文字的不跑。第 1 轮「原请求:」写明目标周（如 --week <周期>），批改时照跑同一周。{参数}

## 季度回顾
- 工具: ${BUNDLED_SCRIPT_TOOLS}

按 系统/技能/review/references/季度.md 做季度回顾，不用读 review 主文件。每个季度一份季报（整理/41 复盘/季度/YYYY-Qn.md），已有就接着改。要数据时一次跑 node ${P.cliScript} review --vault . --quarter <周期> --today <参数里的逻辑日> 拿全；只改季报文字的不跑。季度量表由插件先出、计分写进季报后再叫你出第 1 轮，你不出也不计。{参数}

## 自检
- 工具: ${CLI_TOOLS}, ${ARCHIVE_TOOL}

按 系统/技能/review/references/自检.md 做：先跑 node ${P.cliScript} lint --vault .，只读它列出的文件；每条问题一道题写进 整理/41 复盘/询问/<逻辑日> 自检.md（最多 8 题），自检记录整份覆盖写进 整理/41 复盘/自检.md，不直接改别的文件。{参数}

## 开始
- 工具: WebSearch, WebFetch, ${SEARCH_TOOL}, ${CLI_TOOLS}, ${SCALES_MAKE}

按 系统/技能/start/SKILL.md 办理：{参数}。第一个项目接着已归档的回答出下一轮，其余按「按需加深」做。

## 新建流程台
- 工具: ${CLI_TOOLS}

用户想给一件反复做的事开一个流程台，原话：{参数}
按 系统/技能/project/references/流程台.md「新建流程台」起草 整理/25 流程/<名>/流程.md（只写 ## 步骤 和 ## 清单，不写 ## 做法）；原话已说清为谁做、做成什么样、不要什么的，照那一节同时建 参考/设定.md 和技能。成品要不要在 Obsidian 里看、步骤说不全又会改变步骤的，按 系统/技能/ask/SKILL.md 在 整理/25 流程/询问/ 写一轮待答（属性加「原请求: 新建流程台：<原话>」），写完就停。
${VALIDATE_RULE}

## 导入
- 工具: ${IMPORT_TOOLS}, ${MOVE_TOOLS}, ${SEARCH_TOOL}

按 系统/技能/import/SKILL.md 导入。插件已经移好本批文件，批次路径为「{参数}」。只处理该批次：有清单时从未完成处继续；这一批是课表、课程大纲或排班表时照 import 第 0 步读课表参考；其余直接从第 2 步开始。收件箱中新放的文件留给下一批。

## 合并更新冲突

用户在主页设置的「版本」里点了「交给 AI 合并」。模板更新时这个文件用户改过、新版也改了同一处，插件保留了用户的版本，新版原文另存了一份（路径在参数里）。把新版的改动合进用户的文件：用户自己加的、改的内容原样保留，新版新增或改写的规则合进去；两边真矛盾的地方以用户的为准，不写冲突标记，在最后那句话里写明哪几处没合。\`索引.md\` 只合 \`<!-- 以下由脚本生成，不要手改 -->\` 上面的部分，下面不动。新版那份是空文件，表示新版删掉了这个文件：用户的文件原样保留，不删。新版那份只读，不改不删。{参数}

## 修格式
- 工具: ${CLI_TOOLS}

用户在主页 AI 面板点了「让 AI 修格式」：上一次 AI 动作写的这些文件没过格式检查，参数里是「路径（原因）」，用；分开。括号里就是 validate 报的原因，照原因逐个改好；要查规则时，${FORMAT_RULES}。只改属性和结构，不改正文意思，不碰 我的/。改完用一条命令自查：node ${P.cliScript} validate --vault . --files <路径1>,<路径2>（路径里有逗号就改用多个 --file），还有问题的在最后那句话里写明。{参数}
`;
