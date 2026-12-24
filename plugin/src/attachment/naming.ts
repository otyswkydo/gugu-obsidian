// 插件和命令行共用附件命名规则。设置可以改图片和其他文件的命名格式。
import { p2 } from "../day";
import rules from "./rules.json";
import { P } from "../paths";

export const ATTACH_RULES = rules;
export interface AttachSettings { attachManage: boolean; imageName: string; fileName: string }
export const ATTACH_DEFAULTS: AttachSettings = { attachManage: true, imageName: rules.imageName, fileName: rules.fileName };

const TIME = "\\d{8}-\\d{6}";
const stamp = (d: Date) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
export const extOf = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "");
export const isImage = (name: string) => rules.imageExts.includes(extOf(name));
const safe = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, "-").trim();

/** 这个附件该用哪条命名规则 */
const templateFor = (s: AttachSettings, ext: string) => (rules.imageExts.includes(ext) ? s.imageName : s.fileName);

/** 新附件的路径：<附件文件夹>/<规则名>.<扩展名>，重名加 -2、-3；总开关关闭时返回 null */
export function attachmentName(s: AttachSettings, file: string, note: string, when: Date, exists: (path: string) => boolean): string | null {
  if (!s.attachManage || !note) return null;
  const ext = extOf(file);
  const stem = templateFor(s, ext).split("{笔记名}").join(safe(note)).split("{时间}").join(stamp(when)).split("{扩展名}").join(ext || "file");
  const tail = ext ? `.${ext}` : "";
  let path = `${rules.folder}/${stem}${tail}`;
  for (let n = 2; exists(path); n++) path = `${rules.folder}/${stem}-${n}${tail}`;
  return path;
}

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 按规则从附件文件名里认出笔记名和它在名字里的位置；不符合规则返回 null */
function match(s: AttachSettings, name: string): { note: string; at: number } | null {
  const ext = extOf(name);
  const base = ext ? name.slice(0, -ext.length - 1) : name;
  const template = templateFor(s, ext), at = template.indexOf("{笔记名}");
  if (at < 0) return null;
  const head = template.slice(0, at), tail = template.slice(at + "{笔记名}".length);
  const body = (x: string) => x.split(/(\{时间\}|\{扩展名\})/).map((p) => (p === "{时间}" ? TIME : p === "{扩展名}" ? esc(ext || "file") : esc(p))).join("");
  const m = new RegExp(`^(${body(head)})(.+)${body(tail)}(?:-\\d+)?$`).exec(base);
  return m ? { note: m[2], at: m[1].length } : null;
}
export const noteOfAttachment = (s: AttachSettings, name: string) => match(s, name)?.note ?? null;

/** 笔记改名后，跟着改名的附件：旧名笔记的附件（连同同名识别文字 .txt）→ 新名。总开关关闭时返回空 */
export function followRename(s: AttachSettings, attachments: string[], oldNote: string, newNote: string): Array<[string, string]> {
  if (!s.attachManage) return [];
  const out: Array<[string, string]> = [];
  for (const path of attachments) {
    const dir = path.slice(0, path.lastIndexOf("/")), name = path.slice(path.lastIndexOf("/") + 1);
    // 识别文字和图片同名，只差扩展名：按图片的规则认
    const m = match(s, extOf(name) === "txt" ? name.replace(/\.txt$/i, ".png") : name);
    if (!m || m.note !== safe(oldNote)) continue;
    out.push([path, `${dir}/${name.slice(0, m.at)}${safe(newNote)}${name.slice(m.at + safe(oldNote).length)}`]);
  }
  return out;
}

/** 识别文字的路径：和图片同名，扩展名换成 .txt */
export const ocrPath = (image: string) => image.replace(/\.[^./]+$/, ".txt");

/** 附件文件夹里的文件（路径）；识别文字 .txt 跟着图片，不单独检查 */
const attachmentFiles = (paths: string[]) => paths.filter((p) => p.startsWith(`${rules.folder}/`) && !p.slice(p.lastIndexOf("/") + 1).startsWith(".") && extOf(p) !== "txt");
/** 不符合命名规则的附件 */
export const misnamed = (s: AttachSettings, paths: string[]) => attachmentFiles(paths).filter((p) => !match(s, p.slice(p.lastIndexOf("/") + 1)));
/** 没有任何笔记引用的附件（只列，不删）。texts 是全库笔记的正文 */
export function unreferenced(paths: string[], texts: string[]): string[] {
  const all = texts.join("\n");
  return attachmentFiles(paths).filter((p) => !all.includes(p.slice(p.lastIndexOf("/") + 1)));
}
/** 「整理现有附件」的预览：不符合规则、且知道属于哪篇笔记的附件 → 新路径。owner 由调用方按引用关系给出 */
export function tidyPlan(s: AttachSettings, paths: string[], owner: (path: string) => string | null, when: (path: string) => Date): Array<[string, string]> {
  if (!s.attachManage) return [];
  const taken = new Set(paths);
  const out: Array<[string, string]> = [];
  for (const p of misnamed(s, paths)) {
    const note = owner(p);
    const to = note && attachmentName(s, p, note, when(p), (x) => taken.has(x));
    if (!to) continue;
    taken.add(to);
    out.push([p, to]);
    const txt = ocrPath(p);
    if (taken.has(txt)) out.push([txt, ocrPath(to)]);
  }
  return out;
}

/** 新出现的附件要不要由当前笔记命名：只有当前笔记确实引用了它才改（别处同步来的图和当前笔记无关） */
export const shouldRename = (attachment: string, note: string | null, referenced: ReadonlySet<string>) => !!note && referenced.has(attachment);

// ---- 附件成对：原件和同名 .txt（#115）----
const PAIR_DIRS = [P.attachments, P.materials, P.notes, P.importDir];
const isHidden = (path: string) => path.split("/").some(part => part.startsWith("."));
const inCardMaterials = (path: string) => /(^|\/)素材\//.test(path);
/** 识别范围：我的/附件/、我的/资料/、我的/笔记/（手写笔记的照片）、我的/收件箱/导入/、任意卡片的 素材/ 文件夹 */
export const inRecognizeScope = (path: string) => !isHidden(path) && (PAIR_DIRS.some((d) => path.startsWith(`${d}/`)) || inCardMaterials(path));
export const isPdf = (name: string) => extOf(name) === "pdf";
/** Mac 自带 textutil 能读的文档 */
export const TEXTUTIL_EXT = ["docx", "doc", "rtf", "html", "htm", "odt", "webarchive"];
/** 文档（Word、RTF、网页、OpenDocument，加上要 pandoc 的电子书、幻灯片、表格）：转成同名 .txt */
export const isDoc = (name: string) => [...TEXTUTIL_EXT, "epub", "pptx", "xlsx"].includes(extOf(name));
/** 自动生成同名 .txt 的原件：图片、PDF 和文档（视频、音频不自动转写） */
export const wantsText = (path: string) => isImage(path) || isPdf(path) || isDoc(path);
export const NOT_ORIGINAL = ["txt", "md", "canvas", "base"];
const stemOf = (p: string) => p.replace(/\.[^./]+$/, "");

/**
 * 原件改名或移动后，同名 .txt 该怎么移：[旧 txt, 新 txt]；不需要移返回 null。
 * 只有被移的是图片、PDF 或文档，且旧位置同名的原件只有它一个时才带 .txt（合同.pdf 和 合同.docx 并存时 合同.txt 不动）。
 * vaultPaths 是改名后库里所有文件的路径。
 */
export function pairedMove(oldPath: string, newPath: string, vaultPaths: string[]): [string, string] | null {
  if (isHidden(newPath) || !wantsText(newPath) || !wantsText(oldPath)) return null;
  const oldStem = stemOf(oldPath);
  if (vaultPaths.some((p) => p !== newPath && stemOf(p) === oldStem && !NOT_ORIGINAL.includes(extOf(p)))) return null;
  const from = ocrPath(oldPath), to = ocrPath(newPath);
  return from === to ? null : [from, to];
}

/**
 * 成对检查。paths 是库里所有文件路径；ocr 关闭时不报缺 .txt。
 * 落单的 .txt 只在 我的/附件/ 和 <卡>/素材/ 里查：我的/资料/ 里常有人自己放的独立 .txt（摘抄、README）。
 */
export function pairIssues(paths: string[], ocr = true): { orphans: string[]; missing: string[] } {
  const set = new Set(paths), originals = new Set(paths.filter((p) => !NOT_ORIGINAL.includes(extOf(p))).map(stemOf));
  const scoped = paths.filter(inRecognizeScope);
  const orphanScope = (p: string) => p.startsWith(`${P.attachments}/`) || inCardMaterials(p);
  return {
    orphans: scoped.filter((p) => extOf(p) === "txt" && orphanScope(p) && !originals.has(stemOf(p))).sort(),
    missing: ocr ? scoped.filter((p) => wantsText(p) && !set.has(ocrPath(p))).sort() : [],
  };
}

/** 原件已在改名计划里时，同名 .txt 不再单独改名：原件改名事件会带着它走 */
export const withoutPairedTxt = (moves: Array<[string, string]>) => moves.filter(([from]) => extOf(from) !== "txt" || !moves.some(([original]) => original !== from && ocrPath(original) === from));
