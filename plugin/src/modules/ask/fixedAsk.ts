// 插件直接写的固定题（ADR-0010）：规划询问、第一个项目、愿景第一轮共用这套写法，题号 F1 起。
// 题型只用事实题和想象题（想象题只在愿景第一轮用，见 系统/技能/ask/references/出题自查.md）。

export interface FixedQ { name: string; why: string; prompt: string; options?: string[]; hint?: string; after?: string; type?: "事实题" | "想象题" }

const block = (id: string, q: FixedQ) => [
  `## ${id} · ${q.name}`,
  `- 题型: ${q.type ?? "事实题"}`,
  ...(q.after ? [`- 接着: ${q.after}`] : []),
  `- 为什么问: ${q.why}`,
  `- 题目: ${q.prompt}`,
  ...(q.hint ? [`- 提示: ${q.hint}`] : []),
  ...(q.options ? ["- 选项:", ...q.options.map((o, i) => `  - ${"ABCDE"[i]}: ${o}`)] : []),
  "- 回答:",
].join("\n");

/** 一份待答询问：about 是「关于」链到的文件（不带 .md），request 是答完后交给 AI 的原请求，tail 是可选末尾附加节 */
export function fixedAskText(title: string, about: string | null, request: string, qs: FixedQ[], tail = ""): string {
  const fm = ["---", "类型: 询问", ...(about ? [`关于: "[[${about}]]"`] : []), "状态: 待答", `原请求: ${request}`, "---"];
  const body = qs.map((q, i) => block(`F${i + 1}`, q)).join("\n\n");
  return `${fm.join("\n")}\n# ${title}\n\n${body}${tail ? `\n\n${tail}` : ""}\n`;
}
