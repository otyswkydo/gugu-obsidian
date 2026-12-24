import * as fs from "node:fs";
import * as path from "node:path";
import { commandArgs } from "./io";
import { refreshTopics } from "../vault/topicsBuilder";
import { buildIndexes } from "../vault/indexBuilder";

export async function runIndex(args: string[]) {
  if (args.includes("--help") || args.includes("-h")) return { text: "用法：node .lifesystem/cli.mjs index [--vault <库>] [--check]\n--check 只列出过期的索引，有过期时退出码为 1。", code: 0 };
  const { vault: base, values: { check } } = commandArgs(args, 0, { check: { type: "boolean" } }, "index [--check]");
  const changed = await buildIndexes({ base, fs, path }, check);
  return { text: (check ? "过期：" : "已更新：") + (changed.join("、") || "无"), code: check && changed.length ? 1 : 0 };
}

export async function runTopics(args: string[]): Promise<string> {
  const { vault, values } = commandArgs(args, 0, { help: { type: "boolean", short: "h" } }, "topics [--vault <库>]");
  if (values.help) return "用法：node .lifesystem/cli.mjs topics [--vault <库>]";
  return refreshTopics(vault, fs, path);
}
