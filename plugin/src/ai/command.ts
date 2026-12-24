// 命令模板 → 要执行的命令和参数（不经过 shell，参数原样传，不怕空格和引号）。
// {settings} = agy 只管这一次的规则；{prompt} = 提示词；{tools} = 这个动作放行的工具，展开成几个参数；没有工具时连前面的 --allowedTools 一起去掉。
import { agySettings } from "./engines";

export const DEFAULT_TEMPLATE =
  "claude -p {prompt} --permission-mode acceptEdits --output-format stream-json --verbose --allowedTools {tools}";

function tokenize(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  for (const ch of s.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = "";
      has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

export function buildArgv(template: string, v: { prompt: string; tools: string[]; root?: string[]; read?: string[] }): { cmd: string; args: string[] } {
  const out: string[] = [];
  for (const t of tokenize(template)) {
    if (t === "{tools}") {
      if (v.tools.length) out.push(...v.tools);
      else if (out.length && /^--allowed/i.test(out[out.length - 1])) out.pop();
    } else if (t === "{settings}") out.push(JSON.stringify(agySettings(v)));
    else out.push(t.split("{prompt}").join(v.prompt));
  }
  const [cmd, ...args] = out;
  return { cmd, args };
}
