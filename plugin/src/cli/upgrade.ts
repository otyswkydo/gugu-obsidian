import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { apply, plan, readPackage, undoLast, UpgradeError } from "../upgrade/core";
import { vaultIO } from "./vaultIO";

async function main([cmd, ...args]: string[]) {
  const { values } = parseArgs({ args, options: { vault: { type: "string" }, zip: { type: "string" }, "plugin-dir": { type: "string" } } });
  if (!values.vault || !["undo", "apply", "preview"].includes(cmd)) throw new UpgradeError("用法：preview/apply --vault <库> --zip <包>，或 undo --vault <库>");
  const io = await vaultIO(values.vault);
  if (cmd === "undo") { console.log("已回退到", (await undoLast(io)).from ?? "未记录版本"); return; }
  if (!values.zip) throw new UpgradeError("--zip 必填");
  const pkg = readPackage(await readFile(values.zip));
  const opts = { pluginDir: values["plugin-dir"] ?? ".obsidian/plugins/gugu" };
  const result = cmd === "apply" ? (await apply(io, pkg, opts)).plan : await plan(io, pkg, opts);
  for (const e of result.entries) console.log([e.outcome, e.reason, e.path].filter(Boolean).join("\t"));
  for (const p of result.plugin) console.log("plugin\t" + p);
}
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = 1; });
}
