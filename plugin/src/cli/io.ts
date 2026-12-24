import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import { logicalToday } from "../day";

export function commandArgs<T extends ParseArgsOptionsConfig>(args: string[], count: number | "1+", options: T, usage: string) {
  const { values, positionals, tokens } = parseArgs({
    args, tokens: true, allowPositionals: true,
    options: { ...options, today: { type: "string" as const }, vault: { type: "string" as const, default: process.cwd() } },
  });
  if (count === "1+" ? !positionals.length : positionals.length !== count) throw new Error(`用法：${usage}`);
  const today = (values as { today?: string }).today ?? logicalToday();
  return { values, positionals, tokens, today, vault: resolve((values as { vault: string }).vault) };
}

export function intOption(value: string, name: string): number {
  if (!/^[+-]?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`${name} 必须是整数`);
  return Number(value);
}

export type ReadFile = (path: string) => string | null;
export const diskRead: ReadFile = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
export type WriteFile = (path: string, text: string) => void;
export const diskWrite: WriteFile = (p, text) => writeFileSync(p, text, "utf8");
