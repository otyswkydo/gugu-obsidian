// 画像问卷（价值观 TwIVI）：插件出题、接回没答完的那份；答完插件计分写进 画像.md，再归档询问，不叫 AI。
//   只替换同一问卷的旧分数行，价值观小节里 AI 写的语言结论原样保留；写画像成功才归档，失败留着可以再点「计分」。
//   价值观计分写进画像后，开始清单的「价值观问卷」那一行打勾。
import { mustBeLocal, type Store } from "../../store";
import { F, P } from "../../paths";
import { parseFrontmatter, setFrontmatter, unquote } from "../../frontmatter";
import { makeScale, portraitScores } from "../../scales";
import { parseAsk, plan } from "../ask/askfile";
import { archiveAsk } from "../ask/rounds";
import { markStartItem, PORTRAIT_DEEPEN } from "../onboarding/progress";

export const PORTRAIT_PATH = `${P.portrait}/画像.md`;
const ASK_DIR = `${P.portrait}/询问`;
export type PortraitSet = "画像";
const SKELETON = "---\n类型: 画像\n---\n# 画像\n\n## 第 1 层 · 特质\n\n## 第 2 层 · 动机与目标\n\n## 第 3 层 · 人生故事\n\n## AI 怎么跟我打交道\n\n## 待追问\n- 无\n";

/** 画像问卷的询问：先接回询问目录里同一份问卷还没答完的，没有才出一份新的。返回路径 */
export async function ensurePortraitScale(store: Store, today: string, set: PortraitSet): Promise<string> {
  for (const name of (await store.list(ASK_DIR)).filter((n) => n.endsWith(".md")).sort().reverse()) {
    const text = await store.read(`${ASK_DIR}/${name}`);
    if (text === null) continue;
    const fm = parseFrontmatter(text).fm;
    if (unquote(fm["问卷"] ?? "") === "TwIVI" && unquote(fm["状态"] ?? "") === "待答") return `${ASK_DIR}/${name}`;
  }
  const scale = makeScale(today, set);
  await store.update(scale.file, (cur) => cur ?? scale.text);
  return scale.file;
}

/** 这一行是不是这份问卷写的分数（重测时换掉的就是这些） */
const VALUES = /^-\s*(自主|刺激|享乐|成就|权力|安全|遵从|传统|关爱|普世)[：:]\s*[+\-−]\d/;

/** 把分数写进画像：没有画像先建骨架；放进第 2 层下对应的三级小节（没有就补在第 2 层末尾），换掉同一问卷的旧分数，其余行不动 */
export function writePortraitScores(text: string | null, scores: string[]): string {
  const eol = text?.includes("\r\n") ? "\r\n" : "\n";
  const lines = (text ?? SKELETON).split(/\r?\n/);
  const head = "### 价值观（施瓦茨）";
  const isHead = (l: string) => /^#{1,3}\s/.test(l);
  let at = lines.findIndex((l) => l.startsWith("### 价值观"));
  if (at < 0) {
    const layer = lines.findIndex((l) => /^##\s+第\s*2\s*层/.test(l));
    let end = layer < 0 ? lines.findIndex((l) => /^##\s+(?:第\s*3\s*层|AI 怎么|待追问)/.test(l)) : lines.findIndex((l, i) => i > layer && /^##\s/.test(l));
    if (end < 0) end = lines.length;
    while (end > 0 && !lines[end - 1].trim()) end--;
    const block = [...(layer < 0 ? ["## 第 2 层 · 动机与目标", ""] : []), ...(end > 0 ? [""] : []), head];
    lines.splice(end, 0, ...block);
    at = end + block.length - 1;
  }
  let stop = lines.findIndex((l, i) => i > at && isHead(l));
  if (stop < 0) stop = lines.length;
  const kept = lines.slice(at + 1, stop).filter((l) => !VALUES.test(l.trim()));
  while (kept.length && !kept[0].trim()) kept.shift();
  const body = [...scores, ...kept];
  if (stop < lines.length && body.length && body[body.length - 1].trim()) body.push("");
  lines.splice(at + 1, stop - at - 1, ...body);
  return lines.join(eol);
}

/** 画像里有没有价值观分数（「做画像」入口和开始弹窗第 6 步按它判断做没做） */
export const hasValueScores = (text: string | null) => !!text?.split(/\r?\n/).some((l) => VALUES.test(l.trim()));

/** 答完的画像问卷：插件计分写进画像，成功后归档询问；价值观问卷顺带勾开始清单。没答完、认不出、一维都没答全时抛错 */
export async function scorePortraitScale(store: Store, path: string, today: string): Promise<"TwIVI"> {
  await mustBeLocal(store, path, `iCloud 文件还没下载下来：${path.split("/").pop()}`);
  const text = await store.read(path);
  if (text === null) throw new Error(`找不到 ${path}`);
  const doc = parseAsk(text);
  if (plan(doc).next) throw new Error("问卷还没答完");
  const result = portraitScores(text, today);
  if (!result) throw new Error("认不出是哪份问卷");
  if (!result.lines.length) throw new Error("答得太少，算不出分数");
  await mustBeLocal(store, PORTRAIT_PATH, "画像还没下载下来");
  await store.update(PORTRAIT_PATH, (cur) => writePortraitScores(cur, result.lines));
  await store.update(path, (cur) => (cur === null ? null : setFrontmatter(cur, { 状态: "已结论" })));
  await archiveAsk(store, path);
  await store.update(F.status, (cur) => (cur === null ? null : markStartItem(cur, PORTRAIT_DEEPEN)));
  return result.kind;
}
