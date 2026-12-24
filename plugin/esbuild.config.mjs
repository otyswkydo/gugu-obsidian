import { wrapUpSection } from "./scripts/wrap-up-section.mjs";
import esbuild from "esbuild";
import builtins from "builtin-modules";
import { existsSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const prod = process.argv[2] === "production";
// 外部 AI 用的命令行：先打出 dist/cli.mjs，再压缩后内嵌进 main.js，由插件写到库的 .lifesystem/cli.mjs（src/ai/cliCopy.ts）。
// 选项改了要同步 test/cli/stats-cli.test.ts 里那一份。
await esbuild.build({
  entryPoints: ["src/cli/stats.ts"], bundle: true, platform: "node", format: "esm",
  target: "node20", banner: { js: "#!/usr/bin/env node" }, outfile: "dist/cli.mjs",
  logLevel: "info", sourcemap: false, treeShaking: true,
});
const cli = gzipSync(readFileSync("dist/cli.mjs"), { level: 9 }).toString("base64");
const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtins],
  format: "cjs",
  target: "es2020",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  minify: prod,
  treeShaking: true,
  define: { __LIFESYSTEM_CLI__: JSON.stringify(cli), __WRAP_UP_NOTE__: JSON.stringify(wrapUpSection()) },
  outfile: "main.js",
});
// Obsidian 只读根目录 styles.css；源码在 src/styles/，按 index.css 的 @import 顺序打包。
const cssOptions = { entryPoints: ["src/styles/index.css"], bundle: true, outfile: "styles.css", logLevel: "info" };
if (prod) {
  await ctx.rebuild();
  await esbuild.build(cssOptions);
  const tool = (entry, name) => esbuild.build({
    entryPoints: [entry], bundle: true, platform: "node", format: "esm",
    target: "node20", outfile: `dist/${name}.mjs`, logLevel: "info", sourcemap: false,
  });
  await tool("src/cli/upgrade.ts", "lifesystem-upgrade");
  // 作者自己用的：打安装包、旧库从 lifesystem-homepage 搬到 gugu。公开仓库里没有这两个文件，跳过
  for (const [entry, name] of [["scripts/release.ts", "lifesystem-release"], ["scripts/move-to-gugu.ts", "move-to-gugu"]])
    if (existsSync(entry)) await tool(entry, name);
  process.exit(0);
} else {
  // dev：cli 只在启动时打一次，改了 src/cli 要重启 npm run dev
  await ctx.watch(); await (await esbuild.context(cssOptions)).watch();
}
