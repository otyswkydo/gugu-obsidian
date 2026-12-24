// 愿景第一轮固定题由插件直接写，不叫 AI（ADR-0010）：方向页某个领域点「聊聊」，
// 这个领域还没有愿景文件、也没答过愿景询问时，写 整理/12 愿景/询问/YYYY-MM-DD <领域>愿景.md 的 5 题。
// 答完插件照常叫 AI「批改并出下一轮」，第二轮起按 系统/技能/ask/references/愿景追问.md「补一轮愿景」。
import type { Store } from "../../store";
import { P } from "../../paths";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { ensureRound } from "../ask/rounds";
import { fixedAskText, type FixedQ } from "../ask/fixedAsk";

/** 默认领域（偏好.md）各一组例子，对应 5 题；用户自己加的领域不带例子 */
const EXAMPLES: Record<string, [string, string, string, string, string]> = {
  学业职业: ["上周五提前一天交了报告，晚上没加班，和朋友吃了饭。", "连着两周晚上 11 点还在回工作消息。", "赶工那周放掉了周末网课，但每天还是留半小时读专业书。", "上午写两小时方案，下午开一个会，6 点下班去上课。", "周四上午关掉消息写了两小时方案。"],
  健康: ["上周三 10 点半上床看书，第二天 7 点自然醒，一上午都清醒。", "连着三天熬到一点刷手机，白天靠咖啡撑。", "加班到 9 点，放掉了健身房，但还是回家煮了饭、11 点半前睡了。", "7 点起来拉伸 15 分钟，晚饭自己做，11 点关灯。", "周二自己做了晚饭，饭后快走 30 分钟，11 点前睡了。"],
  关系: ["周日和爸妈视频了一小时，聊得很放松。", "朋友约了三次都推掉了，上次见面已经是两个月前。", "月底手头紧没出去玩，但还是给好朋友过了生日。", "每周和家人一起做一顿饭，月底约老朋友吃一次饭。", "周六和室友一起做了晚饭。"],
  兴趣: ["周六下午画了三小时画，忘了看手机。", "买了吉他半年，只弹过两次。", "考试周停了别的，每晚还是弹 15 分钟琴。", "周末上午去公园拍照，晚上修几张图。", "周日拍了一下午照片。"],
  财务: ["月底看账单，存下了工资的两成。", "这个月信用卡又超了预算 800 元。", "收入少的那个月停了外卖，但房租和保险照常交。", "每月发工资先转两成去存款，周日花 10 分钟记账。", "上周日记了一次账，没超预算。"],
  生活事务: ["周六上午洗完衣服、收好屋子，下午很轻松。", "快递箱在门口堆了一周没扔。", "加班那周没空大扫除，但每天睡前还是把碗洗了。", "每晚收拾 10 分钟，周六上午集中打扫和采购。", "周三晚上顺手把厨房收拾干净了。"],
};

function visionQuestions(domain: string): FixedQ[] {
  const d = `「${domain}」`;
  const ex = (i: number) => (EXAMPLES[domain] ? `例如：${EXAMPLES[domain][i]}` : "");
  const hint = (text: string, i: number) => [text, ex(i)].filter(Boolean).join("");
  return [
    { name: "好的时候", why: "从让你觉得对的一次经历里，看出你在这一块在乎什么。", prompt: `最近一次在${d}上让你觉得「这就是我想要的生活」，当时在做什么？`, hint: hint("很久没有就写印象最深的一次，写上大概哪天。", 0) },
    { name: "别扭的时候", why: "让你难受的事，往往说明你在乎却还没做到。", prompt: `最近一次在${d}上让你觉得「真不想再这样下去了」，发生了什么？`, hint: hint("写那一次的经过，没有就写「没有」。", 1) },
    { name: "实际保住的", why: "忙或累的时候还守住的事，最能看出你看重什么。", prompt: `最近一次很忙、很累或手头紧的时候，你在${d}上还是保住了哪件事？`, hint: hint("写那次保住了什么、放掉了什么。", 2) },
    { name: "三年后的一天", type: "想象题", why: "把想要的日子写成具体日常，用来起草愿景。", prompt: `如果三年后你在${d}上过上了想要的生活，普通的一天你会怎么过？`, hint: hint("写做的事和大概时间，不写口号。", 3) },
    { name: "最接近的一次", after: "F4", why: "看想要的日子离现在有多近。", prompt: "过去两周里，哪一天最接近上一题写的那种生活？", hint: hint("写那天做了什么；和第 1 题是同一天就写「同第 1 题」，一次都没有就写「还没有」。", 4) },
  ];
}

const visionFile = (domain: string) => `${P.vision}/${domain}`;

export function visionAskText(domain: string): string {
  return fixedAskText(`${domain}愿景`, visionFile(domain), `按 ask 技能 references/愿景追问.md「补一轮愿景」批改「${domain}」的第一轮（${visionFile(domain)}.md）。只读 系统/技能/ask/references/愿景追问.md「补一轮愿景」、系统/技能/ask/references/出题自查.md、整理/12 愿景/索引.md、本领域的愿景文件、询问及相关旧笔记和整理/11 画像/画像.md`, visionQuestions(domain));
}

/** 询问文件「关于」链到这个领域的愿景（不链领域的询问不算进来） */
const aboutDomain = (text: string, domain: string) => unquote(parseFrontmatter(text).fm["关于"] ?? "") === `[[${visionFile(domain)}]]`;

export async function ensureVisionAsk(store: Store, domain: string, today: string) {
  return ensureRound(store, `${P.vision}/询问`, `${today} ${domain}愿景.md`,
    (_, text) => aboutDomain(text, domain), () => visionAskText(domain), async () => {
      const text = await store.read(`${visionFile(domain)}.md`);
      return text !== null && unquote(parseFrontmatter(text).fm["状态"] ?? "") !== "还没聊过";
    }, `${P.vision}/询问::${domain}愿景`);
}
