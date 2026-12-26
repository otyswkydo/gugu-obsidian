// AI 命令行找不到、没登录时怎么认出来（纯函数，电脑上用）。
//   找命令：先问登录 shell（zsh -lc），再看几个常见安装位置，最后问交互 shell（zsh -lic，读 ~/.zshrc）。
//   认失败：输出里有「Not logged in」「/login」这类字样 = 还没登录；「hit your limit」「quota exceeded」这类 = 额度用完；
//   spawn 报 ENOENT / 找不到命令 = 没装或找不到。
// 插件从不碰用户的账号和密码：登录只是在「终端」里打开 claude，用户自己输入 /login。

export type AiHealth = "ok" | "login" | "quota" | "region" | "missing" | "offline" | "error";

/** 常见的安装位置（按顺序找）：~/.local/bin、claude 自己的、Homebrew、/usr/local、npm 全局 */
export function candidates(home: string, bin = "claude"): string[] {
  const own = bin === "claude" ? [`${home}/.claude/local/claude`] : [];
  return [`${home}/.local/bin/${bin}`, ...own, `/opt/homebrew/bin/${bin}`, `/usr/local/bin/${bin}`, `${home}/.npm-global/bin/${bin}`];
}

// 各家「没登录」的说法：Claude「Not logged in · Please run /login」；Codex 提示 codex login / 401；agy「not signed in; run 'agy login'」「Authentication required」
const LOGIN = new RegExp(
  [
    "not logged in", "please run /login", "/login\\b", "invalid api key", "authentication[_ ]error", "oauth token (?:has )?expired",
    "codex login", "401 unauthorized", "not authenticated", "unauthorized",
    "not signed in", "authentication (?:required|failed|timed out)", "login required", "failed to login", "opening authentication page",
  ].join("|"),
  "i",
);
/** 命令行停下来等人在终端里登录（agy 没登录时给一个网址，「Waiting for authentication」等 60 秒）：看到就停掉它、当作没登录，不等到超时 */
export const AUTH_PROMPT = /opening authentication page|do you want to continue\? \[y\/n\]|waiting for auth|visit the (?:following )?url to (?:authorize|log in)/i;
// 各家「额度用完」的说法：Claude「You've hit your 5-hour limit · resets 6:20pm」、API「Credit balance is too low」；
// Codex「You've hit your usage limit … try again in …」；agy「Individual quota reached … Resets in 89h51m59s」「RESOURCE_EXHAUSTED」
const QUOTA = /hit your [\w -]{0,20}limit|usage limit|limit reached|credit balance is too low|quota (?:exceeded|reached)|exceeded your current quota|resource_exhausted/i;
// 所在地区不让用：agy「FAILED_PRECONDITION (code 400): User location is not supported for the API use.」；
// Codex「Country, region, or territory not supported」；Claude「…not allowed from unsupported countries, regions, or territories」「not available in your country」
const REGION = /location is not supported|FAILED_PRECONDITION[^\n]*(?:location|country|region)|unsupported_country_region_territory|country, region, or territory not supported|unsupported countries, regions,? or territories|not (?:be )?(?:available|supported) in your (?:country|region|location)/i;
export const isRegionError = (text: string) => REGION.test(text);
// 断网：命令行自己会重试几次，最后报连不上（先于 MISSING 判：ENOTFOUND 是域名查不到，不是命令没装）
const OFFLINE = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|unable to connect|connection error|fetch failed|network error|error sending request|stream disconnected before completion|could not resolve host/i;
const MISSING = /ENOENT|找不到命令|command not found|no such file/i;

/** 跑完的输出（报错 + 最后一句 + 过程里的几行）→ 是哪种情况 */
export function classify(text: string, code: number | null): AiHealth {
  if (code !== 0 && isRegionError(text)) return "region";
  if (MISSING.test(text)) return "missing";
  if (QUOTA.test(text)) return "quota";
  if (LOGIN.test(text)) return "login";
  if (code === 0) return "ok";
  return OFFLINE.test(text) ? "offline" : "error";
}

/** 额度用完的报错里写的恢复时间（Claude「resets 6:20pm (Asia/Taipei)」、Codex「try again in 2 hours」，
 *  agy「Resets in 89h51m59s」换算成「约 90 小时后」），没写是 null */
export function quotaReset(text: string): string | null {
  const left = /resets in (?:(\d+)h)?(?:(\d+)m)?(?:\d+(?:\.\d+)?s)?/i.exec(text);
  if (left && (left[1] || left[2])) return left[1] ? `约 ${Number(left[1]) + (Number(left[2] ?? 0) >= 30 ? 1 : 0)} 小时后` : `约 ${Number(left[2]) + 1} 分钟后`;
  const m = /resets\s+([^·\n(]+)/i.exec(text) ?? /try again (?:at|in)\s+([^.\n]+)/i.exec(text);
  return m ? m[1].trim() : null;
}

/** 认得出原因的失败写成一句人话（原因 + 怎么办）；认不出的是 null，照命令行自己的话写 */
export function plainReason(kind: AiHealth, text: string): string | null {
  if (kind === "region") return "当前网络所在地区用不了，换到支持的地区再试";
  if (kind === "offline") return "连不上 AI，可能是断网了";
  if (kind !== "quota") return null;
  const reset = quotaReset(text);
  return `额度用完了${reset ? `，${reset} 恢复` : ""}`;
}

/** 报错原文给人看之前：遮掉邮箱、密钥和电脑用户名 */
export const maskSecrets = (text: string) => text
  .replace(/[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g, "[邮箱]")
  .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, "$1 [密钥]")
  .replace(/((?:api[_-]?key|(?:access|refresh|id|auth)[_-]?token|(?<![a-z])token|secret|password|[?&]key)["']?\s*[:=]\s*["']?)(?!\[密钥\]|Bearer|Basic)[^\s"'&,;}]+/gi, "$1[密钥]")
  .replace(/\b(?:sk|pk|rk|gh[opsu]|github_pat|xox[abprs]|AIza|ya29|GOCSPX)[-_.]?[\w.-]{12,}/g, "[密钥]")
  .replace(/(?<![\w/-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}(?![\w/-])/g, "[密钥]")
  .replace(/\/(?:Users|home)\/[^/\s"']+/g, "~");

/** 命令行的报错输出里给人看的部分：去掉 agy 附带的一行机器用的 JSON（同一件事的重复） */
export const cleanStderr = (text: string) => text.split("\n").filter((l) => !/^\s*AGY_ERROR:/.test(l)).join("\n").trim();

/** 输出流里的错误是不是一句能给人看的话（Claude 有时只给一个代号，如 error_during_execution） */
export const saysWhy = (text: string) => !!text.trim() && !/^error_\w+$/.test(text.trim());

/** 打开「终端」跑 AI 命令行的小脚本（.command，open -a Terminal 打开）。cmd 是完整路径，args 是要带的参数，cwd 是在哪个目录打开 */
function terminalScript(cmd: string, args: string[], note: string, cwd = "~"): string {
  const sq = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;
  const q = [cmd, ...args].map(sq).join(" ");
  return [
    "#!/bin/zsh -il",
    "# 咕咕插件打开的 AI 命令行，用完关掉这个窗口即可。",
    cwd === "~" ? "cd ~" : `cd ${sq(cwd)} || exit 1`,
    `echo ${sq(note)}`,
    `exec ${q}`,
    "",
  ].join("\n");
}

/** 登录：在家目录打开 AI，按提示登录 */
export const loginScript = (cmd: string, args: string[] = [], hint = "在下面输入 /login，按提示登录") =>
  terminalScript(cmd, args, hint + "。完成后回到 Obsidian 检查登录。");

export const HEALTH_TEXT: Record<AiHealth, string> = {
  ok: "已连接",
  login: "未登录",
  quota: "额度用完了",
  region: "当前网络所在地区用不了",
  missing: "找不到命令",
  offline: "连不上网",
  error: "出错了",
};

export type LoginState = { state: "ok" | "loggedOut" | "noCommand" | "unknown"; detail: string };

export function parseLoginStatus(engine: "claude" | "codex" | "agy", code: number | string | null, output: string): LoginState {
  if (code === "ENOENT") return { state: "noCommand", detail: "找不到命令，请检查 AI 设置里的安装路径" };
  if (engine === "claude") {
    try {
      const { loggedIn } = JSON.parse(output);
      if (loggedIn === true && code === 0) return { state: "ok", detail: "已登录" };
      if (loggedIn === false && (code === 0 || code === 1)) return { state: "loggedOut", detail: "未登录" };
    } catch { /* 旧版本的输出可能不是 JSON */ }
  } else if (engine === "agy") {
    if (code === 0 && /^Signed in\b/imu.test(output)) return { state: "ok", detail: "已登录" };
    if (code === 1 && /not signed in/iu.test(output)) return { state: "loggedOut", detail: "未登录" };
  } else {
    if (code === 0 && /^Logged in (?:using|with) .+$/imu.test(output)) return { state: "ok", detail: "已登录" };
    if ((code === 0 || code === 1) && /^Not logged in\.?$/imu.test(output)) return { state: "loggedOut", detail: "未登录" };
  }
  if (classify(output, typeof code === "number" ? code : null) === "quota") {
    const reset = quotaReset(output);
    return { state: "unknown", detail: "额度用完了" + (reset ? "，" + reset + " 恢复" : "") };
  }
  if (/ENOTFOUND|ECONNRESET|ETIMEDOUT|network error/iu.test(output)) return { state: "unknown", detail: "网络连接失败，请重新检查登录" };
  return { state: "unknown", detail: code === null ? "登录检查超时或被中断" : "未能确认登录状态（退出码 " + code + "）" };
}
