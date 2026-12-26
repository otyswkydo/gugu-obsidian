// 一键更新的界面（ADR-0006）：更新弹窗、结果框、设置页「版本」、保留了你的版本的文件。
import { Component, MarkdownRenderer, Notice, Platform, type SettingGroup } from "obsidian";
import { enter, leave } from "../ui/leave";
import { TransientModal } from "../ui/modal";
import { pickFile } from "../ui/ownerWindow";
import { logicalToday, shortDate } from "../day";
import type { PluginHost } from "../host";
import { AdapterIO, CheckError, checkForUpdate, download, reloadPlugin, rollBack, runUpdate, type Host, type UpdateState } from "./updater";
import { adoptNew, conflictPath, lastBackup, markMergedByAi, pendingConflicts, readPackage, type BackupInfo, type Bytes } from "./core";
import type { Available } from "./release";
import { cmpVersion } from "./version";

const host = (p: PluginHost): Host => ({ app: p.app, store: p.store, plugin: p, aiBusy: () => p.ai.busy });
const langOf = (p: PluginHost) => p.vaultVersion?.lang ?? "zh";
/** 库里记的版本；没有记录（v1 之前的开发库）就看插件 */
const versionOf = (p: PluginHost) => p.vaultVersion?.version ?? p.manifest.version;
/** 查到的新版；库已经是这一版或更新了（别的电脑更新后同步过来）就不算 */
const availableOf = (p: PluginHost) => {
  const a = p.settings.update.available;
  return a && cmpVersion(a.version, versionOf(p)) > 0 ? a : null;
};

/** 更新弹窗：更新说明 → 确定后全自动；成功后记下版本、重载插件，重载后弹结果框 */
class UpdateModal extends TransientModal {
  private busy = false;
  constructor(private p: PluginHost, private src: { remote: Available } | { zip: Bytes; name: string }) {
    super(p.app, "keepOnRedraw");
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass("lh-update");
    let to: string;
    if ("remote" in this.src) {
      to = this.src.remote.version;
      this.setTitle(`更新到 ${to}`);
      // 限流时从另一条路查到的没有更新说明：整块不画
      if (this.src.remote.notes.length) {
        const notes = contentEl.createDiv({ cls: "lh-update-notes" });
        const comp = new Component();
        this.onClose = () => comp.unload();
        for (const n of this.src.remote.notes) {
          notes.createEl("h4", { text: n.version });
          void MarkdownRenderer.render(this.app, n.body || "（这一版没有写更新说明）", notes.createDiv(), "", comp);
        }
      }
    } else {
      try {
        to = readPackage(this.src.zip).info.version;
      } catch (e) {
        this.setTitle("用不了这个包");
        contentEl.createEl("p", { text: `「${this.src.name}」不是咕咕的发布包：${(e as Error).message}` });
        return this.focusContent();
      }
      this.setTitle(`从本地包更新到 ${to}`);
      contentEl.createEl("p", { cls: "lh-meta", text: this.src.name });
    }
    contentEl.createEl("p", { text: "更新前会自动备份，你改过的文件不会被覆盖。请先等同步完成，关掉手机和平板上的 Obsidian。" });
    const status = contentEl.createEl("p", { cls: "lh-update-status", attr: { "aria-live": "polite" } });
    const row = contentEl.createDiv({ cls: "modal-button-container" });
    const cancel = row.createEl("button", { cls: "ls-btn-text", text: "取消" });
    cancel.onclick = () => this.close();
    const go = row.createEl("button", { cls: "ls-btn-primary", text: "更新" });
    go.onclick = async () => {
      this.busy = true;
      go.disabled = cancel.disabled = true;
      try {
        if (this.p.ai.busy) throw new Error("AI 正在做事，等它做完再更新");
        const zip = "remote" in this.src ? (status.setText("下载更新包…"), await download(this.src.remote)) : this.src.zip;
        const r = await runUpdate(host(this.p), zip, to, (s) => status.setText(s));
        this.p.settings.update.justUpdated = r.version;
        this.p.settings.update.available = null;
        // 本地包不一定是最新的：重载后再查一次，查成了才写「已是最新」
        if (!("remote" in this.src)) this.p.settings.update.checked = "";
        await this.p.saveSettings();
        status.setText("重新加载插件…");
        this.busy = false;
        this.close();
        await reloadPlugin(host(this.p));
      } catch (e) {
        this.busy = false;
        status.setText(`没有更新：${(e as Error).message}。库没有改动。`);
        status.addClass("is-error");
        go.disabled = cancel.disabled = false;
      }
    };
    this.focusContent(go);
  }

  protected dismiss() {
    if (!this.busy) this.close();
  }
}

/** 一条保留了你的版本的文件：「改用新版」「交给 AI 合并」，不处理就是保留 */
function conflictRow(parent: HTMLElement, p: PluginHost, path: string, done: () => void) {
  const row = parent.createDiv({ cls: "lh-update-conflict" });
  row.createSpan({ cls: "lh-update-path", text: path });
  const io = new AdapterIO(p.app);
  const act = (label: string, fn: () => Promise<void>, ok: string, finished?: () => void) => {
    const b = row.createEl("button", { cls: "ls-btn", text: label });
    b.onclick = async () => {
      b.disabled = true;
      try {
        await fn();
        new Notice(ok);
        b.disabled = false;
        finished?.();
      } catch (e) {
        b.disabled = false;
        new Notice(`${label}失败：${(e as Error).message}`);
      }
    };
  };
  act("改用新版", () => adoptNew(io, path), `已改用新版：${path}`, done);
  act(
    "交给 AI 合并",
    async () => {
      const version = versionOf(p);
      const hub = p.ai;
      await hub.request("合并更新冲突", `要合并的文件：${path}；新版：${conflictPath(version, path)}`, async () => {
        await markMergedByAi(io, path, version);
        done();
      });
    },
    "已交给 AI 合并",
  );
}

/** 重载后的结果框：保留了你的版本的文件列出来；没有就只提示一句 */
class ResultModal extends TransientModal {
  constructor(private p: PluginHost, private version: string, private kept: string[]) {
    super(p.app, "keepOnRedraw");
  }
  onOpen() {
    this.setTitle(`已更新到 ${this.version}`);
    const { contentEl } = this;
    contentEl.addClass("lh-update");
    contentEl.createEl("p", { cls: "ls-modal-sub", text: "这些文件你和新版都改过，保留了你的版本。以后也能在设置「版本」里处理。" });
    const list = contentEl.createDiv({ cls: "lh-update-conflicts" });
    const draw = () => {
      list.empty();
      for (const path of this.kept) conflictRow(list, this.p, path, () => {
        this.kept = this.kept.filter((x) => x !== path);
        if (this.kept.length) draw();
        else this.close();
      });
    };
    draw();
    const row = contentEl.createDiv({ cls: "modal-button-container" });
    const ok = row.createEl("button", { cls: "ls-btn", text: "先保留" });
    ok.onclick = () => this.close();
    this.focusContent(ok);
  }
}

/** 重载后：刚更新过就弹结果（没有保留的文件就只提示一句） */
export async function afterUpdate(p: PluginHost) {
  const to = p.settings.update.justUpdated;
  if (!to) return;
  p.settings.update.justUpdated = null;
  await p.saveSettings();
  const kept = await pendingConflicts(new AdapterIO(p.app)).catch(() => []);
  if (kept.length) new ResultModal(p, to, kept).open();
  else new Notice(`已更新到 ${to}`);
}

/** 每天查一次新版（电脑端，断网不提示）；查到了重画主页，右上角出现「有更新」 */
export async function dailyCheck(p: PluginHost) {
  const before = availableOf(p)?.version;
  if (await checkForUpdate(p.settings.update, versionOf(p), langOf(p), true)) {
    lastFailure = null;
    await p.saveSettings();
    if (availableOf(p)?.version !== before) p.refreshHomes();
    if (shown?.el.isConnected) shown.redraw(); // 回退、换包后重载马上会查一次，设置正开着就跟着变
  }
}

/** 主页右上角的「有更新」：有新版才出现，放在 parent 最前面。主页重画时再叫一次：版本变了就换，没有新版了就收掉 */
export function updateButton(parent: HTMLElement, p: PluginHost, before: Node | null = parent.firstChild, animate = false) {
  const a = Platform.isDesktopApp ? availableOf(p) : null;
  const old = parent.querySelector<HTMLElement>(":scope > .lh-update-btn:not(.is-leaving)");
  if (old && old.dataset.version === a?.version) return;
  if (old && a) old.remove();
  else if (old) {
    old.addClass("is-leaving");
    void leave(old).then(() => old.remove());
  }
  if (!a) return;
  const b = parent.createEl("button", { cls: "ls-btn-text lh-update-btn", text: "有更新", attr: { "aria-label": `有更新：${a.version}`, "data-version": a.version } });
  if (before?.parentNode === parent) parent.insertBefore(b, before);
  b.onclick = () => new UpdateModal(p, { remote: a }).open(b);
  if (animate) enter(b);
}

/** 设置页「回退到」说明：新备份保留更新后用户改过的文件，旧备份没有哈希记录照旧提示 */
export function rollbackDesc(bk: Pick<BackupInfo, "to" | "hasHashes">): string {
  return bk.hasHashes
    ? `撤销更新 ${bk.to}。更新后你改过的文件不动。`
    : `撤销更新 ${bk.to}。更新后你改过的这些文件也会被换回去。`;
}

/** 回退成功后的提示文案：列出最多 5 个保留的文件，超出写「等 N 个」 */
export function rollbackNotice(from: string, kept: string[]): string {
  if (!kept.length) return `已回退到 ${from}`;
  const head = kept.slice(0, 5).join("、");
  const list = kept.length > 5 ? `${head} 等 ${kept.length} 个` : head;
  return `已回退到 ${from}。保留了更新后改过的文件：${list}`;
}

/** 上一次手动检查没查成的原因：设置页重画、关掉再开也还写着，查成了才清 */
let lastFailure: CheckError | null = null;
/** 设置里画着的「版本」一组 */
let shown: { el: HTMLElement; redraw: () => void } | null = null;

/** 「当前版本」下面那句：今天查成过才写「已是最新」；之前查的、这次没查成的只写上次的结果 */
export function checkedDesc(st: Pick<UpdateState, "checked">, available: string | null, failed: boolean, today: string): string {
  if (available) return `有新版 ${available}。`;
  if (!st.checked) return "每天自动检查一次。";
  const day = shortDate(st.checked, today);
  return failed || st.checked !== today ? `上次检查：${day}，当时没有新版。` : `${day} 检查过，已是最新。`;
}

/** 设置页「版本」 */
export function versionSettings(g: SettingGroup, p: PluginHost, redraw: () => void) {
  const cur = p.manifest.version;
  if (!Platform.isDesktopApp) {
    g.addSetting((s) => s.setName(`当前版本 ${cur}`).setDesc("在电脑上更新。手机同步后重开 Obsidian 生效。"));
    return;
  }
  shown = { el: g.listEl, redraw };
  const st = p.settings.update;
  const a = availableOf(p);
  g.addSetting((s) => {
    s.setName(`当前版本 ${cur}`);
    let status!: HTMLElement;
    const paint = () => {
      s.setDesc(checkedDesc(st, a?.version ?? null, !!lastFailure, logicalToday()));
      status = s.descEl.createDiv({ cls: "lh-set-status", attr: { role: "status" } });
      if (lastFailure && !a) status.setText(lastFailure.text(Date.now()));
    };
    paint();
    if (a) {
      s.addButton((b) => b.setButtonText(`更新到 ${a.version}`).setCta().onClick(() => new UpdateModal(p, { remote: a }).open(b.buttonEl)));
    } else
      s.addButton((b) =>
        b.setButtonText("检查更新").onClick(async () => {
          b.setDisabled(true);
          status.setText("检查中…");
          try {
            await checkForUpdate(st, versionOf(p), langOf(p), false);
            lastFailure = null;
            await p.saveSettings();
            p.refreshHomes();
            redraw();
          } catch (e) {
            lastFailure = e instanceof CheckError ? e : new CheckError(`没查成：${(e as Error).message}`);
            paint();
            b.setDisabled(false);
          }
        }),
      );
  });
  g.addSetting((s) =>
    s
      .setName("从本地包更新…")
      .setDesc("自动更新不成时，下载 gugu-vX-zh.zip 后选它。")
      .addButton((b) =>
        b.setButtonText("选择文件").onClick(() =>
          pickFile(b.buttonEl, ".zip", (f) =>
            void f.arrayBuffer().then((d) => new UpdateModal(p, { zip: new Uint8Array(d), name: f.name }).open(b.buttonEl)))),
      ),
  );
  const io = new AdapterIO(p.app);
  const backupSlot = g.listEl.createDiv();
  void lastBackup(io).then((bk) => {
    backupSlot.remove();
    if (!bk?.from) return;
    const from = bk.from;
    g.addSetting((s) => {
      s.setName(`回退到 ${from}`).setDesc(rollbackDesc(bk));
      const msg = s.descEl.createDiv({ cls: "lh-set-status" });
      s.addButton((b) =>
        b.setButtonText("回退").onClick(async () => {
          if (b.buttonEl.dataset.confirm !== "1") {
            b.buttonEl.dataset.confirm = "1";
            b.setButtonText(`确定回退到 ${from}`);
            return;
          }
          b.setDisabled(true);
          try {
            const res = await rollBack(host(p));
            st.available = null;
            st.checked = "";
            await p.saveSettings();
            new Notice(rollbackNotice(res.from ?? from, res.kept), res.kept.length ? 10_000 : undefined);
            await reloadPlugin(host(p));
          } catch (e) {
            msg.setText(`没有回退：${(e as Error).message}`);
            b.setDisabled(false);
          }
        }),
      );
    });
  });
  void pendingConflicts(io).then((paths) => {
    if (!paths.length) return;
    g.addSetting((s) => s.setName("保留了你的版本的文件").setDesc("你和新版都改过，不处理就用你的。"));
    const list = g.listEl.createDiv({ cls: "lh-update-conflicts" });
    for (const path of paths) conflictRow(list, p, path, redraw);
  });
}
