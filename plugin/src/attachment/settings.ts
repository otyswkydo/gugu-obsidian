import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ATTACH_DEFAULTS, type AttachSettings } from "./naming";

export function loadSettings(vault: string): AttachSettings {
  try {
    const data = JSON.parse(readFileSync(join(vault, ".obsidian/plugins/gugu/data.json"), "utf8"));
    return {
      attachManage: data?.attachManage !== false,
      imageName: typeof data?.imageName === "string" && data.imageName ? data.imageName : ATTACH_DEFAULTS.imageName,
      fileName: typeof data?.fileName === "string" && data.fileName ? data.fileName : ATTACH_DEFAULTS.fileName,
    };
  } catch {
    return { ...ATTACH_DEFAULTS };
  }
}
