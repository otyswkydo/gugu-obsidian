import { Notice } from "obsidian";

/** 点了按钮先禁用，再做 fn；出错弹「保存失败：…」并恢复按钮。成功时不恢复（按钮多半随重画消失） */
export async function saveWith(btn: HTMLButtonElement, fn: () => Promise<unknown>): Promise<void> {
  btn.disabled = true;
  try {
    await fn();
  } catch (e) {
    new Notice("保存失败：" + (e as Error).message);
    btn.disabled = false;
  }
}
