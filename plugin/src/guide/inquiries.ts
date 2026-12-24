// 最终原型 reviewRounds 的内容，写成正式询问格式。
import { F, P } from "../paths";
import { finishRound } from "../modules/ask/askfile";
import { visionAskText } from "../modules/direction/visionAsk";

interface ExampleQuestion {
  prompt: string;
  options?: string[];
  type?: "事实题" | "决定题" | "提议题";
  context?: string[];
  why: string;
  hint?: string;
  recommend?: number;
  /** 确认后：选项字母 → 插件执行的改动 */
  confirm?: Record<string, string>;
  answer?: string;
}

function questionText(q: ExampleQuestion, index: number): string {
  const key = (i: number) => String.fromCharCode(65 + i);
  return [
    `## Q${index + 1}`,
    `- 题型: ${q.type ?? (q.options ? "决定题" : "事实题")}`,
    ...(q.context?.length ? ["- 材料:", ...q.context.map((line) => `  > ${line}`)] : []),
    `- 题目: ${q.prompt}`,
    `- 为什么问: ${q.why}`,
    ...(q.hint ? [`- 提示: ${q.hint}`] : []),
    ...(q.options ? ["- 选项:", ...q.options.map((option, i) => `  - ${key(i)}: ${option}`)] : []),
    ...(q.recommend !== undefined ? [`- 推荐: ${key(q.recommend)}（${q.why}）`] : []),
    ...(q.confirm ? ["- 确认后:", ...Object.entries(q.confirm).map(([k, op]) => `  - ${k}: ${op}`)] : []),
    `- 回答: ${q.answer ?? ""}`,
  ].join("\n");
}

function inquiry(title: string, questions: ExampleQuestion[], request?: string): string {
  return [
    "---", "类型: 询问", "状态: 待答", ...(request ? [`原请求: ${request}`] : []), "---",
    `# ${title}`, "", questions.map(questionText).join("\n\n"), "",
  ].join("\n");
}

const DEMO_REVIEW_ROUNDS = {
  每周回顾: `${P.review}/询问/2026-W47 每周回顾 第1轮.md`,
  季度回顾: `${P.review}/询问/2026-Q4 季度回顾 第1轮.md`,
  自检: `${P.review}/询问/2026-11-21 自检.md`,
};

// 摸底不出测题（#153）：用事实题问客观结果，放在项目的 询问/ 里
const pendingStudy = `${P.projects}/期中复习/询问/2026-11-21 期中复习摸底.md`;
const answeredStudy = `${P.projects}/期中复习/询问/2026-11-06 抽样练习回顾.md`;
const proposalOptions = ["同意", "不同意", "改成……"];

let examplesCache: Record<string, string> | null = null;

function getExamples(): Record<string, string> {
  if (examplesCache) return examplesCache;
  examplesCache = {
    // 和 review 技能第 1 轮一致：只问从没做过的例行、日志简短的项目、逾期、反馈、按行为提议、插件附的开放问题确认题
    [DEMO_REVIEW_ROUNDS.每周回顾]: inquiry("每周回顾 · 第 1 轮", [
      { prompt: "「每周跑一次步」这两周一次都没做，删掉还是把间隔改长？", options: ["删掉", "间隔改成 14 天", "保留"], type: "决定题", why: "一直没做的例行会老挂在今天页", recommend: 1, answer: "B" },
      { prompt: "这周「暑期实习申请」实际推进到哪了？", why: "补一句进展记进日志", answer: "项目经历改了一遍，数字还差一处核对。" },
      { prompt: "「改完简历第二版」逾期了，怎么处理？", options: ["保留", "放下", "交给别人", "降成提醒"], why: "下周还有 2 个空档，放得下", recommend: 0 },
      { prompt: "这周用系统有什么别扭或想要的？", why: "记进系统总结「反馈」" },
      { prompt: "最近三周每个周日都手写「周末清单」，要写成一个流程吗？", type: "提议题", options: proposalOptions, why: "同一件事已做 3 次", recommend: 0 },
      { prompt: "开放问题「书看完就忘，怎么才能真的记住？」：AI 提议「解开」（合上书先写三句，两个月后还想得起来）。同意吗？",
        options: ["同意", "还不想结束", "原因不对，写在下面"], type: "决定题", why: "AI 提议结束这个问题", recommend: 0,
        confirm: { A: `开放问题 ${P.openq}/书看完就忘，怎么才能真的记住？.md 解开` } },
      { prompt: "开放问题「不确定自己想往哪走，怎么找到方向？」的看法更新了。卡在：一直在想该选哪条路，还没动手试过。对吗？", options: ["对", "不对，写在下面", "部分对，写在下面"], type: "决定题", why: "这个开放问题的看法这周更新了", recommend: 0 },
    ]),
    // 还没聊过的「兴趣」点过「聊聊」：插件写的第一轮固定题（direction/visionAsk.ts）
    [`${P.vision}/询问/2026-11-21 兴趣愿景.md`]: visionAskText("兴趣"),
    [pendingStudy]: inquiry("期中复习摸底", [
      { prompt: "最近一次统计学小测或作业拿了多少分？", why: "按分数定先补哪章", hint: "例如：第 2 次小测 72 / 100" },
      { prompt: "第 3、4 章习题做过吗？", options: ["都做过", "做过一部分", "还没做"], type: "事实题", why: "决定刷新题还是看错题" },
      { prompt: "期中前每周能给复习留多少小时？", options: ["差不多 6 小时"], why: "按前两周日志估的", hint: "不对就写多了或少了几小时", recommend: 0 },
    ]),
    [answeredStudy]: finishRound(inquiry("抽样练习回顾", [
      { prompt: "今天做了几道抽样练习？", why: "更新练习记录", answer: "做了 3 道，第一题忘看抽样框漏人了。" },
      { prompt: "下次复习先做什么？", options: ["补抽样框", "复习均值"], why: "有 1 道题漏看抽样框", recommend: 0, answer: "A" },
      { prompt: "3 道题里 1 道漏看抽样框。要在检查清单里加「先查覆盖范围」吗？",
        type: "提议题", options: proposalOptions, why: "防下次再漏", recommend: 0, answer: "A" },
    ]))!,
    [`${P.aiRequests}/询问/2026-11-21 整理收件箱.md`]: inquiry("整理收件箱", [
      { prompt: "这一条放到哪里？", options: ["日记", "想法", "作品", "课程论文", "博客文章"], context: ["昨天 22:14", "组会临时取消，白熬一晚做 PPT。"], why: "当天困扰，像日记", recommend: 0 },
      { prompt: "这一条放到哪里？", options: ["日记", "想法", "作品", "课程论文", "博客文章"], context: ["前天 16:40", "学校后门那家咖啡馆下午三点斜着照进来的光特别好，拍博客封面合适。"], why: "像是给博客找的素材", recommend: 4 },
      { prompt: "这一条放到哪里？", options: ["日记", "想法", "作品", "课程论文", "博客文章"], context: ["今天 00:32", "刚看完《雨夜车站》，结尾挺温和。"], why: "作品感想", recommend: 2 },
    ]),
    // 和 review/references/季度.md 第 1 轮一致：每个在做项目问方向、愿景复核（最多 2 个领域）、舒适与生长两问
    [DEMO_REVIEW_ROUNDS.季度回顾]: inquiry("季度回顾 · 第 1 轮", [
      { prompt: "「期中复习」下季还接着做吗？", options: ["继续", "改", "放下"], context: ["领域「学业职业」；1/4 段，当前「刷第 4–5 章习题」。"], why: "决定下季是否留时间", recommend: 0 },
      { prompt: "「暑期实习申请」下季还接着做吗？", options: ["继续", "改", "放下"], context: ["领域「学业职业」；第 1 段 0/4，1 条逾期。"], why: "决定下季是否留时间", recommend: 1 },
      { prompt: "「学业职业」的愿景还这样吗？", type: "提议题", options: proposalOptions, context: ["工作和学习有边界，不把晚上全耗光。", "复核原因：有逾期且一季未动。"], why: "确认愿景仍符合想法", recommend: 0 },
      { prompt: "这季哪段日子过得最顺心？", why: "看下季多留哪种安排" },
      { prompt: "这季新学会或做成了什么？", why: "记进季报方便下季接着练" },
    ]),
    // 和 review 技能「自检」一致：每条问题一道题，题目写清改法，先不改由插件直接执行（#180）
    [DEMO_REVIEW_ROUNDS.自检]: inquiry("自检", [
      { prompt: "画像结论「喜欢慢慢吃顿热乎的来放松」60 天无新原话，下次每周回顾问一句吗？", options: ["照建议改", "先不改"], context: [`${F.portrait}：结论证据过时`], why: "久无新证据可能已过时", recommend: 0, confirm: { B: "不改" } },
      { prompt: "「课程论文」技能两条经验来自不同卡，写进正文并从经验删掉吗？", options: ["照建议改", "先不改"], context: [`${P.skills}/course-paper-writing/SKILL.md：经验来源满 2 张卡`], why: "验证过的做法写进正文", recommend: 0, confirm: { B: "不改" } },
    ], "按 系统/技能/review/references/自检.md「批改自检询问」批改"),
  };
  return examplesCache;
}

export function inquiryFiles(): Record<string, string> {
  return Object.fromEntries(Object.entries(getExamples()).filter(([path]) =>
    path !== DEMO_REVIEW_ROUNDS.季度回顾 && path !== DEMO_REVIEW_ROUNDS.自检));
}

export function demoReviewRound(action: string): { path: string; text: string } | null {
  if (!Object.prototype.hasOwnProperty.call(DEMO_REVIEW_ROUNDS, action)) return null;
  const path = DEMO_REVIEW_ROUNDS[action as keyof typeof DEMO_REVIEW_ROUNDS];
  return { path, text: getExamples()[path] };
}
