// 用哪个 AI（设置里选）：每个都是本机的命令行，不经过 shell，工作目录是库。都不跳过权限。
//   Claude Code：claude -p … --permission-mode acceptEdits --allowedTools …（按动作放行工具）
//   Codex CLI：codex exec --sandbox workspace-write（只能改工作目录，也就是库）--skip-git-repo-check（库不是 git 仓库）--json
//   Antigravity CLI：agy --sandbox --mode accept-edits --settings {settings} --output-format stream-json -p …
//     改文件自动同意，命令在它的沙箱里跑（只能写库和临时目录）；{settings} 是只管这一次的规则（agySettings），不改用户自己的设置文件。
//     没放行的步骤它会跳过并停下，照样报成功、退出 0，由 stream.ts 认出来。它默认读 AGENTS.md 和 GEMINI.md，技能读 .agents/skills。
//   自定义：设置里自己写命令模板
// 模型、思考强度（设置里按家存，空的不传）：插在命令名（Codex 是 exec）后面。
//   Claude：--model <别名或全名> --effort low|medium|high|xhigh|max；Codex：-m <模型> -c model_reasoning_effort=<档>；agy：--model <模型>，强度已经写在模型名里（…-high）。
// Codex、agy 不用 {tools}，靠它们自己的沙箱管。
// 参数：Codex 按 2026-11 的 non-interactive 文档（--full-auto 已经取消；不用 danger-full-access）；agy 按 1.6.2 实跑和 antigravity.google/docs/cli。

export type EngineId = "claude" | "codex" | "agy" | "custom";

export interface Engine {
  id: Exclude<EngineId, "custom">;
  label: string;
  /** 命令名（找完整路径用） */
  bin: string;
  template: string;
  /** 在终端里登录：跑 bin + 这些参数（claude 打开以后按提示登录；codex、agy 有 login 子命令） */
  loginArgs: string[];
  /** 在终端里要做什么（显示给用户） */
  loginHint: string;
  /** 官方安装说明（本机没找到命令时给用户看） */
  installUrl: string;
  /** 在终端里装它的一条命令（开始弹窗的小引导里复制） */
  installCmd: string;
  /** 装它之前要知道的一句（哪里用不了），写在安装说明里 */
  note?: string;
  /** 模板里在这几个词后面插模型、思考强度参数 */
  head: number;
  /** 固定的模型别名（Claude 的别名就是最新版）；空 = 从本机命令行读列表（listModels） */
  models: string[];
  /** 认得的思考强度（传参前核对）；空 = 这家没有。具体模型支持哪几档看 ModelInfo.efforts */
  efforts: string[];
  effortArgs(level: string): string[];
}

export const ENGINES: Engine[] = [
  {
    id: "claude",
    label: "Claude Code",
    bin: "claude",
    template: "claude -p {prompt} --permission-mode acceptEdits --output-format stream-json --verbose --allowedTools {tools}",
    loginArgs: [],
    loginHint: "终端输入 /login，在浏览器登录",
    installUrl: "https://docs.anthropic.com/en/docs/claude-code/setup",
    installCmd: "curl -fsSL https://claude.ai/install.sh | bash",
    head: 1,
    models: ["opus", "sonnet", "haiku"],
    efforts: ["low", "medium", "high", "xhigh", "max"],
    effortArgs: (l) => ["--effort", l],
  },
  {
    id: "codex",
    label: "Codex CLI",
    bin: "codex",
    template: "codex exec --sandbox workspace-write --skip-git-repo-check --json {prompt}",
    loginArgs: ["login"],
    loginHint: "在浏览器完成登录",
    installUrl: "https://github.com/openai/codex#quickstart",
    installCmd: "npm install -g @openai/codex",
    head: 2,
    models: [],
    efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    effortArgs: (l) => ["-c", `model_reasoning_effort=${l}`],
  },
  {
    id: "agy",
    label: "Antigravity CLI",
    bin: "agy",
    template: "agy --sandbox --mode accept-edits --settings {settings} --output-format stream-json -p {prompt}",
    loginArgs: ["login"],
    loginHint: "在浏览器用 Google 账号登录（不支持中国大陆）",
    installUrl: "https://antigravity.google/docs/cli/getting-started/",
    installCmd: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    note: "不支持中国大陆",
    head: 1,
    models: [],
    efforts: [],
    effortArgs: () => [],
  },
];

export const engineOf = (id: EngineId) => ENGINES.find((e) => e.id === id) ?? null;

export type BuiltinId = Engine["id"];
/** 按家存的模型、思考强度；空字符串或没有 = 跟着 AI 自己的默认 */
export type PerEngine = Partial<Record<BuiltinId, string>>;
export interface EngineOpts { model?: PerEngine; effort?: PerEngine }

export const EFFORT_LABEL: Record<string, string> = { low: "低", medium: "中", high: "高", xhigh: "很高", max: "极高", ultra: "最高" };

/** 参数原样进 argv（不经过 shell）；挡掉写错的值，免得带空格的半截话被当成参数 */
const SAFE = /^[\w.:\-[\]]+$/;

/** 下拉里的一个模型；efforts 是它支持的思考强度（不知道就没有） */
export interface ModelInfo { id: string; efforts?: string[] }

/** `codex debug models` 的输出（和 ~/.codex/models_cache.json 同格式）：去掉隐藏的，按 priority 排 */
export function parseCodexModels(json: string): ModelInfo[] {
  type Raw = { slug?: unknown; visibility?: unknown; priority?: unknown; supported_reasoning_levels?: { effort?: unknown }[] };
  let raw: Raw[];
  try { raw = (JSON.parse(json) as { models?: Raw[] }).models ?? []; } catch { return []; }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => typeof m.slug === "string" && SAFE.test(m.slug) && m.visibility !== "hide")
    .sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0))
    .map((m) => ({
      id: m.slug as string,
      efforts: (m.supported_reasoning_levels ?? []).map((l) => l.effort).filter((x): x is string => typeof x === "string"),
    }));
}

/** `agy models` 的输出：每个模型一行「名字 制表符 显示名」 */
export function parseAgyModels(text: string): ModelInfo[] {
  const ids = [...text.matchAll(/^(\S+)\t\S.*$/gm)].map((m) => m[1]).filter((id) => SAFE.test(id));
  return [...new Set(ids)].map((id) => ({ id }));
}

/** 某个模型能选的思考强度：列表里有这个模型就按它的，没有（默认或手填的）就给这家认得的全部 */
export function effortsFor(e: Engine, model: string, list: ModelInfo[] | null): string[] {
  const m = model ? list?.find((x) => x.id === model) : undefined;
  const own = m?.efforts?.filter((x) => e.efforts.includes(x));
  return own?.length ? own : e.efforts;
}
/** 在终端里登录这家要敲的命令 */
export const loginCmd = (e: Engine) => [e.bin, ...e.loginArgs].join(" ");


/** 现在用的命令模板：选了某个 AI 就用它的（加上设置里的模型、思考强度）；自定义用设置里写的 */
export function templateFor(id: EngineId, custom: string, o: EngineOpts = {}): string {
  const e = engineOf(id);
  if (!e) return custom;
  const model = o.model?.[e.id]?.trim() ?? "";
  const effort = o.effort?.[e.id] ?? "";
  const extra = [
    ...(SAFE.test(model) ? [e.id === "codex" ? "-m" : "--model", model] : []),
    ...(e.efforts.includes(effort) ? e.effortArgs(effort) : []),
  ];
  if (!extra.length) return e.template;
  const words = e.template.split(" ");
  return [...words.slice(0, e.head), ...extra, ...words.slice(e.head)].join(" ");
}

/** agy 只管这一次的规则（--settings，不写进用户的设置文件）：能写的只有库（root，真实路径和别名都要列，它按真实路径核对）；
 *  命令在沙箱里自动放行，不写 command 规则（那会让它在沙箱外也放行）；read 是沙箱里要看得见的目录（node 装在家目录时不列就跑不起来）；
 *  动作放行了 WebFetch 才能打开网页。 */
export const agySettings = (o: { root?: string[]; read?: string[]; tools: string[] }) => ({
  toolPermission: "proceed-in-sandbox",
  enableTerminalSandbox: true,
  allowNonWorkspaceAccess: false,
  permissions: {
    allow: [
      ...(o.root ?? []).map((p) => `write_file(${p})`),
      ...(o.read ?? []).map((p) => `read_file(${p})`),
      ...(o.tools.includes("WebFetch") ? ["read_url(*)"] : []),
    ],
  },
});

/** 原来选 Gemini CLI 的换成 agy（Gemini CLI 不再给个人账号用）。旧模型名 agy 不认，不带过去。
 *  fromGemini：new = 还没提示过，told = 提示过、还没装好或另选（这期间不自动换成别家） */
export function moveOffGemini(s: { aiEngine: EngineId; aiModel: PerEngine; aiEffort: PerEngine; fromGemini?: "new" | "told" }): boolean {
  if ((s.aiEngine as string) !== "gemini") return false;
  const drop = (m: PerEngine) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== "gemini"));
  s.aiEngine = "agy";
  s.aiModel = drop(s.aiModel);
  s.aiEffort = drop(s.aiEffort);
  s.fromGemini = "new";
  return true;
}
