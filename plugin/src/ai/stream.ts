// AI 命令行的输出（每行一个 JSON）→ 主页面板上显示的一行行进度。认得三家：
//   Claude 的 stream-json（assistant / result）；Codex 的 --json（item.completed：agent_message、command_execution、file_change）；
//   agy 的 stream-json（event 为 init / step_update / result）。认不得的 JSON 不显示，普通文字原样显示。
// Codex 的断网输出用 0.179.0 实测过；agy 的事件用 1.6.2 实测过（test/fixtures/agy/）。
export interface AiEvent {
  kind: "text" | "tool" | "result" | "error";
  text: string;
  /** 命令行连不上服务器、自己在重试 */
  offline?: true;
  /** 这一步没放行、被跳过（agy 会就此停下，却照样报成功、退出 0）：跳过的是什么 */
  denied?: string;
  /** 命令行自己说没做成，退出码却可能是 0 */
  stopped?: true;
  /** 这一步可能改了文件（写、运行命令、认不得的工具）；只读的（读、查找、搜索、打开网页）没有这个键 */
  mayWrite?: true;
  /** 插件自己重试了：前面那些事件是上一次的 */
  retry?: true;
}

const VERB: Record<string, string> = {
  Read: "读", Edit: "修改", MultiEdit: "修改", Write: "写", Glob: "查找", Grep: "查找", Bash: "运行", WebSearch: "搜索", WebFetch: "打开网页",
};

// agy 的工具名（只列常用的，别的原样显示）和 denied_actions 里的动作名
const AGY_VERB: Record<string, string> = {
  run_command: "运行", write_file: "写", write_to_file: "写", edit_file: "修改", replace_file_content: "修改", multi_replace_file_content: "修改", sed_file: "修改",
  view_file: "读", read_file: "读", list_dir: "查找", find_by_name: "查找", grep_search: "查找", search_web: "搜索", read_url_content: "打开网页",
};
const AGY_DENIED: Record<string, string> = { command: "在沙箱外运行命令", write_file: "写库外的文件", read_file: "读库外的文件", read_url: "打开网页", execute_url: "打开网页", mcp: "用外接工具" };

const READ_ONLY = new Set(["读", "查找", "搜索", "打开网页"]);
/** 工具的一步：认得是只读的才当没改文件 */
const toolStep = (verb: string | undefined, name: string, what: string): AiEvent =>
  ({ kind: "tool", text: `${verb ?? name} ${what}`.trim(), ...(!(verb && READ_ONLY.has(verb)) && { mayWrite: true as const }) });

/** 报错有时整段是 JSON（Codex 把服务器的回复原样放进 message）：取里面那句话 */
function errorText(text: string): string {
  try {
    const o = JSON.parse(text);
    const said = o?.error?.message ?? o?.message ?? o?.detail ?? o?.error;
    return typeof said === "string" && said.trim() ? said.trim() : text;
  } catch {
    return text;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseAgy(o: any, rel: (p: string) => string): AiEvent[] {
  if (o.event === "result") {
    const r = o.result ?? {};
    if (r.status !== "SUCCESS") return [{ kind: "error", text: errorText(typeof r.error === "object" && r.error ? JSON.stringify(r.error) : r.error || `没做完（${r.status ?? "没有结果"}）`), stopped: true }];
    const [no] = r.denied_actions ?? [];
    if (no) return [{ kind: "error", text: String(r.response ?? "").trim(), denied: AGY_DENIED[no.action] ?? String(no.display_name ?? no.action ?? "一个工具") }];
    return [{ kind: "result", text: String(r.response ?? "").trim() }];
  }
  const s = o.step_update;
  // 同一步先报 ACTIVE 再报 DONE，只显示一次；说的话在 result 里有全文，不显示碎片
  if (o.event !== "step_update" || s?.step_type !== "tool" || s.state === "DONE") return [];
  const p: Record<string, unknown> = s.tool_info?.parameters ?? {};
  const what = p.CommandLine ?? p.Path ?? p.AbsolutePath ?? p.TargetFile ?? p.DirectoryPath ?? p.SearchPath ?? p.query ?? p.Query ?? p.Url ?? "";
  const step = toolStep(AGY_VERB[s.tool_name], s.tool_name ?? "工具", rel(String(what)));
  const { text } = step;
  if (s.state === "ACTIVE") return [step];
  if (s.state === "ERROR" && /permission check failed|denied permission/i.test(String(s.tool_info?.error?.message ?? ""))) return [{ kind: "error", text: `没放行：${text}`, denied: text }];
  return [];
}

export function parseStreamLine(line: string, ...roots: string[]): AiEvent[] {
  const t = line.trim();
  if (!t) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let o: any;
  try {
    o = JSON.parse(t);
  } catch {
    return [{ kind: "text", text: t }];
  }
  const rel = (p: string) => {
    for (const r of roots.filter(Boolean).sort((a, b) => b.length - a.length)) if (p.startsWith(r + "/")) return p.slice(r.length + 1);
    return p;
  };
  if (typeof o.event === "string") return parseAgy(o, rel);
  if (o.type === "assistant") {
    const out: AiEvent[] = [];
    for (const c of o.message?.content ?? []) {
      if (c.type === "text" && c.text?.trim()) out.push({ kind: "text", text: c.text.trim() });
      if (c.type === "tool_use") {
        const i = c.input ?? {};
        const what = i.file_path ?? i.path ?? i.pattern ?? i.command ?? i.query ?? i.url ?? "";
        out.push(toolStep(VERB[c.name ?? ""], String(c.name), rel(String(what))));
      }
    }
    return out;
  }
  if (o.type === "result" && ("subtype" in o || "result" in o)) {
    const failed = o.subtype !== "success" || o.is_error === true; // 没登录、额度用完时 Claude 报 success 加 is_error
    return [{ kind: failed ? "error" : "result", text: String(o.result || o.errors?.join("；") || o.subtype || "") }];
  }
  // 连不上时命令行自己重试，不报错：Claude 报 api_retry（没有 HTTP 状态 = 网络不通），Codex 报 Reconnecting，之后一直等网
  if (o.type === "system" && o.subtype === "api_retry") {
    const n = `${o.attempt ?? ""}/${o.max_retries ?? ""}`;
    return [o.error_status ? { kind: "tool", text: `AI 那边忙，重试 ${n}` } : { kind: "tool", text: `连不上 AI，重试 ${n}`, offline: true }];
  }
  if (o.type === "error" && /^Reconnecting/.test(String(o.message ?? ""))) return [{ kind: "tool", text: "连不上 AI，正在重连", offline: true }];
  // Codex --json
  if (o.type === "item.completed" && o.item) {
    const it = o.item;
    if ((it.type === "agent_message" || it.type === "assistant_message") && it.text) return [{ kind: "text", text: String(it.text).trim() }];
    if (it.type === "command_execution") return [toolStep("运行", "", String(it.command ?? ""))];
    if (it.type === "file_change") return [toolStep("修改", "", (it.changes ?? []).map((c: { path?: string }) => rel(String(c.path ?? ""))).join("、"))];
    return [];
  }
  if (o.type === "turn.failed" || o.type === "error") return [{ kind: "error", text: errorText(String(o.error?.message ?? o.message ?? "出错了")) }];
  return [];
}
