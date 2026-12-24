import { P } from "../paths";
import fsData from "./data/FS.json";
import twiviData from "./data/TwIVI.json";

const LIMITS = "｜把握：中｜自译，无中文常模";
const FS_NAME = "心理繁荣量表（FS）";
type Item = string | (string | number)[];
type Form = { name: string; prefix: string; intro: string; data: { 选项: string[]; 题目: Item[] } };
const FORMS = new Map<string, Form>([
  ["TwIVI", { name: "价值观", prefix: "V", intro: "每题描述一个人。判断这个人像不像你。", data: twiviData }],
  ["季度量表", { name: "季度量表", prefix: "FS", intro: "按你对当前生活的感受，选择有多同意每句话。", data: fsData }],
]);
const SETS = new Map([
  ["画像", "TwIVI"], ["季度", "季度量表"],
]);

function questions({ prefix, data }: Form) {
  return data.题目.map((item, i) => ({
    id: prefix + (i + 1),
    prompt: typeof item === "string" ? item : String(item[0]),
    key: typeof item === "string" ? "" : String(item[1]),
    reversed: typeof item !== "string" && item[2] === -1,
  }));
}

export function makeScale(date: string, group = "画像"): { file: string; name: string; text: string } {
  const kind = SETS.get(group);
  if (!kind) throw new Error("--set 请用 画像 或 季度");
  const form = FORMS.get(kind)!;
  const items = questions(form);
  if (!items.length) throw new Error(`${form.name}（${kind}）原表待核对，尚未生成。`);
  const module = group === "季度" ? P.review : P.portrait;
  const name = `${date} 问卷 ${form.name}.md`;
  const lines = ["---", "类型: 询问", `问卷: ${kind}`];
  if (group !== "季度") lines.push(`关于: "[[${module}/画像|画像]]"`);
  const choices = form.data.选项.map((choice) => JSON.stringify(choice)).join(", ");
  lines.push(
    "状态: 待答", `量表: [${choices}]`, `摘要: ${form.name}（${items.length} 题）`, "---",
    `# ${form.name}`, "", form.intro, "", "每题选一个最符合的，在文件里答就写选项序号。", "",
  );
  for (const { id, prompt } of items) lines.push(`## ${id} · ${prompt}`, "- 题型: 量表题", "- 回答:", "");
  return { file: `${module}/询问/${name}`, name, text: lines.join("\n") };
}

type Question = ReturnType<typeof questions>[number];
type ScoreItem = { id: string; text: string; score: number | null; max: number };
type Flourishing = { total: { score: number; max: number; line: string } | null; items: ScoreItem[] };

function answers(text: string, ids: Set<string>, max: number): Map<string, number> {
  const given = new Map<string, number>();
  for (const part of text.split(/^##[ \t]+/mu).slice(1)) {
    const head = /^(\S+)[ \t]+[·・]/u.exec(part);
    if (!head || !ids.has(head[1])) continue;
    const answer = /^-[ \t]+回答[:：][ \t]*([1-9])[ \t]*$/mu.exec(part);
    if (answer && Number(answer[1]) <= max) given.set(head[1], Number(answer[1]));
  }
  return given;
}

const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);
const result = (text: string) => `- ${text}${LIMITS}`;
const missing = (name: string, count: number) => `- ${name}：未计分（漏答 ${count} 题）`;

function dimensions(
  items: Question[], given: Map<string, number>, max: number, nameFor: (key: string) => string, lines: string[],
) {
  const groups = new Map<string, Question[]>();
  for (const item of items) {
    const group = groups.get(item.key) ?? [];
    group.push(item);
    groups.set(item.key, group);
  }
  const complete = [];
  for (const [key, group] of groups) {
    const values = group.flatMap(({ id, reversed }) => {
      const value = given.get(id);
      return value === undefined ? [] : [reversed ? max + 1 - value : value];
    });
    if (values.length === group.length) complete.push({ key, score: sum(values), count: values.length });
    else lines.push(missing(nameFor(key), group.length - values.length));
  }
  return complete;
}

// Python 两位小数刚好在中点时舍入到偶数。能用二进制精确表示的中点都是 1/8 的奇数倍。
function signedFixed(value: number): string {
  const abs = Math.abs(value);
  const lower = Math.floor(abs * 100);
  const decimal = abs * 8 % 2 === 1 && lower % 2 === 0 ? (lower / 100).toFixed(2) : abs.toFixed(2);
  return (value < 0 ? "-" : "+") + decimal;
}

function parseScaleHeader(source: string): { text: string; kind: string } {
  const text = source.replace(/\r\n?/gu, "\n");
  const attrs = /^---[ \t]*\n([\s\S]*?)\n?^---[ \t]*$/mu.exec(text);
  const kind = (attrs?.index === 0 ? /^问卷[:：][ \t]*(.+)$/mu.exec(attrs[1])?.[1] ?? "" : "")
    .trim().replace(/^["']+|["']+$/gu, "");
  return { text, kind };
}

export function scoreScale(source: string): { text: string; flourishing: Flourishing | null } {
  const { text, kind } = parseScaleHeader(source);
  const form = FORMS.get(kind);
  if (!form) throw new Error(`无法识别问卷：${kind || "缺少问卷属性"}。请检查文件属性或用 make 生成当前版本。`);
  const items = questions(form);
  if (!items.length) throw new Error(`${kind} 原表待核对，暂不能计分。`);
  const max = form.data.选项.length;
  const given = answers(text, new Set(items.map(({ id }) => id)), max);
  const lines = [`## ${form.name}（答了 ${given.size}/${items.length} 题）`];
  const unanswered = items.filter(({ id }) => !given.has(id)).map(({ id }) => id);
  if (unanswered.length) lines.push(`- 没答的：${unanswered.join(", ")}`);

  let flourishing: Flourishing | null = null;
  if (kind === "TwIVI") {
    const complete = dimensions(items, given, max, (key) => key, lines);
    if (complete.length) {
      const mean = sum(given.values()) / given.size;
      lines.push("按「比你自己的平均重要多少」排序。");
      for (const { key, score, count } of complete.sort((a, b) => b.score / b.count - a.score / a.count)) {
        lines.push(result(`${key}：${signedFixed(score / count - mean)}｜依据：TwIVI`));
      }
    }
  } else {
    const score = sum(given.values());
    const totalMax = items.length * max;
    const line = result(`${FS_NAME}：${score} / ${totalMax}`);
    flourishing = {
      total: unanswered.length ? null : { score, max: totalMax, line },
      items: items.map(({ id, prompt }) => ({ id, text: prompt, score: given.get(id) ?? null, max })),
    };
    lines.push(flourishing.total?.line ?? missing(FS_NAME, unanswered.length));
    for (const item of flourishing.items) {
      const value = item.score === null ? "漏答" : `${item.score} / ${item.max}`;
      lines.push(`  - ${item.id} · ${item.text}：${value}`);
    }
  }
  return { text: lines.join("\n"), flourishing };
}

/** 画像问卷（TwIVI 价值观）写进 画像.md 的分数行，按 整理/11 画像/索引.md 的格式；没答全的维度不写。不是画像问卷返回 null */
export function portraitScores(source: string, date: string): { kind: "TwIVI"; lines: string[]; missing: number } | null {
  const { text, kind } = parseScaleHeader(source);
  if (kind !== "TwIVI") return null;
  const form = FORMS.get(kind)!;
  const items = questions(form);
  const max = form.data.选项.length;
  const given = answers(text, new Set(items.map(({ id }) => id)), max);
  const skipped: string[] = [];
  const tail = `｜把握：中｜${date}`;
  const complete = dimensions(items, given, max, (key) => key, skipped);
  if (!complete.length) return { kind, lines: [], missing: skipped.length };
  const mean = sum(given.values()) / given.size;
  const lines = complete.sort((a, b) => b.score / b.count - a.score / a.count)
    .map(({ key, score, count }) => `- ${key}：${signedFixed(score / count - mean)}${tail}｜依据：TwIVI｜自译，无中文常模`);
  return { kind, lines, missing: skipped.length };
}
