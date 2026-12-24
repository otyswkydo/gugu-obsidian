// 收工说明的正文：从 wrap-up-pack 技能「写收工包」取到「完成标准」之前（含怎么贴回去）。esbuild 和 vitest 打包时共用，不手抄第二份。
// 格式示例的代码块里本身有「## 日志」这类标题，不能拿「下一个 ##」当结尾。
import { readFileSync } from "node:fs";

const file = new URL("../template/系统/技能/wrap-up-pack/SKILL.md", import.meta.url);

export function wrapUpSection() {
  const text = readFileSync(file, "utf8").replace(/\r\n?/g, "\n");
  const body = /^##[ \t]+(?:\d+\.\s*)?写收工包[ \t]*\n([\s\S]*?)(?=^完成标准：)/m.exec(text)?.[1]?.trim();
  if (!body) throw new Error("未能从 template/系统/技能/wrap-up-pack/SKILL.md 提取「写收工包」一节");
  return body;
}
