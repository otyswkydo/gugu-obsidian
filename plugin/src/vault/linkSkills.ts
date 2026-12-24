// 把库里的技能链接进库根的 .claude/skills、.agents/skills（Claude Code 读前者，Codex、Antigravity CLI 读后者；只在库里启动 AI 时生效）。
// 命令行 link-skills 和插件加载时都调这里；文件系统由调用方传进来（插件里不能直接 import node:fs，手机上会加载失败）。
import { parseFrontmatter, unquote } from "../frontmatter";
import { P } from "../paths";
import { codePointOrder } from "./scan";

const DIRS = [".claude", ".agents"];
/** 总是链到全局的小技能（ADR-0020） */
export const ALWAYS_GLOBAL = ["wrap-up-pack"];
/** 库管理技能：只在库里用，标了「全局」也不链到全局 */
export const VAULT_ONLY = new Set(["ask", "import", "note-organizer", "project", "review", "skill-writing", "start", "wrap-up"]);

type Fs = Pick<typeof import("fs"), "lstatSync" | "statSync" | "mkdirSync" | "readdirSync" | "readFileSync" | "readlinkSync" | "symlinkSync" | "unlinkSync">;
export interface LinkSkillsIO { fs: Fs; path: Pick<typeof import("path"), "join" | "relative" | "resolve" | "sep">; home: string; platform: string }

/** 相对链接，跟着库走；流程台技能不链接（继续指令按路径读）。
 *  wrap-up-pack 和属性写了「全局: 是」的个人技能另链进 ~/.claude/skills、~/.agents/skills（ADR-0020），
 *  其余指向本库的全局链接删掉。返回每一步做了什么 */
export function linkSkills(vault: string, { fs, path, home, platform }: LinkSkillsIO): string[] {
  const { join, relative, resolve, sep } = path;
  const stat = (p: string, followLink = true) => {
    try { return (followLink ? fs.statSync : fs.lstatSync)(p, { throwIfNoEntry: false }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error; }
  };
  const root = join(vault, P.skills);
  const skills = fs.readdirSync(root, { withFileTypes: true }).filter((dir) => !dir.name.startsWith(".") && dir.isDirectory() && stat(join(root, dir.name, "SKILL.md"))?.isFile());
  const flowSkills = new Set<string>();
  const flows = join(vault, P.flows);
  if (stat(flows)?.isDirectory()) {
    for (const dir of fs.readdirSync(flows, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const file = join(flows, dir.name, "流程.md");
      if (!stat(file, false)?.isFile()) continue;
      flowSkills.add(unquote(parseFrontmatter(fs.readFileSync(file, "utf8")).fm["技能"] ?? "").trim());
    }
  }
  skills.sort((a, b) => codePointOrder(a.name, b.name));
  const linked = skills.filter((s) => !flowSkills.has(s.name)).map((s) => s.name);
  const out = skills.filter((s) => flowSkills.has(s.name)).map((s) => `跳过 ${s.name}：流程台技能，继续指令按路径读`);
  const intoVault = (dest: string, link: string) => {
    const target = resolve(dest, fs.readlinkSync(link));
    return target === root || target.startsWith(root + sep);
  };
  for (const dir of DIRS) {
    const dest = join(vault, dir, "skills");
    fs.mkdirSync(dest, { recursive: true });
    // 指向本库、但已经不该链接的（技能删了、改成流程台技能）先清掉
    for (const entry of fs.readdirSync(dest)) {
      const p = join(dest, entry);
      if (stat(p, false)?.isSymbolicLink() && intoVault(dest, p) && !linked.includes(entry)) fs.unlinkSync(p);
    }
    for (const name of linked) {
      const p = join(dest, name), info = stat(p, false);
      if (info && !info.isSymbolicLink()) {
        out.push(`跳过 ${dir}/skills/${name}：已有同名文件夹，不是链接`);
        continue;
      }
      if (info?.isSymbolicLink()) fs.unlinkSync(p);
      // Windows 目录用 junction，只能写绝对路径。推测，未实测。
      if (platform === "win32") fs.symlinkSync(join(root, name), p, "junction");
      else fs.symlinkSync(relative(dest, join(root, name)), p, "dir");
    }
    out.push(`已链接到 ${dir}/skills`);
  }
  // 全局只放 wrap-up-pack 和标了「全局: 是」的个人技能；别的指向本库的全局链接删掉
  const isGlobal = (name: string) => ALWAYS_GLOBAL.includes(name)
    || (!VAULT_ONLY.has(name) && unquote(parseFrontmatter(fs.readFileSync(join(root, name, "SKILL.md"), "utf8")).fm["全局"] ?? "").trim() === "是");
  const globals = linked.filter(isGlobal);
  const linkedGlobal = new Set<string>();
  let removed = 0;
  for (const dir of DIRS) {
    const dest = join(home, dir, "skills");
    if (stat(dest)?.isDirectory()) {
      for (const entry of fs.readdirSync(dest)) {
        const p = join(dest, entry);
        if (stat(p, false)?.isSymbolicLink() && intoVault(dest, p) && !globals.includes(entry)) { fs.unlinkSync(p); removed++; }
      }
    }
    if (!globals.length) continue;
    fs.mkdirSync(dest, { recursive: true });
    for (const name of globals) {
      const p = join(dest, name), info = stat(p, false);
      // 断掉的链接（原来的库挪走、删了）谁都用不了，换成指向本库
      if (info && !(info.isSymbolicLink() && (intoVault(dest, p) || !stat(p)))) {
        out.push(`跳过 ~/${dir}/skills/${name}：已有同名文件夹，不是指向本库的链接`);
        continue;
      }
      if (info) fs.unlinkSync(p);
      // 全局链接写绝对路径：从家目录相对到库没有意义
      fs.symlinkSync(resolve(root, name), p, platform === "win32" ? "junction" : "dir");
      linkedGlobal.add(name);
    }
  }
  if (removed) out.push(`已删掉以前建在 ~/.claude/skills、~/.agents/skills 里指向本库的 ${removed} 个链接`);
  if (linkedGlobal.size) out.push(`已链接到全局：${globals.filter((n) => linkedGlobal.has(n)).join("、")}`);
  return out;
}
