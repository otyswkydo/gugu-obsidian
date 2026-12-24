import { extOf, ocrPath, wantsText } from "../attachment/naming";
import { ignoredMaterial, inboxPrefix } from "./batch";

export type ToolProblem = { tool: "pandoc" | "vision"; files: string[] };
export type TextResult = { issue?: string; tool?: ToolProblem["tool"]; partial?: boolean };
export const installs = { pandoc: "brew install pandoc", vision: "在 macOS 上运行 xcode-select --install" };
export interface ImportStatus {
  candidates: string[]; readable: number;
  /** 只存原件、AI 不读的：音视频、压缩包、设计稿这类不是文字的 */
  stored: number; needText: number; withText: number; converting: number;
  installing: ToolProblem["tool"][];
  /** 没转出文字的原件和原因；只转了一部分的（如 PDF 超过页数上限）单列 */
  missingTool: ToolProblem[]; failed: { path: string; issue: string }[]; partial: { path: string; issue: string }[];
  /** 上一次「导入」AI 动作没做成：失败原因，或 AI 停下时说的话 */
  aiError: string | null;
  excluded: { reason: string; count: number; samples: string[] }[];
  unfinished: { kind: "待答" | "继续"; path: string } | null;
  running: boolean; nextBatch: number;
}

/** AI 能直接读的文字格式：笔记、纯文本、表格导出、代码 */
const isPlainText = (path: string) => /^(md|txt|csv|tsv|json|xml|ya?ml|toml|ini|log|opml|enex|js|mjs|cjs|ts|tsx|jsx|py|sh|swift|java|rs|go|cpp|c|h|css|sql|tex)$/u.test(extOf(path));
/** 同名 md 和 txt 可以各有正文；原件的识别文字也在这里读一次。 */
export const batchTextFiles = (paths: string[]) => paths.filter(isPlainText);

export function classify(paths: string[]) {
  const have = new Set(paths), owners = new Map<string, number>();
  for (const p of paths.filter(wantsText)) {
    const text = ocrPath(p);
    owners.set(text, (owners.get(text) ?? 0) + 1);
  }
  const candidates = paths.filter(p => !owners.has(p));
  const readable: string[] = [], stored: string[] = [], withText: string[] = [], noText: string[] = [];
  for (const p of candidates) {
    if (isPlainText(p)) readable.push(p);
    else if (!wantsText(p)) stored.push(p);
    else if (have.has(ocrPath(p)) && owners.get(ocrPath(p)) === 1) withText.push(p);
    else noText.push(p);
  }
  return { candidates, owners, readable, stored, withText, noText };
}

export function importFiles(paths: string[]) {
  const materials: string[] = [], groups = new Map<string, ImportStatus["excluded"][number]>();
  for (const p of paths) {
    // 导入文件夹自带的 索引.md 不是用户放进来的：不导入，也不算进「不导入」（别处的 索引.md 照旧算系统文件）
    if (!p.startsWith(inboxPrefix) || p === inboxPrefix + "索引.md") continue;
    const reason = ignoredMaterial(p.slice(inboxPrefix.length));
    if (!reason) {
      materials.push(p);
    } else {
      const group = groups.get(reason) ?? { reason, count: 0, samples: [] };
      group.count++;
      if (group.samples.length < 3) group.samples.push(p);
      groups.set(reason, group);
    }
  }
  return { ...classify(materials), excluded: [...groups.values()] };
}

export interface Importer {
  status(): Promise<ImportStatus>;
  onChange(cb: () => void): () => void;
  install(tool: ToolProblem["tool"]): Promise<void>;
  retry(): Promise<void>;
  start(opts: { source: string; onlyReady: boolean }): Promise<void>;
}
