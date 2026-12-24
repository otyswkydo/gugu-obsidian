// 流程台上的一张卡片（#152）。纯函数。
//   一张卡片 = 一个题目文件夹，卡片的身份和属性都在同名导航页 <题目>.md 里：
//   步骤: 在哪一步（旧卡没写就在第一列）；评估: 模糊 / 可做 / 搁置（只在池子里显示，搁置在哪一列都算）。

interface Doc {
  path: string;
  fm: Record<string, string>;
  text: string;
}

export interface CardData {
  /** 卡片的身份：导航页路径 */
  key: string;
  name: string;
  nav: Doc;
}

/** 卡片现在在哪一步：写了 步骤 用它；没写就是第一步 */
export const cardStep = (d: CardData, firstStep = "") => d.nav.fm["步骤"] || firstStep;

/** 评估：模糊 / 可做 / 搁置（没写 = 模糊） */
export const assessOf = (d: CardData) => d.nav.fm["评估"] || "模糊";

/** 搁置：评估: 搁置，或旧卡的 状态: 搁置；在哪一列都算 */
export const shelved = (d: CardData) => d.nav.fm["评估"] === "搁置" || d.nav.fm["状态"] === "搁置";

export interface LoadedCard extends CardData {
  step: string;
}

/** 导航页的 ## 记录 是不是空的（没有这一节也算空）：归档确认框、周回顾用 */
export function recordEmpty(text: string): boolean {
  const body = text.replace(/\r/g, "");
  const m = /^##[ \t]+记录[ \t]*$(?:\n((?:(?!^##[ \t])[\s\S])*))?/m.exec(body);
  return !m || !m[1] || !m[1].split("\n").some((l) => l.trim().length > 0);
}
