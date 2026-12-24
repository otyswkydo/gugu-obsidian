// 导入原件清理：一批导入整理完后，笔记里没用到的原件经用户确认移到系统废纸篓，省磁盘空间。
//   同名 .txt 和 清单.md 留着（查出处靠它们）；笔记里链接、嵌入了的原件不删；去处写「留在资料」的不删；用户选了「跳过」的也不删（要删选「删除」，见 cli/import-delete.ts）；
//   AI 自己判断跳过的（空白、重复、以前导入过）照样问一次，带上原因；没写是谁选的当成用户选的。
//   没有拆出块的原件（没有文字的照片、视频）不删，除非记在清单「AI 判断跳过的原件」里。纯函数，Obsidian 那边见 service.ts 的 offerImportCleanup。
import { P } from "../paths";
import { extOf, NOT_ORIGINAL, ocrPath } from "./naming";

export interface ManifestRow { n: number; source: string; dest: string }

/** 清单.md 的表格行：出处（相对这一批的路径）和去处；去处里脚本预先写的「敏感行 … 不搬」不算去处 */
export function manifestRows(md: string): ManifestRow[] {
  const rows: ManifestRow[] = [];
  for (const line of md.split(/\r?\n/)) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 7 || !/^\d+$/.test(cells[1])) continue;
    const source = cells[2].replace(/`/g, "").replace(/:[\d–-]+$/u, "");
    rows.push({ n: +cells[1], source, dest: cells[5].replace(/敏感行[^；;]*?不搬[；;，,\s]*/gu, "").trim() });
  }
  return rows;
}

/** 跳过：不导入。用户选的原件一直留着，AI 判断的见 aiSkip。「…；行 4 跳过（…）」这种只跳过一块里几行的不算 */
export const isSkipped = (dest: string) => dest.startsWith("跳过");

/** AI 自己判断跳过的，返回原因：「跳过（AI 判断：空白）」。用户选的、没写是谁选的是 null */
function aiSkip(dest: string): string | null {
  const m = /^跳过\s*[（(]\s*AI\s*判断\s*[：:]\s*(.*)[）)]$/u.exec(dest);
  return m && !dest.includes("用户选的") ? m[1].trim() : null;
}

/** 清单「## AI 判断跳过的原件」：没拆出块、没有清单行的（空白图），一行一个「- `文件`：原因」 */
function aiSkippedFiles(md: string): Map<string, string> {
  const section = /^##\s*AI 判断跳过的原件\s*$([\s\S]*?)(?=^#{1,2} |(?![\s\S]))/mu.exec(md)?.[1] ?? "";
  return new Map([...section.matchAll(/^- `([^`]+)`[：:]\s*(.+)$/gmu)].map((m) => [m[1], m[2].trim()]));
}

/** 这份原件在清单里的出处名：有同名识别文字的写 .txt，md、txt 写它自己 */
const sourceOf = (file: string) => (NOT_ORIGINAL.includes(extOf(file)) ? file : ocrPath(file));

/** AI 为什么跳过这份原件，清理弹窗里给用户看；只跳过其中几块的写明第几块；不是 AI 跳过的是 null */
export function skipReason(md: string, file: string): string | null {
  const own = manifestRows(md).filter((r) => r.source === sourceOf(file));
  if (!own.length) return aiSkippedFiles(md).get(file) ?? null;
  const hit = own.flatMap((r) => { const why = aiSkip(r.dest); return why === null ? [] : [{ n: r.n, why }]; });
  if (!hit.length) return null;
  const why = [...new Set(hit.map((h) => h.why))].join("；");
  return hit.length === own.length ? why : `第 ${hit.map((h) => h.n).join("、")} 块：${why}`;
}

/** 清单里已经记过原件怎么处理（清理过，或用户选了先留着）：不再问 */
export const cleanupRecorded = (md: string) => /^##\s*原件清理\s*$/mu.test(md);

/** 可以清理的原件（相对这一批的路径）。条件：清单每块都有去处；原件不是 md、txt 这类文字（整份都是 AI 判断跳过的除外）；它的同名 .txt 拆出了块、
 *  这些块的去处都不是留在资料里、也没有用户选跳过的（没拆出块的，要记在「AI 判断跳过的原件」里）；同一个名字只有它一个原件（.txt 归属清楚）；除了清单，库里没有笔记引用它 */
export function cleanupCandidates(md: string, files: string[], referenced: (file: string) => boolean): string[] {
  const rows = manifestRows(md);
  if (rows.some((r) => !r.dest)) return [];
  const blank = aiSkippedFiles(md);
  const originals = files.filter((f) => !NOT_ORIGINAL.includes(extOf(f)));
  const stems = new Map<string, number>();
  for (const f of originals) stems.set(ocrPath(f), (stems.get(ocrPath(f)) ?? 0) + 1);
  return files.filter((f) => {
    const own = rows.filter((r) => r.source === sourceOf(f));
    if (referenced(f)) return false;
    // md、txt 平时留作原样备份；是某个原件的识别文字的，跟着查出处用，也留着
    if (NOT_ORIGINAL.includes(extOf(f))) return own.length > 0 && !stems.has(f) && own.every((r) => aiSkip(r.dest) !== null);
    if (!own.length) return blank.has(f);
    return own.every((r) => (!isSkipped(r.dest) || aiSkip(r.dest) !== null) && (aiSkip(r.dest) !== null || !/留在|保留/u.test(r.dest))) && stems.get(ocrPath(f)) === 1;
  });
}

/** 导入的确认题：整理/待 AI/询问/YYYY-MM-DD 导入 第N轮.md（归档里的也认） */
export const isImportRound = (path: string) => /\/询问\/(?:归档\/)?[^/]*导入 第\d+轮[^/]*\.md$/u.test(path);

/** 各批的 清单.md、重复.md */
const isBatchRecord = (path: string) => path.startsWith(`${P.materials}/导入/`) && /^[^/]+\/(?:清单|重复)\.md$/u.test(path.slice(`${P.materials}/导入/`.length));

/** 记进 清单.md 末尾：清理了哪些，或先留着 */
export const cleanupNote = (date: string, trashed: string[] | null) =>
  `\n## 原件清理\n\n- ${date} ${trashed ? `移到了废纸篓（同名 .txt 留着）：${trashed.join("、")}` : "先留着（删掉这一节，下次导入完会再问）"}\n`;

/** 格式化文件大小，供插件弹窗和 CLI 共用 */
export const formatCleanupSize = (bytes: number) =>
  bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

/** 双链链到笔记时不写 .md：[[随笔]]、[[文件夹/随笔|别名]]、[[随笔#标题]] */
const wikiLink = (stem: string) => new RegExp(String.raw`\[\[(?:[^\]|#^\n]*/)?${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\s*(?:[|#^]|\]\])`, "u");

/** 除了这一批的清单，库里有笔记链接、嵌入或写到了这个文件（按完整路径和文件名都查）就算用到。
 *  各批的清单、重复.md 只是记录，不算；导入询问也不算：题里给每张截图都嵌了原图，只是给用户看着答，算上就一张都清不掉。
 *  files 和 notes[].path 均为库内相对路径（用 / 分隔）。 */
export function referencedFiles(
  manifestPath: string,
  files: readonly string[],
  notes: Iterable<{ path: string; text: string }>,
): Set<string> {
  const remaining = new Map(files.map((file) => {
    const name = file.slice(file.lastIndexOf("/") + 1);
    const needles = new Set<string>([file, name]);
    if (name.includes(" ")) needles.add(name.replace(/ /g, "%20"));
    const encName = encodeURIComponent(name);
    if (encName !== name) needles.add(encName);
    const encPath = encodeURI(file);
    if (encPath !== file) needles.add(encPath);
    return [file, { needles: [...needles], link: name.endsWith(".md") ? wikiLink(name.slice(0, -3)) : null }] as const;
  }));
  const used = new Set<string>();
  for (const note of notes) {
    if (note.path === manifestPath || isBatchRecord(note.path) || isImportRound(note.path) || !remaining.size) continue;
    for (const [file, { needles, link }] of remaining) {
      if (needles.some((needle) => note.text.includes(needle)) || link?.test(note.text)) {
        used.add(file);
        remaining.delete(file);
      }
    }
  }
  return used;
}

