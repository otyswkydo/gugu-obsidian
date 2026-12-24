import { Notice, type App } from "obsidian";
import { openVaultFolder, vaultBase } from "../desktopCommand";
import { P } from "../paths";

/** 电脑上打开导入文件夹，没有就先建；手机上提示路径。 */
export async function revealImportFolder(app: App) {
  const base = vaultBase(app);
  if (!base) return void new Notice(`把旧材料放进 ${P.importDir}/`);
  if (!app.vault.getFolderByPath(P.importDir)) await app.vault.createFolder(P.importDir);
  await openVaultFolder(app, P.importDir);
}
