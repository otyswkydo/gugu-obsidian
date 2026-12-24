import { FileSystemAdapter, Notice, Platform, type App } from "obsidian";

export function nodeRequire<T>(name: string): T {
  if (!Platform.isDesktopApp) throw new Error("仅桌面端可用");
  return (window as unknown as { require: NodeRequire }).require(name);
}

export function vaultBase(app: App): string | undefined {
  if (!Platform.isDesktopApp) return;
  const adapter = app.vault.adapter;
  if (adapter instanceof FileSystemAdapter) return adapter.getBasePath();
}

/** 在访达或资源管理器里选中文件。 */
export function revealPath(app: App, vaultPath: string) {
  const base = vaultBase(app);
  if (!base) return;
  const { shell } = nodeRequire<{ shell: { showItemInFolder(path: string): void } }>("electron");
  shell.showItemInFolder(`${base}/${vaultPath}`);
}

/** 用访达（资源管理器）打开库里的一个文件夹 */
export async function openVaultFolder(app: App, vaultFolder: string) {
  const base = vaultBase(app);
  if (!base) return;
  const { shell } = nodeRequire<{ shell: { openPath(path: string): Promise<string> } }>("electron");
  const err = await shell.openPath(`${base}/${vaultFolder}`);
  if (err) new Notice("没能打开文件夹：" + err);
}

export function execCommand(cmd: string, args: string[], timeout = 120000): Promise<string> {
  const cp = nodeRequire<typeof import("child_process")>("child_process");
  return new Promise((resolve, reject) => cp.execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, out) => err ? reject(err) : resolve(out)));
}

/** Terminal 启动时清掉已打开的脚本；启动失败由插件清理。 */
export async function openTerminalScript(name: string, script: string) {
  const fs = nodeRequire<typeof import("fs")>("fs");
  const os = nodeRequire<typeof import("os")>("os");
  const dir = fs.mkdtempSync(os.tmpdir() + "/lifesystem-terminal-");
  const file = dir + "/" + name + ".command";
  try {
    const cleanup = '\n/bin/rm -f -- "$0"\n/bin/rmdir -- "${0:h}"';
    fs.writeFileSync(file, script.replace("\n", cleanup + "\n"), { mode: 0o700, flag: "wx" });
    await execCommand("/usr/bin/open", ["-a", "Terminal", file]);
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}
