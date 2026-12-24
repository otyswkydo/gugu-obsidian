// 库外 AI 收工说明（全站唯一口径）：打包时从 wrap-up-pack 技能内嵌（scripts/wrap-up-section.mjs），不手抄第二份。
declare const __WRAP_UP_NOTE__: string;

/** 贴给库外 AI 的收工说明：用户说「收工」时照 wrap-up-pack 的格式输出收工包 */
export const wrapUpNote = () => `收工时（我说「收工」），如果当前不在「咕咕」库里，按下面格式输出收工包：\n${__WRAP_UP_NOTE__}`;
