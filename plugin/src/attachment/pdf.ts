export const PDF_OCR_PAGES = 50;

interface PageText { text: string; truncated?: boolean; partial?: boolean }

/** 保留原页码，空白页不写页标。Swift 已对文字少于 20 个非空白字符的页尝试 OCR。 */
export async function pdfToText(read: (pdf: string, limit: number) => Promise<PageText[] | null>, pdf: string) {
  const pages = await read(pdf, PDF_OCR_PAGES);
  if (!pages) return null;
  const text = pages.map(({ text }, i) => text.trim() ? `── 第 ${i + 1} 页 ──\n${text.trim()}` : "").filter(Boolean).join("\n\n");
  if (!text) return null;
  const truncated = pages.some(page => page.truncated);
  const partial = pages.some(page => page.partial);
  return { text: truncated ? `（只识别了前 ${PDF_OCR_PAGES} 页）\n${text}` : text, truncated, ...(partial && !truncated ? { partial } : {}) };
}
