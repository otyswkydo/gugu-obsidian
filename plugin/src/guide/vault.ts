import { answerPath, appendAnswer } from "../qa";
// 原型 prototype/final/lifesystem-final.html（aff0f04）的一个月示例。
// 页面仍用正式的 Markdown 读写，所有文件仅存在于当前示例会话。
import { navBlock } from "../flow/navpage";
import { ARCHIVED, appendLines, parseFlow, START, transPath, type Transition } from "../flow/flowfile";
import { inquiryFiles } from "./inquiries";
import { capturePath, composeCapture } from "../modules/capture/capture";
import { resumeCard, skipQuestion } from "../modules/ideas/ideafile";
import { requestPath, requestText } from "../ai/requests";
import { appendLog, logPath } from "../modules/projects/logfile";
import { cadenceCol } from "../modules/routines/engine";
import { setInMonth } from "../modules/routines/records";
import { F, P } from "../paths";
import { addDays, weekday, mondayOf } from "../day";

export const DEMO_TODAY = "2026-11-21";

const checklistImage = `${P.attachments}/img-周末清单-20261121-103000.png`;
const checklistOcr = `${P.attachments}/img-周末清单-20261121-103000.txt`;
// 虚构的清单截图（64 × 36 PNG）及同名识别文字。示例会话将它们放进内存附件表。
export const demoAttachments = {
  [checklistImage]: "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAbElEQVR42u3YIQ6AMBAEwH6ThCegkHyBXyIqsCiCwaEqEE1pyyTrqiaXvaQXtj02nQAAAJB+uM6jqgAAfAkYpjlLTACgVcC4Lk/6AeRq9sui/3sCSgxgC9lCOgAAUB2g8LfGBAAA3EYBALoE3IU/dsk2GEI8AAAAAElFTkSuQmCC",
  [checklistOcr]: "5ZGo5pyr5riF5Y2VCjEuIOaVo+atpQoyLiDnnIvkuaYK",
};
const checklistEmbed = `![[${checklistImage}]]`;

const fm = (fields: Record<string, string | number>) =>
  `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join("\n")}\n---\n`;
const list = (items: readonly string[]) => items.map((item) => `- ${item}\n`).join("");
const day = (offset: number) => addDays(DEMO_TODAY, offset);
const dated = (date: string, items: string[]) => `- ${date} ${weekday(date)}：${items.join("、")}\n`;
const todo = (text: string, date = "", time = "", carry = 0) =>
  `- [ ] ${text}${date ? ` 📅 ${date}` : ""}${time ? ` ⏳ ${date} 🕐 ${time}` : ""}${carry ? ` ↻${carry}` : ""}\n`;

// 当前阶段最后一条行动带这一段的结束日（📅），和 project 技能「行动的标准」一致
function demoProjects() {
  return [
    {
      name: "期中复习", area: "学业职业", color: "orange", current: 1, due: "2026-12-10",
      why: "上次小测老丢步骤分，期中前把前五章过踏实。",
      outcome: ["前五章各一页重点", "限时做完一套往年卷", "错题全重做"],
      stages: [
        ["过一遍第 1–3 章", "2026-10-01", "2026-10-31", "12 小时：整理三章重点。", "前三章是基础。", "三章各有一页重点。"],
        ["刷第 4–5 章习题", "2026-11-01", "2026-11-30", "10 小时：刷两章题记错题。", "这两章占分最多。", "错题都写明原因。"],
        ["做往年卷", "2026-12-01", "2026-12-15", "6 小时：限时整卷模考。", "五章过完再限时。", "标出丢分章节。"],
        ["考前查漏", "2026-12-16", "2026-12-31", "4 小时：重做错题补重点。", "只补往年卷暴露的漏项。", "错题全对、重点页补齐。"],
      ],
      done: ["看完第 4 章讲义"],
      actions: [todo("做完第 4 章习题", DEMO_TODAY, "11:00-12:00"), todo("整理错题本", DEMO_TODAY, "21:00-22:00", 1), todo("做第 5 章习题", "2026-11-30")],
    },
    {
      name: "个人网站", area: "兴趣", color: "cyan", current: 1,
      why: "把做过的东西收在一个能发链接看的地方。",
      outcome: ["首页看懂我是谁、做过啥", "可点进至少一个项目页", "手机打开不歪"],
      stages: [
        ["定内容和结构", "2026-10-01", "2026-10-31", "4 小时：列首页和项目页清单。", "先定内容再动手。", "各有一份清单。"],
        ["搭首页", "2026-11-01", "2026-11-30", "8 小时：写首页文字并调排版。", "首页是主入口。", "桌面手机无横向滚动。"],
        ["写项目页", "2026-12-01", "2026-12-31", "6 小时：挑一个项目配图写做法。", "首页搭好才有入口。", "一个项目页可点开。"],
        ["上线", "2027-01-01", "2027-01-31", "3 小时：发布并测链接。", "内容齐了再发。", "公开网址链接都通。"],
      ],
      done: ["选定配色和字体"],
      // 当前阶段示范「常见弯路」和「出处」两行（project 技能 references/规划.md「查资料、排路线」）
      extra: { 1: "- 常见弯路：电脑正常但手机横向滚动，先在手机宽度下检查。\n- 出处：[MDN 响应式设计](https://developer.mozilla.org/zh-CN/docs/Learn_web_development/Core/CSS_layout/Responsive_Design)\n" } as Record<number, string>,
      actions: [todo("写完首页三段 〔大〕", DEMO_TODAY), todo("做手机版布局", "2026-11-30")],
    },
    {
      name: "暑期实习申请", color: "purple", current: 0, due: day(-1),
      why: "暑假找份实习，看看外面实际干活什么样。",
      outcome: ["简历改到能投", "投 5 个岗位并记进度", "练一次模拟面试"],
      stages: [
        ["准备材料", "2026-11-01", "2026-11-30", "8 小时：改简历、筛岗位、约模拟面试。", "材料备齐再投。", "简历第二版完、列 5 家公司。"],
        ["投递", "2026-12-01", "2026-12-31", "6 小时：微调简历并记投递日。", "集中投完方便跟进。", "投出 5 份并记录。"],
        ["面试", "2027-01-01", "2027-01-31", "5 小时：备常问题和例子。", "邀约较晚排在最后。", "每题备好具体例子。"],
      ],
      done: [],
      actions: [
        todo("改完简历第二版 〔大〕", day(-1)),
        `- [ ] 复印实习材料 ⏳ ${DEMO_TODAY} 🕐 15:20-16:00\n`,
        todo("列出 5 家想投的公司"),
        todo("约学长模拟面试", "2026-11-30"),
      ],
    },
  ];
}
const projectLogs: Record<string, [string, string][]> = {
  期中复习: [["2026-11-16", "第 4 章错 4 道，三道没看清条件。"], ["2026-11-19", "顺完第 3 章错题，周末收尾第 4 章。"]],
  个人网站: [["2026-11-08", "定好配色字体，搭出首页架子。"], ["2026-11-15", "写完两段，第三段卡住，手机排版待调。"]],
  暑期实习申请: [["2026-11-12", "挑了两个课设写进简历。"], ["2026-11-18", "初稿拼出，项目成果缺具体数字。"]],
};
const laterProjects = [
  { name: "报名统计软件课", area: "学业职业", status: "排队" },
  { name: "给博客换主题", area: "兴趣", status: "排队" },
  { name: "学会游泳", area: "健康", status: "想做" },
];
// history 从上周日排到周五；今天只看 done。「整理」放在第四行示范习惯折叠。
const habits = [
  { name: "散步", icon: "🚶", history: [0, 1, 1, 0, 1, 1] },
  { name: "阅读", icon: "📖", time: "21:30", history: [0, 1, 0, 1, 1, 1], done: true },
  { name: "伸展", icon: "🧘", time: "15:10-15:40", history: [0, 0, 1, 0, 1, 0] },
  { name: "整理", history: [0, 1, 1, 1, 0, 1] },
];
const reminders = [
  { name: "交水电费", interval: 30, last: "2026-10-21" },
  { name: "回看抽样错题", interval: 3, project: "期中复习", last: "2026-11-12" },
  { name: "换床单", interval: 7, last: "2026-11-14", slot: "排" },
  { name: "擦镜子", interval: 3, last: DEMO_TODAY },
  { name: "擦窗台", interval: 14, last: "2026-11-12" },
];

function scheduleFiles(): Record<string, string> {
  const projects = demoProjects();
  const files: Record<string, string> = {
    [F.todo]: fm({ 类型: "待办" }) + [
      todo("购买晚餐食材", DEMO_TODAY, "18:30-19:00"),
      todo("去驿站取快递", day(-1)) + "  - 带取件码。\n",
      todo("归还一本书", day(1)),
      `- [x] 清理邮箱 ✅ ${DEMO_TODAY}\n`,
      todo("预约体检"),
      todo("写明信片", DEMO_TODAY),
    ].join(""),
    [F.queue]: `${fm({ 类型: "排队" })}# 排队\n\n## 在做（3/3）\n${list(projects.map(p => p.name))}\n## 排队\n1. 报名统计软件课｜领域: 学业职业\n2. 给博客换主题｜领域: 兴趣\n`,
    [F.routineTable]: "# 提醒\n" +
      list(reminders.map(r => [r.name, cadenceCol(r), r.project, r.slot].filter(Boolean).join(" | "))) +
      "# 习惯\n" + list(habits.map(h => [h.name, 1, h.time, h.icon].filter(Boolean).join(" | "))),
  };
  for (const p of projects) {
    const projectFile = `${P.projects}/${p.name}/项目.md`;
    files[projectFile] = fm({ 类型: "项目", 状态: "在做", ...(p.area ? { 领域: `[${p.area}]` } : {}), 颜色: p.color, 开始: p.stages[0][1], ...(p.due ? { 截止: p.due } : {}) }) +
      `# ${p.name}\n\n## 为什么\n${p.why}\n\n## 做完的样子\n${list(p.outcome)}\n## 阶段\n` +
      p.stages.map(([name, from, to, estimate, why, pass], i) =>
        `### ${i + 1} · ${name}（${from} ～ ${to}）${i < p.current ? " ✓" : ""}\n预计 ${estimate}\n` +
        `- 为什么排这里：${why}\n- 做到什么算过：${pass}\n` + (p.extra?.[i] ?? "") +
        (i === p.current ? p.done.map(a => `- [x] ${a}\n`).join("") + p.actions.join("") : "")
      ).join("\n");
    let log: string | null = null;
    for (const [date, words] of projectLogs[p.name] ?? []) log = appendLog(log, date, words, projectFile);
    if (log) files[logPath(projectFile)] = log;
  }
  for (const { name, area, status } of laterProjects) {
    files[`${P.projects}/${name}/项目.md`] = fm({ 类型: "项目", 状态: status, 领域: area }) + `# ${name}\n`;
  }
  files[`${P.projects}/给博客换主题/项目.md`] += "\n## 为什么\n旧主题手机上看长文总要横向滑。\n" +
    "\n## 做完的样子\n- 手机看正文不横向滑，旧链接不断，可切回旧主题。\n" +
    "\n## 阶段\n### 1 · 试装主题（2026-11-22 ～ 2026-11-30）\n预计 2 小时：本地预览常用页面。\n" +
    "- 为什么排这里：先测手机排版再动线上。\n- 做到什么算过：手机预览无横向滚动。\n" +
    todo("在本地试装主题", "2026-11-30");
  files[`${P.projects}/整理旧车票/项目.md`] = fm({
    类型: "项目", 状态: "完成", 领域: "兴趣", 开始: "2026-09-12", 截止: "2026-11-18", 完成: "2026-11-15",
  }) + "# 整理旧车票\n\n## 做完的样子\n- 车票按年份装册并写一行注释。\n" +
    "\n## 阶段\n### 1 · 分类记录（2026-09-12 ～ 2026-11-15） ✓\n- [x] 按年份装册并补上注释 ✅ 2026-11-15\n";
  files[F.status] = "# 现状\n\n## 开始\n- [x] 第一个项目\n- [x] 导入旧材料\n- [x] 价值观问卷\n- [x] 愿景\n- [ ] 例行\n";
  files[`${P.importDir}/旧备忘录.md`] = "# 旧备忘录\n\n收拾阳台前先量靠墙宽度，免得花架买大。\n";
  const note = "统计学老师提了本抽样参考书，回头去图书馆查查";
  files[capturePath(DEMO_TODAY, "0900", note, path => path in files)] = composeCapture(note, []);
  const screenshotNote = "周末清单截图，明天只留两件事";
  files[capturePath(DEMO_TODAY, "1030", screenshotNote, path => path in files)] = composeCapture(screenshotNote, [checklistEmbed]);
  const blogNote = "河边那段路适合写进散步指南，周末挑三个发呆点";
  files[capturePath(DEMO_TODAY, "1040", blogNote, path => path in files)] = composeCapture(blogNote, [], "博客文章");
  files[requestPath(new Date(`${DEMO_TODAY}T10:45:00`), "重排逾期")] =
    requestText("重排逾期", `${P.projects}/暑期实习申请/项目.md`);
  const record = `${P.routines}/记录`;
  for (let i = 0; i < 7; i++) {
    const date = day(i - 6);
    const completed = habits.filter(h => i === 6 ? h.done : h.history[i]).map(h => h.name);
    if (completed.length) files[`${record}/2026-11.md`] = (files[`${record}/2026-11.md`] ?? "") + dated(date, completed);
  }
  for (const r of reminders) {
    const path = `${record}/${r.last.slice(0, 7)}.md`;
    files[path] = setInMonth(files[path] ?? null, r.name, r.last, true);
  }
  return files;
}

/** 一条线索：日期、几点、日记里的原话。原话在 我的/日记/ 里各有一条「困扰」 */
type DemoClue = readonly [date: string, hm: string, said: string];
interface DemoOpenQ {
  title: string;
  priority: "高" | "中" | "低";
  /** 第一条就是挂上时写的那段话 */
  clues: readonly DemoClue[];
  view?: string;
  viewDate?: string;
  fields?: Record<string, string>;
}
// 开放问题放长期的困惑、一直想提升的地方，问的是「怎么做」。挂上日期决定同优先级的先后（挂得早的在前）
const openQuestions: DemoOpenQ[] = [
  {
    title: "不确定自己想往哪走，怎么找到方向？", priority: "高",
    clues: [
      ["2026-03-12", "2140", "有些人好像很早就知道自己要做什么，我却一直不确定自己的方向。"],
      ["2026-07-08", "2315", "现在走的路到底对不对？要不要去试点新的东西？"],
      ["2026-11-12", "2205", "看到一个人，小时候就开始编程做软件，很早就靠它赚到钱了。"],
    ],
    viewDate: "2026-11-18",
    view: `## AI 的看法
- 已知：3 月、7 月、11 月各写过一次，两次提到很早就定下方向的人。
- 你的说法：「现在走的路到底对不对？要不要去试点新的东西？」
- 卡在哪（推测，依据 07-08、11-15）：一直在想该选哪条路，还没动手试过。
- 什么会改变这个判断：动手试过两三件事，还是说不出更想做哪件。
- 下一步：试一次：挑一件最近让你觉得麻烦的事，动手解决它。

## 继续思考
**Q：** 最近哪件事让你觉得麻烦，想过要是有个工具就好了？

**A：**
`,
  },
  {
    title: "一开口说英语就卡住，怎么练到敢说？", priority: "中",
    clues: [
      ["2026-04-19", "2230", "英文文章都看得懂，轮到自己说，脑子里先翻一遍中文，话题早过去了。"],
      ["2026-09-24", "2110", "英语角站了一小时，只说了名字和专业。"],
    ],
  },
  {
    title: "书看完就忘，怎么才能真的记住？", priority: "低", viewDate: "2026-11-20",
    clues: [
      ["2026-05-06", "2255", "同学问我上个月那本书讲了什么，我只答得上来「挺好看的」。"],
      ["2026-09-13", "2040", "这本看完没急着换下一本，先合上书，写了三句它到底在说什么。"],
      ["2026-11-19", "2120", "翻到九月写的那三句，整本书讲什么一下子都想起来了。"],
    ],
    fields: { 提议结束: "解开 · 疑问已经有答案了" },
    view: "## AI 的看法\n- 已知：9 月开始，看完先合上书写三句；两个月后翻到，还想得起整本书。\n- 下一步：试一次：下一本也先合上书写三句，再开新的。\n\n## 继续思考\n",
  },
  {
    title: "新鲜劲一过就放下，怎么把一件事做久？", priority: "中", viewDate: "2026-11-16",
    clues: [
      ["2026-02-08", "2300", "吉他买回来弹了三周，弦都生锈了。又是这样。"],
      ["2026-11-09", "2145", "画画的本子翻开，最后一页停在八月。每次都是刚入门就没了下文。"],
    ],
    fields: { 重新挂上: "2026-11-09" },
    view: "## AI 的看法\n- 重复出现：吉他（02-08）和画画（11-09）都停在刚入门的时候。\n- 卡在哪（推测，依据 02-08、11-09）：入门以后没有下一个想做成的小目标。\n- 下一步：试一次：从画画里挑一张想送人的，把它画完。\n\n## 继续思考\n**Q：** 画画停下来之前，最后画的那张是什么，画到哪一步？\n\n**A：**\n",
  },
];
/** 第一条开放问题已经答过一道题：回答存在我的问答里，也记成一条线索（和方向页里回答后写进库的样子一致） */
const demoQa = {
  date: "2026-11-15",
  question: "他是怎么做到的？",
  answer: "他先找到一个让人头疼的问题，再写软件去解决。真能解决，就有人愿意付费。",
};
const visions = [
  ["学业职业", "工作和学习有边界，不把晚上全耗光。", "已确认"],
  ["健康", "每周动一动，晚上留出歇着的时间。", "草稿"],
  ["关系", "和在意的人常联系，约好的事别放鸽子。", "已确认"],
  ["兴趣", "", ""],
];
// 愿景正文：每条「结论 + 原话链接 ｜把握｜日期」（整理/12 愿景/索引.md）
const NOTE = "我的/笔记/近况手记";
const visionBody: Record<string, string[]> = {
  学业职业: [
    `- 费脑子的事放上午，下午处理零碎活 [[${NOTE}#做事节奏|上午脑子最清楚，写长东西比下午顺多了]] ｜把握：高｜2026-11-08`,
    `- 动手前先圈出自己能拍板的部分 [[${NOTE}#在意的事|搭个人网站前先把能自己改的页面列出来]] ｜把握：中｜2026-11-08`,
  ],
  健康: [
    `- 下班先走两圈再开始晚上的事 [[${NOTE}#做事节奏|下班回家得先绕小区走两圈缓一缓]] ｜把握：中｜2026-11-14`,
    `- 考前那阵按点睡 [[${NOTE}#做事节奏|考前一周只要每天按点睡]] ｜把握：低｜2026-11-14`,
  ],
  关系: [
    `- 见朋友提前几天约，答应的事记日历 [[${NOTE}#在意的事|答应帮别人的事我会记进日历，好朋友得主动约]] ｜把握：高｜2026-11-10`,
    `- 改时间前先问会不会影响别人 [[${NOTE}#在意的事|临时改时间前会先问问会不会坑到别人]] ｜把握：中｜2026-11-10`,
  ],
};
const valueFindings = [
  ["自主", "周末喜欢自己定节奏", "高", "周六上午不排满，醒来再决定去哪"],
  ["自主", "动手前先看清哪些归自己定", "中", "搭网站前先列出能自己改的页面"],
  ["享乐", "喜欢慢慢吃顿热乎的来放松", "中"],
  ["成就", "划掉具体小步、看着东西成形更有干劲", "高"],
  ["安全", "做大决定前先盘算最坏情况，看重家里稳当", "高"],
  ["遵从", "答应人的事记进日历，不轻易失约", "中"],
  ["关爱", "会主动约在意的朋友", "高"],
  ["普世", "改计划和早起时会顾及身边人", "中"],
];

function directionFiles(): Record<string, string> {
  const files: Record<string, string> = {
    [F.preferences]: `# 偏好\n\n- 领域：${visions.map(([name]) => name).join("、")}\n`,
    [`${P.portrait}/笔记习惯.md`]: fm({ 类型: "笔记习惯", 截图识别: "本机", 不整理知识: `[${P.notes}]` }) + "# 笔记习惯\n\n## tag 清单\n" +
      "- `善与恶`：规矩、善良、怎样算好人。\n- `记忆`：记得、忘掉、回忆走样。\n" +
      "- `真实`：真相和假的快乐。\n- `意义`：没有结果的事值不值得做。\n- `人和关系`：独处、孤独、怎么和人相处。\n- `抽样设计`：抽样对象、范围和样本量。\n",
    [`${P.notes}/近况手记.md`]: "# 近况手记\n\n" +
      "## 在意的事\n周六上午留空，醒来再决定去哪。搭网站前先列自己能改的页面。慢慢喝碗热汤最放松。划掉小步骤很有干劲。家里变动先问大家，大决定前想最坏情况。答应的事记日历，好朋友要主动约。改时间和早起会顾及身边人。\n\n" +
      "## 做事节奏\n考前按点睡少犯低级错。上午写长文字比下午顺。下班先绕小区走两圈再做晚上的事。见朋友提前几天约靠谱。\n",
    [F.portrait]: fm({ 类型: "画像" }) + "# 画像\n\n## 第 1 层 · 特质\n" + list(["上午写长文字比下午顺 [[近况手记#做事节奏]] ｜把握：中｜2026-11-20"]) + "\n## 第 2 层 · 动机与目标\n\n### 价值观（施瓦茨）\n" +
      list(valueFindings.map(([value, finding, confidence, source]) => `〔${value}〕${finding} [[近况手记#在意的事]] ｜把握：${confidence}｜2026-10-20${source ? `｜依据：${source}` : ""}｜已看过：2026-10-22`)) + list([
        "自主：+1.50", "刺激：-0.50", "享乐：+0.50", "成就：+0.50", "权力：-1.50",
        "安全：+1.00", "遵从：-0.50", "传统：-1.00", "关爱：+0.50", "普世：-0.50",
      ].map(score => `${score}｜把握：中｜2026-11-18｜依据：TwIVI｜自译，无中文常模`)) +
      "\n## 第 3 层 · 人生故事\n- 遇到新变化时，习惯先挑一件自己能掌控的小事做起来 [[近况手记#在意的事]] ｜把握：低｜2026-11-20\n" +
      "\n## AI 怎么跟我打交道\n\n### 做事方式\n" + list([
        "考前一周按点睡，第二天做题少出错 [[近况手记#做事节奏]] ｜把握：中｜2026-11-20",
        "下班后需要缓一会儿再开始晚上的事 [[近况手记#做事节奏]] ｜把握：中｜2026-11-14｜已看过：2026-11-15",
      ]) + "\n## 待追问\n" + list([
        "到新环境时是不是习惯先观望再插话", "遇到计划被打乱时怎么让自己稳下来",
      ]),
  };
  const answered = appendAnswer(null, openQuestions[0].title, demoQa.question, demoQa.answer, demoQa.date);
  openQuestions.forEach(({ title, priority, clues, view, viewDate, fields }, n) => {
    const lines = clues.map(([date, hm, said]) => {
      files[`${P.diary}/${date.slice(0, 4)}/${date}.md`] = `困扰：${said} ^d${hm}\n`;
      return `**[[${date}#^d${hm}]]** ${date.slice(5)}\n> ${said}`;
    });
    if (n === 0) lines.push(answered.reference);
    files[`${P.openq}/${title}.md`] = fm({
      类型: "开放问题", 状态: "开放", 优先级: priority, 挂上: clues[0][0],
      ...(viewDate ? { 看法更新: viewDate } : {}), ...fields,
    }) +
      `## 原话\n> ${clues[0][2]}\n\n` + (view ?? "## 继续思考\n") + `\n## 线索\n${lines.join("\n\n")}\n`;
  });
  files[answerPath("开放问题", openQuestions[0].title)] = answered.text;
  for (const [title, state, reason, end] of [
    ["总想着多动，怎么才能每天都动一动？", "落地", "习惯「散步」", "2026-11-16"],
    ["跟爸妈总聊不到一起，怎么聊得下去？", "解开", "疑问已经有答案了", "2026-11-13"],
    ["想学的太多，怎么样样都学好？", "放下", "要优先顾别的事", "2026-11-09"],
  ]) {
    files[`${P.openq}/归档/${title}.md`] = fm({ 类型: "开放问题", 状态: state, 结束: end, [state === "落地" ? "去向" : "原因"]: reason }) + `# ${title}\n`;
  }
  for (const [name, summary, status] of visions) {
    if (status) files[`${P.vision}/${name}.md`] = fm({
      类型: "愿景", 领域: `[${name}]`, 状态: status, 摘要: summary,
    }) + `# ${name}\n\n${(visionBody[name] ?? []).join("\n")}\n`;
  }
  return files;
}

interface DemoCard {
  title: string;
  /** 我的想法 */
  summary: string;
  topics: string[];
  /** 日期、笔记名（AI 起的）、作品名（不是从作品写起的留空）、原话 */
  quotes: [date: string, name: string, work: string, said: string][];
  /** 还没答的题；asked 是加上的日期，不写就是三天前 */
  questions: string[];
  asked?: string;
  related: [title: string, reason: string][];
  /** 之前的一问一答 */
  before?: { question: string; answer: string; date: string };
}
// 想法放对事情的看法，常从一部作品写起，问的是「怎么看」
const RULES = "守规矩的人，就是好人吗", FORGET = "疼的记忆，要不要忘掉", FAKE = "知道是假的，快乐还算数吗",
  FUTILE = "明知没有结果，还值得做吗", ALONE = "一个人待着，就是孤独吗";
const SKIPPED = "人活着是为了什么？";
const thoughtCards: DemoCard[] = [
  {
    title: RULES, topics: ["善与恶"],
    summary: "规矩能拦住人做坏事，却不保证他看得见别人。真正让一个人变好的，常常是有人先把他当好人看。",
    quotes: [
      ["2026-03-15", "看书 悲惨世界的主教", "悲惨世界", "主教明知冉阿让偷了银器，还说是送给他的。改变他的不是十九年牢，是有人先把他当好人看。"],
      ["2026-07-19", "看书 罪与罚里没人抓他", "罪与罚", "还没有人来抓他，他已经把自己关起来了。"],
      ["2026-11-14", "看电影 小偷家族", "小偷家族", "他们偷东西，也捡回没人要的孩子。法律分得清对错，却说不清谁是好人。"],
    ],
    before: { question: "沙威一辈子守规矩，最后却活不下去。守规矩和善良，差在哪里？", answer: "守规矩是怕自己做错，善良是看见别人在疼。", date: "2026-11-18" },
    questions: ["如果善良要你破坏规矩，你会听哪一个？"],
    related: [[FUTILE, "一张不拿规矩判断好坏，一张不拿结果判断值不值，都在找别的尺子。"]],
  },
  {
    title: FORGET, topics: ["记忆"],
    summary: "最疼的和最舍不得的常常是同一段。记忆会骗人，也不好受，可删掉它，那时候的自己也跟着没了。",
    quotes: [
      ["2026-02-14", "看电影 美丽心灵的永恒阳光", "美丽心灵的永恒阳光", "他删记忆删到一半反悔了，拉着她到处躲。原来疼的和舍不得的，是同一段。"],
      ["2026-06-21", "看电影 记忆碎片里的纸条", "记忆碎片", "记不住新的事，就靠照片和纹身活着。可纸条是他自己写的，他也会骗自己。"],
      ["2026-10-18", "看电影 寻梦环游记", "寻梦环游记", "死了还能在那边唱歌，等到没有活人记得，才算真的不在了。忘掉一个人，比我想的重。"],
    ],
    questions: [
      "如果能只删掉疼、把那个人留下，剩下的还是同一段记忆吗？",
      "《记忆碎片》里的人挑了一个自己愿意信的版本。你有哪段往事，现在的说法也是挑过的？",
      "你说忘掉一个人比想的重。重的是对不起他，还是自己会少掉一块？",
    ],
    related: [[FAKE, "骗自己的纸条和假的牛排，都在问要不要拿真相去换好受。"]],
  },
  {
    title: FAKE, topics: ["真实", "意义"], asked: "2026-08-12",
    summary: "假的快乐，当下也是快乐。让人不甘心的是：这日子是我选的，还是别人替我排好的。",
    quotes: [
      ["2026-01-25", "看电影 楚门的世界", "楚门的世界", "岛上什么都不缺，他还是推开了那扇门。外面不一定更好，可他得自己去看。"],
      ["2026-08-09", "看电影 黑客帝国的牛排", "黑客帝国", "塞弗知道牛排是假的，照样吃得很香。想骂他，又有点懂他。"],
    ],
    questions: ["塞弗要求回去以后什么都不记得。如果可以选，你会要一段不知道真相的好日子吗？"],
    related: [[FORGET, "一个想删掉疼，一个想忘掉真相，都在问不知道会不会更好过。"], [ALONE, "楚门推门出去，梭罗搬到湖边，都想自己决定怎么过。"]],
  },
  {
    title: FUTILE, topics: ["意义"], asked: "2026-09-18",
    summary: "结果只算输赢。中间那段路是不是自己的，得另外算。",
    quotes: [
      ["2026-04-06", "看书 老人与海的鱼骨", "老人与海", "拖回来只剩一副鱼骨。照结果算他输了，可我合上书，一点也不觉得他输。"],
      ["2026-09-14", "看书 西西弗下山的时候", "西西弗神话", "加缪叫人想象西西弗是幸福的，我起先当成安慰话。后来想，石头滚下去以后，走下山那段路是他自己的。"],
    ],
    questions: ["如果老人到最后一条鱼也没钓到，你还会觉得他没输吗？", SKIPPED],
    related: [[RULES, "一张不拿结果判断值不值，一张不拿规矩判断好坏，都在找别的尺子。"]],
  },
  {
    title: ALONE, topics: ["人和关系"],
    summary: "孤独和身边有几个人关系不大。能自己选什么时候有人，一个人也自在；说不上话，人再多也冷清。",
    quotes: [
      ["2026-05-17", "看书 瓦尔登湖的三把椅子", "瓦尔登湖", "搬到湖边一个人住，屋里还摆着待客的椅子。他要的不是没有人，是自己说了算。"],
      ["2026-10-03", "一桌人里插不上话", "", "一桌人聊得正热闹，我一句也接不上，比自己在家还冷清。"],
    ],
    questions: ["有没有哪个人在旁边，你也还是觉得自己一个人待着？"],
    related: [[FAKE, "楚门推门出去，梭罗搬到湖边，都想自己决定怎么过。"]],
  },
];

const topicNotes = [
  ["外婆的相册", "记忆", "外婆的相册里有几张背面没写字。她说不出照片上是谁，只记得那天风很大。"],
  ["没拼完的船模", "意义", "船模拼了两年，搬家时桅杆断了，到底没拼完。可想起来的都是那些晚上，不是它没完工。"],
] as const;

const qa = (question: string, date: string) => `**Q：** ${question} <!--加于 ${date}-->\n\n**A：**\n\n`;
const relatedCard = (related: DemoCard["related"]) => `## 相关想法\n\n${list(related.map(([title, reason]) => `[[${title}]]：${reason}`))}`;
const quoted = (quotes: DemoCard["quotes"]) => quotes.map(([date, name, , said]) => `**[[${date} ${name}]]**\n> ${said}\n\n`).join("");

function ideaFiles(): Record<string, string> {
  const files: Record<string, string> = {
    [`${P.works}/朝南的小屋.md`]: fm({ 类型: "书", 状态: "在看" }) +
      "# 朝南的小屋\n\n## 2026-10-02\n开头写得慢吞吞的，差点弃了，看到第三章讲搬家那段突然看进去了。\n\n> 屋子小不要紧，下午三点有太阳照到桌角就行。\n> 第 2 章，第 14 页\n\n## 2026-11-20\n回头翻了翻前面，作者其实啥大道理也没讲，全是过日子的小事。\n",
    [`${P.works}/雨夜车站.md`]: fm({ 类型: "电影", 状态: "想看" }) + "# 雨夜车站\n",
    [`${P.ideas}/摘抄/周末清单.md`]: fm({ tags: "[意义]" }) +
      `${checklistEmbed}\n\n图注：清单上只剩两件。没写进去的那些，好像也没有真的想做。\n`,
  };
  for (const [name, type, rating, date, reflection] of [
    ["海边理发店", "剧", 4, day(-3), "总共才六集，每集聊一个来剪头的人，节奏慢但看着不困，下饭刚好。"],
    ["纸船漂流记", "游戏", 3, day(-15), ""],
    ["城市声音播客第12期", "其他", 0, day(-27), ""],
  ] as const) {
    files[`${P.works}/${name}.md`] = fm({ 类型: type, 状态: "看完", 日期: date, ...(rating ? { 评分: rating } : {}) }) +
      `# ${name}\n` + (reflection ? `\n## ${date}\n${reflection}\n` : "");
  }
  for (const [title, topic, text] of topicNotes) {
    files[`${P.notes}/${title}.md`] = fm({ tags: `[${topic}]` }) + `# ${title}\n\n${text}\n`;
    const cards = thoughtCards.filter(card => card.topics.some(tag => tag === topic));
    const question = cards.flatMap(card => card.questions)[0];
    files[`${P.topics}/${topic}.md`] = fm({ 类型: "主题", 摘要: `${topic}：相关的想法和笔记` }) +
      `# ${topic}\n\n${cards[0].summary}\n` +
      (question ? `\n## 还没想完的\n${list([question])}` : "") +
      "\n<!-- 以下由脚本生成，不要手改 -->\n" +
      `\n## 想法\n${list(cards.map(({ title }) => `[[${P.cards}/${title}|${title}]]`))}` +
      `\n## 笔记\n- [[${P.notes}/${title}|${title}]]\n`;
  }
  for (const card of thoughtCards) {
    let text = fm({ 类型: "想法卡", tags: `[${card.topics.join(", ")}]` }) +
      `# ${card.title}\n\n## 我的想法\n\n${card.summary}\n\n## 我的原话\n\n${quoted(card.quotes)}`;
    if (card.before) {
      const entry = appendAnswer(null, card.title, card.before.question, card.before.answer, card.before.date);
      files[answerPath("想法卡", card.title)] = entry.text;
      text += `${entry.reference}\n\n`;
    }
    text += "## 继续思考\n\n" + card.questions.map(question => qa(question, card.asked ?? day(-3))).join("") + relatedCard(card.related);
    // 这张停了 8 周又点过「继续」，还跳过了一道太大的题
    if (card.title === FUTILE) text = skipQuestion(resumeCard(text, day(-2)), SKIPPED, day(-1));
    files[`${P.cards}/${card.title}.md`] = text;
    for (const [date, name, work, said] of card.quotes) {
      files[`${P.ideas}/感想/${date} ${name}.md`] = fm({ tags: `[${card.topics.join(", ")}]`, ...(work ? { 来源: `"[[${work}]]"` } : {}) }) + `${said}\n`;
      if (work) files[`${P.works}/${work}.md`] = fm({ 类型: name.startsWith("看电影") ? "电影" : "书", 状态: "看完", 日期: date, 评分: work === "黑客帝国" ? 4 : 5 }) + `# ${work}\n`;
    }
  }
  files[`${P.ideas}/没说假话，算不算说谎.md`] = "朋友问我剪得怎么样，我说「挺特别的」。一个字都没骗他，可我知道他听成了什么。\n";
  return files;
}

function learningFiles(): Record<string, string> {
  const notes = `${P.notes}/统计学/抽样练习`;
  const siteLog = logPath(`${P.projects}/个人网站/项目.md`).slice(0, -3);
  const source = `${P.materials}/项目/统计学/抽样讲义`;
  return {
    [`${notes}.md`]: "# 抽样练习\n\n11 月 6 日：做了 3 道抽样题，第一题没检查抽样框直接算了样本量，漏掉一大批人，重做了一遍。\n",
    [`${source}.md`]: "# 抽样\n\n抽样框列出可以被抽到的单位。抽样框漏掉的单位，增加样本量也不会让它们被抽到。\n目标群体是想了解的所有单位；样本量是实际抽到的单位数。\n",
    [`${P.knowledge}/抽样框.md`]: fm({ 类型: "知识", tags: "[抽样设计]", 摘要: "抽样框是能被抽到的全部单位名单，漏掉谁，谁就没有机会进样本。", 更新: "2026-11-06" }) +
      `# 抽样框\n\n## 要点\n- 抽样框决定哪些单位有机会被抽到。（[[${source}]]）\n- 先查抽样框有没有覆盖目标群体，再定样本量。（[[${source}]]）\n\n` +
      "## 例子\n用电话簿调查全市居民，没装座机的人不在框里。（[[" + source + "]]）\n\n## 相关\n- [[覆盖偏差]]：抽样框漏人造成的偏差。\n- [[目标群体]]：核对名单时参照的范围。\n- [[样本量]]：加大样本量补不齐名单。\n",
    [`${P.knowledge}/覆盖偏差.md`]: fm({ 类型: "知识", tags: "[抽样设计]", 摘要: "抽样框和目标群体对不上，样本就会固定缺掉一部分人。", 更新: "2026-11-06" }) +
      `# 覆盖偏差\n\n## 要点\n- 框里漏掉的人，样本量再大也抽不到。（[[${source}]]）\n\n## 相关\n- [[抽样框]]：偏差的来源。\n`,
    [`${P.knowledge}/目标群体.md`]: fm({ 类型: "知识", tags: "[抽样设计]", 摘要: "调查想了解的所有单位。", 更新: "2026-11-07" }) +
      `# 目标群体\n\n## 要点\n- 先界定想了解的对象，再找覆盖它的名单。（[[${source}]]）\n`,
    [`${P.knowledge}/样本量.md`]: fm({ 类型: "知识", tags: "[抽样设计]", 摘要: "实际抽到的单位数。", 更新: "2026-11-07" }) +
      `# 样本量\n\n## 要点\n- 样本量只统计实际抽到的单位。（[[${source}]]）\n` +
      "\n## 待核实\n- 小组讨论对无回应单位算不算进样本量有两种说法，等上课问老师。\n",
    [`${P.experience}/2026-11 个人网站首页.md`]: fm({
      类型: "经历", 时间: "2026-11-08 至今", 组织: "个人项目", 角色: "撰写和设计", 领域: "兴趣",
      来源: JSON.stringify(`[[${siteLog}]]`), 技能: "[内容设计]", 摘要: "搭好首页架子，写完两段草稿。",
    }) + "# 个人网站首页\n\n## 情境与职责\n独立搭一个放自己作品的个人网站。\n\n" +
      "## 关键成果\n### 搭首页\n- 情境与目标：让点进来的人一眼看懂首页有什么。\n- 本人行动：先搭架子，再分段写内容。\n" +
      `- 结果：写完两段草稿（[[${siteLog}]] 的 11 月 15 日记录）。\n- 证据：[[${siteLog}]]\n\n` +
      "## 失败与取舍\n先写完桌面版文字，手机排版留到下一轮调。\n\n## 学到什么\n先定结构再填字，返工少很多。\n" +
      `\n## 证明材料\n- [[${siteLog}]]\n`,
    [`${P.experience}/2026-11 统计课抽样练习.md`]: fm({
      类型: "经历", 时间: "2026-11", 组织: "统计学导论课", 角色: "学生", 领域: "学业职业",
      来源: JSON.stringify(`[[${notes}]]`), 技能: "[抽样设计]", 摘要: "完成 3 道抽样练习，找出抽样框漏项",
    }) + "# 统计课抽样练习\n\n## 情境与职责\n课堂作业，独立完成，给不同调查对象设计抽样方案。\n\n" +
      "## 关键成果\n### 完成 3 道抽样练习，找出电话簿抽样框的漏项\n" +
      "- 情境与目标：每道题要说明抽样框覆盖了哪些人。\n" +
      "- 本人行动：先列目标群体，再逐项对照抽样框，标出漏掉的人。\n" +
      `- 结果：完成 3 道练习（[[${notes}]] 的 11 月 6 日记录）。\n` +
      `- 证据：[[${notes}]]\n\n` +
      "## 失败与取舍\n第一题直接算了样本量，后来发现抽样框漏人，重做了一遍。\n\n" +
      "## 学到什么\n选抽样方法前，先查清名单里漏了谁。\n\n" +
      `## 证明材料\n- [[${notes}]]\n`,
  };
}

interface DemoFlowCard {
  title: string;
  step: number;
  days?: number;
  summary?: string;
  course?: string;
  due?: string;
  words?: number;
  assessment?: "模糊" | "可做" | "搁置";
  /** 已归档（放进 归档/，流转记「→ 归档」） */
  archived?: boolean;
  recorded?: string;
  /** 大事：导航页写 项目: 关联到这个项目 */
  project?: string;
  /** 归档后每周回顾写的 复盘: */
  review?: string;
}
function demoFlows(): { name: string; beat?: number; skill?: string; buffer?: number; steps: string[]; cards: DemoFlowCard[] }[] {
  return [
    { name: "课程论文", beat: 14, skill: "course-paper-writing", buffer: 3, steps: ["选题", "读文献", "列提纲", "写初稿", "改稿", "提交"], cards: [
      { title: "城市通勤与时间感", step: 0, days: 2, assessment: "可做", summary: "比较地铁、公交、骑车的时间感，先列访谈题。", course: "课程 A", due: "2026-12-05", words: 3000 },
      { title: "算法偏见的三种来源", step: 0, days: 5, assessment: "模糊", summary: "三条线太大，只留一个切口。", course: "课程 B", due: "2026-12-12", words: 4000 },
      { title: "睡眠与注意力研究综述", step: 0, days: 12, assessment: "搁置", summary: "暂放，期末再说。", course: "课程 D", due: "2027-01-08", words: 3500 },
      { title: "推荐系统的反馈回路", step: 1, days: 8, summary: "缺实证数据，换检索词重搜。", course: "课程 B", due: "2026-12-12", words: 4000 },
      { title: "知识共享的激励机制", step: 2, days: 3, summary: "提纲缺第二部分案例。", course: "课程 D", due: "2026-12-15", words: 3000 },
      { title: "数据标注中的偏差", step: 3, days: 9, summary: "引言和第一部分完成，第二部分卡住。", course: "课程 B", due: "2026-12-01", words: 4000 },
      { title: "远程办公与时间管理", step: 4, days: 2, summary: "按批注重改第三节和结论。", course: "课程 A", due: "2026-11-26", words: 3000 },
      { title: "在线学习中的自我调节", step: 5, summary: "已提交等出分。", course: "课程 B", words: 3500, recorded: "2026-11-18" },
      { title: "城市绿地可达性分析", step: 5, summary: "已出成绩。", course: "课程 A", words: 3000, archived: true, recorded: "2026-10-30", review: "2026-11-09" },
      { title: "校园垃圾分类的行为研究", step: 5, summary: "已出成绩。", course: "课程 C", words: 2800, archived: true, recorded: "2026-10-16" },
    ] },
    { name: "博客文章", steps: ["选题", "写稿", "改稿", "发布"], cards: [
      { title: "周末爬山随记", step: 0, days: 2, summary: "记路线和走岔路的事。" },
      { title: "我记笔记的几个土办法", step: 1, days: 3, summary: "挑两三个顺手例子短写。" },
      { title: "城市散步指南", step: 2, days: 1, project: "个人网站", summary: "文字顺完，差两张照片。" },
      { title: "阳台养绿植踩过的坑", step: 3, days: 0, summary: "校对完挑空发。" },
      { title: "年度总结怎么写不流水账", step: 3, summary: "已发。", archived: true, recorded: day(-7) },
    ] },
  ];
}

export const DEMO_FLOW_NAMES = ["课程论文", "博客文章"];

function flowFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const f of demoFlows()) {
    const dir = `${P.flows}/${f.name}`;
    const text = fm({ 类型: "流程", ...(f.beat ? { 节拍: f.beat } : {}), ...(f.skill ? { 技能: f.skill } : {}) }) +
      `# ${f.name}\n\n## 步骤\n${list(f.steps.map((s, i) => (i === 0 && f.buffer ? `${s} | 缓冲: ${f.buffer}` : s)))}`;
    files[`${dir}/流程.md`] = text;
    // 流程台的技能：指南「⋯ → 技能」会打开它，示例库里也要有一份
    if (f.skill) files[`${P.skills}/${f.skill}/SKILL.md`] = `---\nname: ${f.skill}\ndescription: 做「${f.name}」流程台里的卡时使用：选题、读文献、列提纲、写初稿、改稿。\n---\n# ${f.name}写作\n\n流程见 \`整理/25 流程/${f.name}/流程.md\`。\n\n## 读文献\n- 每篇读完在导航页 ## 记录 写一句它支持或反对哪个论点。\n\n## 经验\n- 2026-11-02（读文献）：先读一篇综述再挑单篇，少走回头路。（来自 远程办公与时间管理）\n- 2026-11-09（列提纲）：提纲先写结论句，再往回补论据。（来自 知识共享的激励机制）\n`;
    const flow = parseFlow(text, f.name)!;
    const transitions: Transition[] = [];
    // 有选题池的流程从池子后一步算起（池子里的卡不进流转）。读文献通常最久。
    const firstStep = f.buffer ? 1 : 0;
    for (const card of f.cards) {
      const { title } = card;
      const step = f.steps[card.step];
      const cardDir = `${dir}/${card.archived ? "归档/" : ""}${title}`;
      const when = card.recorded ?? day(-(card.days ?? 0));
      const topic = card.assessment;
      files[`${cardDir}/${title}.md`] = fm({
        流程: `"[[${f.name}]]"`, 步骤: step, 日期: when,
        ...(topic ? { 评估: topic } : {}),
        ...(card.project ? { 项目: `"[[${card.project}]]"` } : {}),
        ...(card.review ? { 复盘: card.review } : {}),
        ...(card.course ? { 课程: card.course } : {}),
        ...(card.due ? { 截止: card.due } : {}),
        ...(card.words ? { 字数: card.words } : {}),
        ...(card.summary ? { 摘要: card.summary } : {}),
      }) + `# ${title}\n\n` + navBlock(flow, cardDir, title, step, card.project ?? null, { hasSetting: false }, topic ?? "") + "\n\n## 素材\n" +
        (card.summary ? `${card.summary}\n` : "") + "\n## 记录\n" + (card.summary && card.step >= firstStep ? `- ${when}（${step}）：${card.summary}\n` : "");
      if (card.step < firstStep) continue;
      let date = when;
      for (let i = card.step; i >= firstStep; i--) {
        const from = i === firstStep ? START : f.steps[i - 1];
        transitions.push({ date, card: title, from, to: f.steps[i] });
        if (i > firstStep) date = addDays(date, from === "读文献" ? -10 : from === "写初稿" ? -5 : -2);
      }
      if (card.archived) transitions.push({ date: when, card: title, from: step, to: ARCHIVED });
    }
    files[transPath(f.name)] = appendLines(null, f.name, transitions.sort((a, b) => a.date.localeCompare(b.date)));
  }
  return files;
}

function checkinFiles(): Record<string, string> {
  const byDate = new Map<string, number>();
  // 最近 8 周折线从整数签到计算；把原型的一位小数周均值还原成一组合法日签到（含 9 月 W39）。
  const moodDays = [[3, 3, 3, 3, 3], [3, 3, 3, 3, 4], [3, 3, 3, 4, 4], [], [2, 2, 2, 3, 3, 2], [3, 4, 4], [2, 2, 3, 3, 3], [4, 4, 4, 4, 4]];
  for (const [i, moods] of moodDays.entries()) {
    const monday = mondayOf(`2026-W${39 + i}`);
    for (const [offset, mood] of moods.entries()) byDate.set(addDays(monday, offset), mood);
  }
  // 最近 7 天（今天留空供试签到）
  const recentMoods = [3, 4, 0, 5, 2, 4, 0];
  for (let i = 0; i < recentMoods.length; i++) {
    if (recentMoods[i]) byDate.set(day(i - 6), recentMoods[i]);
  }
  const files: Record<string, string> = {};
  for (const date of [...byDate.keys()].sort()) {
    const path = `${P.checkin}/${date.slice(0, 7)}.md`;
    files[path] = (files[path] ?? fm({ 类型: "签到" })) + dated(date, [`心情 ${byDate.get(date)!}`]);
  }
  return files;
}

function reviewFiles(): Record<string, string> {
  const files: Record<string, string> = {
    [`${P.review}/自检.md`]: "2026-10-20\n没发现问题\n",
    [`${P.review}/系统总结.md`]: "# 系统总结\n\n## 现状\n个人网站首页写了两段，统计学第 3 章复习完了。\n" +
      "\n## 下一步\n先把首页第三段补完，再调手机排版。\n\n## 反馈\n- 2026-11-15：下午老被打断，写东西挪到上午。\n",
  };
  const site = `${P.projects}/个人网站/项目`;
  const study = `${P.projects}/期中复习/项目`;
  const job = `${P.projects}/暑期实习申请/项目`;
  const empty = "\n## 计划和实际\n\n## 学到一条\n\n## 调整\n\n## 下周最重要的 3 件\n";
  const draft = "\n## 计划和实际\n" + list([
    `[[${site}]]：打算 定好首页要放什么 → 实际 只列了提纲`,
  ]) + "\n## 学到一条\n- 一次只盯一块写，比一上来想整页容易动笔。\n" +
    "\n## 调整\n- 开始：每次开写前先定好今天只写哪一段。\n\n## 下周最重要的 3 件\n- 写完首页自我介绍\n";
  const latest = "\n## 计划和实际\n" + list([
    `[[${site}]]：打算 写首页结构 → 实际 完成两段草稿`,
    `[[${study}]]：打算 复习第 3、4 章 → 实际 完成第 3 章`,
    `[[${job}]]：打算 写完简历初稿 → 实际 挑出两个课设写了进去`,
  ]) + "\n## 学到一条\n- 先列提纲再动笔，写得快不少。\n\n## 调整\n" + list([
    "开始：写作挪到上午（下午总被会议打断）",
    "停止：周末不排学习（连着两周周末都没做成）",
    "放下：整理旧照片（减负）",
    "交给别人：订周末聚餐（减负）",
    "继续：每晚列明天三件（这周照清单做完了 4/5 天）",
  ]) + "\n## 下周最重要的 3 件\n" + list([
    `写完首页三段 · [[${site}]]`,
    `做完第 4 章习题 · [[${study}]]`,
    `预约体检 · [[${F.todo.slice(0, -3)}]]`,
  ]);
  for (const i of [38, 45, 46]) {
    const week = `2026-W${i}`;
    const date = addDays(mondayOf(week), 6);
    const path = `${P.review}/周报/${week}.md`;
    files[path] = fm({
      类型: "周报", 周: week, 状态: i === 38 ? "草稿" : "已确认", 日期: date,
      ...(i === 38 ? { 摘要: "首页只列了提纲，下周一次只写一块。" } : {}),
      ...(i === 46 ? { 摘要: "写了首页草稿，复习完第 3 章。" } : {}),
    }) + `# ${week}\n` + (i === 38 ? draft : i === 46 ? latest : empty) + "\n## 周末进度\n" +
      (i >= 45 ? list(i === 46 ? [`[[${site}]]：33`, `[[${study}]]：42`, `[[${job}]]：0`] : [`[[${site}]]：25`, `[[${study}]]：34`, `[[${job}]]：0`]) : "");
  }
  files[`${P.review}/季度/2026-Q3.md`] = fm({ 类型: "季报", 季度: "2026-Q3", 日期: "2026-09-30", 状态: "已确认" }) + "# 2026-Q3\n";
  files[`${P.review}/季度/2026-Q4.md`] = fm({ 类型: "季报", 季度: "2026-Q4", 日期: DEMO_TODAY, 状态: "草稿" }) +
    "# 2026-Q4\n\n## 本季盘点\n- 首页草稿写了两段，给复习固定留出了时间。\n" +
    "\n## 开放问题\n- 「跟爸妈总聊不到一起，怎么聊得下去？」已解开。\n" +
    "\n## 舒适与生长\n- 舒适：下班先出门走十分钟再回家。\n- 生长：做抽样题会先查抽样框漏没漏人了。\n" +
    "\n## 减负阈值\n- 不调。\n";
  files[`${P.review}/季度/2026-Q3.md`] += "\n## 状态量表\n" +
    "- 心理繁荣量表（FS）：42 / 56｜把握：中｜自译，无中文常模\n" +
    "- 偏低的题：「我的人际关系能给我支持，也让我感到满足」4 / 7\n" +
    "\n## 本季盘点\n- 连着几周周末都没排满。\n- 给个人网站列了三块内容。\n" +
    "\n## 开放问题\n- 本季没有新挂或结束的问题。\n\n## 舒适与生长\n- 「周六上午谁也不约，睡醒再想去哪，太舒服了。」\n" +
    "- 「复习拆成一次能做完的一小段，没那么拖延了。」\n\n## 减负阈值\n- 不调。\n";
  return files;
}

let monthFilesCache: Record<string, string> | null = null;

/** 每次进指南都拿一份新文件表（首次打开指南/示例库时才构建）。 */
export function demoFiles(): Record<string, string> {
  monthFilesCache ??= {
    ...inquiryFiles(), ...scheduleFiles(), ...checkinFiles(), ...reviewFiles(),
    ...directionFiles(), ...ideaFiles(), ...learningFiles(), ...flowFiles(),
  };
  return { ...monthFilesCache };
}
