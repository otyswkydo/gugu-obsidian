import { weekday, cnDate } from "../../day";

/** 今天页页头：大字日期 + 星期；不写问候和提问（页面没有副标题，见 docs/界面规则.md） */
export const dateHead = (d: string) => ({ big: cnDate(d), sub: weekday(d) });

/** 点一个表情以后记成什么：点别的就换过去，再点当前那个是取消 */
export const nextMood = (cur: number | null, picked: number) => (picked === cur ? null : picked);
/** 心情原因记一笔的去向（#163）：4–5 开心、1–2 困扰、3 日记 */
export const moodDest = (mood: number) => (mood >= 4 ? "开心" : mood <= 2 ? "困扰" : "日记");
/** 原因框底部的去向提示：3 分直接写「记进今天日记」，避免「日记 · 日记」重复 */
export const moodWhere = (mood: number) => {
  const dest = moodDest(mood);
  return dest === "日记" ? "记进今天日记" : `记进今天日记的「${dest}」`;
};
/** 原因框按分数问不同的话（164 号票）：低分问什么不舒服，高分问什么开心，3 分问今天怎么样 */
export const moodPrompt = (mood: number) =>
  mood >= 4 ? "什么让你开心？" : mood <= 2 ? "什么让你不舒服？" : "今天怎么样？";
