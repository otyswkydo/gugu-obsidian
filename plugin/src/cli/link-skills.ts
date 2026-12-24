import * as fs from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { linkSkills } from "../vault/linkSkills";
import { commandArgs } from "./io";

/** 把库里的技能链接进库根的 .claude/skills、.agents/skills（实现在 vault/linkSkills.ts，插件加载时也跑） */
export function runLinkSkills(args: string[]): string {
  const { vault } = commandArgs(args, 0, {}, "link-skills [--vault <库>]");
  return linkSkills(vault, { fs, path, home: homedir(), platform: process.platform }).join("\n");
}
