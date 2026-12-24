// 「做价值观问卷」：插件出题（没答完的接着答），直接打开答题面板。方向页画像卡和开始弹窗第 6 步共用
import type { CardContext } from "../../cards";
import { openAsk } from "../ask";
import { ensurePortraitScale, type PortraitSet } from "./portraitScales";

export async function openPortraitScale(ctx: CardContext, set: PortraitSet, trigger?: HTMLElement | null) {
  const path = await ensurePortraitScale(ctx.store, ctx.today, set);
  openAsk(ctx.app, ctx.store, path, () => ctx.refresh(), (a, p) => ctx.ai(a, p), trigger);
}
