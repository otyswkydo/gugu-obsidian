// 项目日志：项目文件夹里的 日志.md，只追加。
// 用户在首页「记一笔」写一行 - YYYY-MM-DD：原话；AI 写的是 - YYYY-MM-DD（AI）：……。
// 插件只替 AI 写一种：项目完成、放弃时挂它的例行坚持了几天（#179，routines/service.ts）。

/** 日志文件放哪：和 项目.md 同一个文件夹 */
export const logPath = (projectPath: string) => projectPath.slice(0, projectPath.lastIndexOf("/") + 1) + "日志.md";

/** 追加一行；没有文件就新建（属性 类型、关于、摘要，照 整理/23 项目/索引.md）。原话不改，只把换行合成空格；空白不写（null）。ai = 日期后带（AI） */
export function appendLog(cur: string | null, day: string, words: string, projectPath: string, ai = false): string | null {
  const one = words.replace(/\s*\r?\n\s*/g, " ").trim();
  if (!one) return null;
  const line = `- ${day}${ai ? "（AI）" : ""}：${one}`;
  if (cur === null || !cur.trim()) {
    const name = projectPath.split("/").slice(-2, -1)[0];
    // 项目名可能以 @、# 等开头：两个属性都写成 JSON 字符串（也是合法的 YAML 双引号字符串）
    return `---\n类型: 日志\n关于: ${JSON.stringify(`[[${projectPath.replace(/\.md$/, "")}]]`)}\n摘要: ${JSON.stringify(`${name}的进展记录`)}\n---\n\n${line}\n`;
  }
  return cur.replace(/\s+$/, "") + "\n" + line + "\n";
}
