import { basename, join, resolve } from "node:path";
import { misnamed, unreferenced } from "../attachment/naming";
import { loadSettings } from "../attachment/settings";
import { P, under } from "../paths";
import { intOption, commandArgs } from "./io";
import { attachmentFiles, codePointOrder, fileStat, mdFiles, pathOrder, readSkillText, relPath, splitLines, trimSpace, walkFiles } from "./skillFiles";

const HABITS = `${P.portrait}/笔记习惯.md`;
const NOTE_ROOTS = [P.inbox, P.ideas, P.cards, P.qa, P.works, P.notes];
const LINK = /(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g;
const SOURCES = ["影视", "微博", "播客", "视频", "看书", "信", "日常"];

function parseTags(text: string): string[] {
  const front = /^---\n(.*?)\n---/s.exec(text)?.[1] ?? "";
  const tags = /^tags:[\p{White_Space}\x1c-\x1f]*\[(.*?)\]/mu.exec(front)?.[1];
  const clean = (tag: string) => trimSpace(tag).replace(/^["']+|["']+$/g, "");
  if (tags !== undefined) return tags.split(",").filter(trimSpace).map(clean);
  const list = /^tags:[\p{White_Space}\x1c-\x1f]*\n((?:[\p{White_Space}\x1c-\x1f]+-[\p{White_Space}\x1c-\x1f]*[^\n]*\n?)+)/mu.exec(front)?.[1] ?? "";
  return splitLines(list).filter(trimSpace).map((line) => clean(trimSpace(line).slice(1)));
}

function habits(vault: string) {
  const path = join(vault, HABITS), tags = new Set<string>(), sources = new Set(SOURCES);
  if (!fileStat(path)) return { tags: null, sources };
  let section = "";
  for (const line of splitLines(readSkillText(path))) {
    if (line.startsWith("## ")) section = trimSpace(line.slice(3));
    else if (section.startsWith("tag")) {
      const tag = /^[\p{White_Space}\x1c-\x1f]*-[\p{White_Space}\x1c-\x1f]*\x60?([^\x60：:\p{White_Space}\x1c-\x1f]+)\x60?[\p{White_Space}\x1c-\x1f]*[：:]/u.exec(line)?.[1];
      if (tag) tags.add(tag);
    } else if (section.startsWith("来源")) {
      for (const word of line.split(/[、,，]/).map(trimSpace).filter(Boolean)) sources.add(word);
    }
  }
  return { tags, sources };
}

/** 全库断链。识别文件名和笔记短名，忽略所有点目录。 */
function unresolvedLinks(vault: string): string {
  const files = [...walkFiles(vault)].sort(pathOrder);
  const names = new Set(files.flatMap((p) => p.endsWith(".md") ? [basename(p), basename(p, ".md")] : [basename(p)]));
  const rows = [];
  for (const path of files) {
    if (!path.endsWith(".md")) continue;
    for (const [, link] of readSkillText(path, true).matchAll(/!?\[\[([^\]]+)\]\]/g)) {
      const target = trimSpace(link.split(/[|#]/, 1)[0]);
      if (target && !names.has(target.split("/").pop()!)) rows.push(`${relPath(vault, path)}\t${target}`);
    }
  }
  return [String(rows.length), ...rows].join("\n");
}

type Row = [path: string, label: string];

export function runAudit(args: string[]): string {
  const { vault, values } = commandArgs(args, 0, {
    scope: { type: "string" }, limit: { type: "string", default: "10" },
    all: { type: "boolean" }, changed: { type: "string", multiple: true }, links: { type: "boolean" },
  }, "audit [--scope <目录>] [--limit N] [--changed <路径>] [--all] [--links] [--vault <库>]");
  if (values.links) return unresolvedLinks(vault);
  const limit = values.all ? 0 : Math.max(0, intOption(values.limit!, "--limit"));
  const scope = relPath(vault, resolve(vault, values.scope || "."));
  const changed = new Set((values.changed ?? []).flatMap((raw) => raw.split(",").map(trimSpace).filter(Boolean).map((p) => p.replace(/\\/g, "/"))));
  const roots = fileStat(join(vault, P.ideas))?.isDirectory() ? NOTE_ROOTS.map((r) => join(vault, r)) : [vault];
  const stems = new Map<string, string[]>(), notes = new Map<string, string>(), mtimes = new Map<string, number>();
  const names = new Set<string>();
  for (const root of roots) {
    for (const path of walkFiles(root, (n) => n === ".obsidian" || n === ".trash")) names.add(basename(path));
    for (const path of walkFiles(root, (n) => n.startsWith(".") || n === "待 AI")) {
      if (!path.endsWith(".md") || basename(path) === "索引.md") continue;
      const stem = basename(path, ".md"), rp = relPath(vault, path);
      const other = stems.get(stem) ?? [];
      other.push(rp);
      stems.set(stem, other);
      notes.set(rp, readSkillText(path, true));
      mtimes.set(rp, fileStat(path)?.mtimeMs ?? 0);
    }
  }
  const usage = new Map<string, number>();
  const untagged: Row[] = [], tooMany: Row[] = [], broken: Row[] = [], candidates: Row[] = [], numeric: Row[] = [];
  for (const [rp, text] of notes) {
    const tags = parseTags(text), dirParts = rp.split("/").slice(0, -1);
    for (const tag of tags) usage.set(tag, (usage.get(tag) ?? 0) + 1);
    if (dirParts.includes("templates")) continue;
    if (!scope || rp === scope || under(rp, scope)) {
      if (!tags.length && !dirParts.includes("摘抄") && !dirParts.includes("books") && ![P.qa, P.notes].some((d) => under(rp, d))) untagged.push([rp, rp]);
      if (tags.length > 3) tooMany.push([rp, `${rp} (${tags.length})`]);
    }
    for (const [, bang, target, alias] of text.matchAll(LINK)) {
      const name = basename(trimSpace(target)).replace(/\.md$/, "");
      if (stems.has(name) || names.has(name)) {
        if (bang && alias && /^\p{Nd}+$/u.test(trimSpace(alias))) numeric.push([rp, `${rp}: ${name}|${alias}`]);
      } else {
        (under(rp, P.cards) && !bang ? candidates : broken).push([rp, `${rp} → ${name}`]);
      }
    }
  }

  const settings = loadSettings(vault), paths = attachmentFiles(vault);
  for (const path of paths) mtimes.set(path, fileStat(join(vault, path))?.mtimeMs ?? 0);
  const unused = paths.length ? unreferenced(paths, mdFiles(vault).map((p) => notes.get(relPath(vault, p)) ?? readSkillText(p, true))) : [];
  const bad = settings.attachManage ? misnamed(settings, paths) : [];

  const { tags, sources } = habits(vault);
  const out = [`笔记 ${notes.size} 篇，tag ${usage.size} 个`];
  const shown = <T>(items: T[], n = limit) => n ? items.slice(0, n) : items;
  const omitted = (size: number, cap = limit) => cap ? Math.max(0, size - cap) : 0;
  const inline = (label: string, list: string[]) => {
    if (list.length) out.push(label + shown(list).join("、") + (omitted(list.length) ? `（另有 ${omitted(list.length)} 条）` : ""));
  };
  const topTags = [...usage].sort((a, b) => b[1] - a[1]), cap = limit * 3;
  out.push("tag 用量：" + shown(topTags, cap).map(([tag, n]) => tag + n).join("  ") +
    (omitted(topTags.length, cap) ? `  （另有 ${omitted(topTags.length, cap)} 个）` : ""));
  inline("来源类 tag（应去掉）：", [...usage.keys()].filter((tag) => sources.has(tag)));
  inline("不到 3 篇的 tag：", [...usage].filter(([, n]) => n < 3).map(([tag]) => tag));
  if (tags) inline(`不在 ${HABITS} 里的 tag：`, [...usage.keys()].filter((tag) => !tags.has(tag)));
  else out.push(`（没有找到 ${HABITS}）`);

  const dups = [...stems].filter(([, list]) => list.length > 1).map(([stem, list]) => ({
    label: `重名笔记 ${stem}：${list.sort(codePointOrder).join("；")}`,
    changed: list.some((p) => changed.has(p)), mtime: Math.max(...list.map((p) => mtimes.get(p) ?? 0)),
  }));
  dups.sort((a, b) => Number(b.changed) - Number(a.changed) || b.mtime - a.mtime || codePointOrder(a.label, b.label));
  out.push(...shown(dups).map(({ label }) => label));
  if (omitted(dups.length)) out.push(`另有 ${omitted(dups.length)} 条`);

  const sections: Array<[string, Row[]]> = [
    ["范围内缺 tags 的笔记", untagged], ["tag 超过 3 个", tooMany],
    ["断掉的链接", broken], ["候选卡片（未建立）", candidates], ["图注是纯数字的附件", numeric],
    ["没有笔记引用的附件（只列不删，确认后再移进废纸篓）", unused.map((p) => [p, p])],
    ["文件名不符合命名规则的附件", bad.map((p) => [p, p])],
  ];
  for (const [title, rows] of sections) {
    if (!rows.length) continue;
    rows.sort(([a, x], [b, y]) => Number(changed.has(b)) - Number(changed.has(a)) ||
      (mtimes.get(b) ?? 0) - (mtimes.get(a) ?? 0) || codePointOrder(x, y));
    out.push("", `${title}（${rows.length}）：`, ...shown(rows).map(([, label]) => "  " + label));
    if (omitted(rows.length)) out.push(`  另有 ${omitted(rows.length)} 条`);
  }
  return out.join("\n");
}
