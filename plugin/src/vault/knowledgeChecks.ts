// 知识页 `## 待核实` 里还没定的条目：列表项里不以「已改：」开头的（已改的是 AI 查到依据后改掉留下的记录，note-organizer knowledge.md）。
// 自检（cli/lint.ts）按它出题，想法页知识星图（modules/ideas/knowledge.ts）按它标提醒色，两边口径一致。
export function openChecks(text: string): string[] {
  const m = /^## 待核实[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/mu.exec(text);
  if (!m) return [];
  return m[1].split(/\r?\n/u).filter((l) => /^\s*[-*]\s+\S/u.test(l) && !/^\s*[-*]\s+已改[：:]/u.test(l)).map((l) => l.trim());
}
