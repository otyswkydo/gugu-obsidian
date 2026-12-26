import { infoTip } from "../ui/info";
import { openPath } from "../ui/open";
import { snapList } from "../ui/snapWindow";
import { Notice, setIcon } from "obsidian";
import type { CardContext } from "../cards";
import type { AiHub, AiLog } from "./hub";
import { quotaReset } from "./doctor";
import { lostCount } from "./lostText";

const secs = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
};

/** 写成人话以后，命令行的原话收进 ⓘ；已经照原话写的不重复放 */
function rawTip(el: HTMLElement, log: AiLog | null) {
  const r = log?.result;
  if (r?.raw && r.raw !== r.error) infoTip(el, r.raw, "报错原文");
}

/** AI 没登录：三步，一次只有一个主按钮。① 打开登录（终端里打开选的那个 AI）② 在终端里登录，插件每 5 秒查一次
 *  ③ 已连接，自动重跑刚才那件事。做完的步骤打勾，当前那一步高亮。额度用完：写恢复时间，「再试一次」。找不到命令：说清楚，「再试一次」。 */
function healthBlock(panel: HTMLElement, hub: AiHub, kind: string, detail: string) {
  const box = panel.createDiv({ cls: "lh-ai-health", attr: { role: "status" } });
  if (kind === "region" && hub.login.step !== 3) {
    rawTip(box.createDiv({ cls: "lh-ai-health-title", text: "当前网络所在地区用不了" }), hub.log);
    box.createDiv({ cls: "lh-meta", text: "换到支持的地区再试一次。" });
    const again = box.createDiv({ cls: "lh-btns" }).createEl("button", { cls: "ls-btn-primary", text: "再试一次" });
    again.onclick = () => void hub.retry();
    return;
  }
  if (kind === "quota" && hub.login.step !== 3) {
    rawTip(box.createDiv({ cls: "lh-ai-health-title", text: "AI 额度用完了" }), hub.log);
    const reset = quotaReset(detail);
    box.createDiv({ cls: "lh-meta", text: reset ? `${reset} 恢复，到时再试一次。` : "额度恢复后再试一次。" });
    const again = box.createDiv({ cls: "lh-btns" }).createEl("button", { cls: "ls-btn-primary", text: "再试一次" });
    again.onclick = () => void hub.retry();
    return;
  }
  if (kind === "offline" && hub.login.step !== 3) {
    rawTip(box.createDiv({ cls: "lh-ai-health-title", text: "连不上 AI" }), hub.log);
    box.createDiv({ cls: "lh-meta", text: "可能是断网了，网络恢复后再试一次。" });
    const again = box.createDiv({ cls: "lh-btns" }).createEl("button", { cls: "ls-btn-primary", text: "再试一次" });
    again.onclick = () => void hub.retry();
    return;
  }
  if (kind !== "login" && hub.login.step !== 3) {
    box.createDiv({ cls: "lh-ai-health-title", text: "找不到 AI 命令" });
    infoTip(box.lastElementChild as HTMLElement, "这台电脑上没找到选的那个 AI 命令行。装好以后再试一次；装在别的地方的话，在插件设置里选「自定义命令」写完整路径。");
    const again = box.createDiv({ cls: "lh-btns" }).createEl("button", { cls: "ls-btn-primary", text: "再试一次" });
    again.onclick = () => void hub.retry();
    return;
  }
  const f = hub.login;
  box.createDiv({ cls: "lh-ai-health-title", text: f.step === 3 ? "已连接" : "AI 还没登录，登录一次就好" });
  const steps = box.createEl("ol", { cls: "lh-steps" });
  const step = (n: 1 | 2 | 3, title: string) => {
    const li = steps.createEl("li", { cls: "lh-step" + (f.step > n ? " is-done" : f.step === n ? " is-current" : "") });
    const mark = li.createSpan({ cls: "lh-step-mark" });
    if (f.step > n) setIcon(mark, "check");
    else mark.setText(String(n));
    const body = li.createDiv({ cls: "lh-step-body" });
    body.createDiv({ cls: "lh-step-title", text: title });
    return body;
  };
  // ① 打开登录
  const s1 = step(1, f.step > 1 ? "终端已打开" : "打开登录");
  if (f.step === 1) {
    s1.createDiv({ cls: "lh-meta", text: "会打开「终端」并运行 AI 的登录。" });
    const open = s1.createEl("button", { cls: "ls-btn-primary", text: "打开登录" });
    open.onclick = async () => {
      open.disabled = true;
      open.setText("终端已打开");
      try {
        await hub.openLogin();
      } catch (e) {
        open.disabled = false;
        open.setText("打开登录");
        new Notice("打开终端失败：" + (e as Error).message);
      }
    };
  }
  // ② 在终端里登录
  const s2 = step(2, "在终端登录");
  if (f.step === 2) {
    if (f.gaveUp) s2.createDiv({ cls: "lh-meta", text: "连接超时。登录后点「已登录」" });
    const row = s2.createDiv({ cls: "lh-btns" });
    const done = row.createEl("button", { cls: "ls-btn-primary", text: "已登录" });
    done.onclick = async () => {
      done.disabled = true;
      done.setText("检查中…");
      if (!(await hub.checkNow())) {
        done.disabled = false;
        done.setText("已登录");
        new Notice("连接失败：在终端里登录完再点一次");
      }
    };
    const reopen = row.createEl("button", { cls: "ls-btn-text", text: "重开终端" });
    const wait = Math.max(0, 6000 - (Date.now() - (f.openedAt ?? 0)));
    reopen.disabled = wait > 0;
    if (wait > 0) window.setTimeout(() => (reopen.disabled = false), wait);
    reopen.onclick = () => void hub.openLogin();
  }
  // ③ 已连接
  const s3 = step(3, "已连接");
  if (f.step === 3) s3.createDiv({ cls: "lh-meta", text: "马上接着做刚才那件事。" });
}

/** 「修格式」动作的参数：一行写完，每个文件「路径（原因、原因）」，用；分开 */
function fixFormatParam(byFile: Map<string, string[]>) {
  return [...byFile].map(([path, reasons]) => `${path}（${reasons.join("、")}）`).join("；");
}

export function drawPanel(panel: HTMLElement, ctx: CardContext, hub: AiHub, log: AiLog | null) {
  panel.empty();
  const h = hub.health;
  const connecting = hub.login.step === 3;
  panel.toggleClass("is-hidden", !log && !h && !connecting);
  if (h || connecting) healthBlock(panel, hub, h?.kind ?? "login", h?.detail ?? "");
  if (!log) return;
  const r = log.result;
  const head = panel.createDiv({ cls: "lh-ai-head" });
  const state = !r ? "is-running" : !r.ok ? "is-fail" : log.validation?.length || log.guard?.length || log.lost?.length ? "is-warn" : "is-ok";
  head.createSpan({ cls: `lh-ai-dot ${state}` });
  head.createSpan({ cls: "lh-ai-title", text: !r ? `正在${log.action}` : r.ok ? `${log.action}已完成` : `${log.action}失败` });
  const status = head.createSpan({ cls: "lh-meta lh-ai-elapsed" });
  const paintTime = () => status.setText(!r ? secs(Date.now() - log.started) : "");
  paintTime();
  if (!r) {
    const tick = window.setInterval(() => (panel.isConnected && !log.result ? paintTime() : window.clearInterval(tick)), 1000);
    const stop = head.createEl("button", { cls: "ls-btn-text", text: "停止" });
    stop.onclick = () => hub.cancel();
  } else {
    const close = head.createEl("button", { cls: "ls-btn-icon lh-ai-close", attr: { "aria-label": "收起" } });
    setIcon(close, "x");
    close.onclick = () => {
      hub.log = null;
      drawPanel(panel, ctx, hub, null);
    };
  }
  // 守护问题始终优先显示。
  if (log.guard?.length) {
    const g = panel.createDiv({ cls: "lh-ai-guard", attr: { role: "status" } });
    g.createDiv({ cls: "lh-ai-guard-head", text: `我的/ 里有 ${log.guard.length} 个文件的正文改得比允许的多，看一眼：` });
    // 和下面「格式没过检查」同一种行：文件名一行、原因一行
    snapList(g, log.guard, (g, f) => {
      const row = g.createDiv({ cls: "lh-ai-guard-row" });
      const a = row.createEl("button", { cls: "lh-ai-guard-link", text: f.path });
      a.onclick = () => openPath(ctx.app, f.path);
      if (f.reason) row.createDiv({ cls: "lh-ai-guard-reason", text: f.reason });
    });
    g.createDiv({ cls: "lh-meta", text: "要还原：Obsidian 的「文件恢复」或备份。" });
  }
  // 移进废纸篓的收件箱笔记里，没找到搬去哪的句子：只提示，用户自己看要不要捞
  if (log.lost?.length) {
    const box = panel.createDiv({ cls: "lh-ai-guard", attr: { role: "status" } });
    box.createDiv({ cls: "lh-ai-guard-head", text: `有 ${lostCount(log)} 句原话没找到搬去哪` });
    snapList(box, log.lost, (box, { path, texts }) => {
      const row = box.createDiv({ cls: "lh-ai-guard-row" });
      row.createSpan({ text: path.split("/").pop()!.replace(/\.md$/, "") });
      for (const t of texts) row.createDiv({ cls: "lh-ai-guard-reason", text: `「${t}」` });
    });
    box.createDiv({ cls: "lh-meta", text: "可能只是改写了。原笔记在废纸篓里。" });
  }
  if (log.validation?.length) {
    const byFile = new Map<string, string[]>();
    for (const { path, reason } of log.validation) {
      const reasons = byFile.get(path) ?? [];
      reasons.push(reason);
      byFile.set(path, reasons);
    }
    const group = panel.createDiv({ cls: "lh-ai-guard", attr: { role: "status" } });
    group.createDiv({ cls: "lh-ai-guard-head", text: `${byFile.size} 个文件格式没过检查` });
    // 「让 AI 修格式」不被挤出弹层
    const rows = [...byFile];
    const renderRow = ([path, reasons]: [string, string[]], parent: HTMLElement = group) => {
      const row = parent.createDiv({ cls: "lh-ai-guard-row" });
      const link = row.createEl("button", { cls: "lh-ai-guard-link", text: path.split("/").slice(-2).join("/") });
      link.onclick = () => openPath(ctx.app, path);
      row.createDiv({ cls: "lh-ai-guard-reason", text: reasons.join("、") });
    };
    snapList(group, rows, (parent, row) => renderRow(row, parent));
    // 写 → 查 → 修：修完插件照常再查一遍
    if (r && !hub.busy) {
      const fix = group.createEl("button", { cls: "ls-btn", text: "让 AI 修格式" });
      fix.onclick = () => {
        fix.disabled = true;
        void hub.request("修格式", fixFormatParam(byFile)).catch((e) => new Notice("没能交给 AI：" + (e as Error).message));
      };
    }
  }
  // 插件当场改好的（类型、周、季度）：只报个数和改了哪几种属性，文件在下面的改动列表里
  if (log.fixed?.length) {
    const keys = [...new Set(log.fixed.map(({ reason }) => /属性「(.+?)」/.exec(reason)?.[1] ?? reason))];
    panel.createDiv({ cls: "lh-meta", text: `已自动改好 ${log.fixed.length} 处格式（${keys.join("、")}）` });
  }
  // null = 这次该检查却没检查成（脚本出错、被这次 AI 改过）；undefined = 不用检查
  if (log.validation === null) panel.createDiv({ cls: "lh-meta", text: "格式检查没跑成，这次写的文件没检查。" });
  if (log.added?.length) {
    const group = panel.createDiv({ cls: "lh-ai-added" });
    group.createDiv({ cls: "lh-meta", text: `我的/ 新增了 ${log.added.length} 处内容` });
    snapList(group, log.added, (group, { path }) => {
      const row = group.createDiv({ cls: "lh-ai-added-row" });
      const link = row.createEl("button", { cls: "ls-btn-text lh-link-text", text: path });
      link.onclick = () => openPath(ctx.app, path);
    });
  }
  if (!r) {
    const step = [...log.events].reverse().find((e) => e.kind === "tool");
    if (step) panel.createDiv({ cls: "lh-ai-step lh-meta", text: step.text });
  } else if (!r.ok && h?.kind !== "quota" && h?.kind !== "offline" && h?.kind !== "region") {
    // 额度用完、断网、地区用不了的原因上面那块已经写了，这里不重复
    const reason = r.error || [...log.events].reverse().find((e) => e.kind === "error")?.text || "执行失败";
    rawTip(panel.createDiv({ cls: "lh-ai-error", text: reason }), log);
    // 没做完的那件还留在队里：在这里重试（答完一轮的批改也只在这里重试）；没登录、找不到命令时上面那块已有「再试一次」
    const failed = !h && hub.queue.jobs.find((j) => j.status === "失败" && j.action === log.action && j.param === log.param);
    if (failed) {
      const again = panel.createDiv({ cls: "lh-btns" }).createEl("button", { cls: "ls-btn", text: "重试" });
      again.onclick = () => {
        again.disabled = true;
        hub.retryJob(failed.id);
      };
    }
  } else if (log.changes.length) {
    // 没过格式检查的文件已在上方黄底块列出并可直接点开，下方只展示其余改动，避免同一文件重复出现
    const invalidPaths = new Set(log.validation?.map((v) => v.path) ?? []);
    const otherChanges = log.changes.filter((change) => !invalidPaths.has(change.path));
    if (otherChanges.length) {
      if (invalidPaths.size) panel.createDiv({ cls: "lh-ai-section-label", text: "其他改动的文件" });
      const list = panel.createDiv({ cls: "lh-ai-files" });
      const renderChange = (change: AiLog["changes"][number], parent: HTMLElement = list) => {
        const row = parent.createDiv({ cls: `lh-ai-file${change.kind === "删除" ? " is-deleted" : " is-clickable"}` });
        const icon = row.createSpan({ cls: "lh-ai-file-icon" });
        setIcon(icon, ({ 新建: "file-plus", 修改: "file-pen", 删除: "file-x", 改名: "file-symlink" } as const)[change.kind]);
        const path = change.path.split("/");
        const label = row.createDiv({ cls: "lh-ai-file-label" });
        label.createDiv({ cls: "lh-ai-file-name", text: change.kind === "改名" ? `${change.from?.split("/").pop() ?? ""} → ${path.pop()}` : path.pop()! });
        label.createDiv({ cls: "lh-ai-file-folder", text: path.join("/") || "库" });
        if (change.kind !== "删除") row.onclick = () => openPath(ctx.app, change.path);
      };
      snapList(list, otherChanges, (parent, change) => renderChange(change, parent));
    }
  } else if (r?.ok && r.result.trim()) {
    // 没改文件但说了话：多半是停下来交代原因（危机信号、没什么可挂的），原话给用户看，不能只写「没有改文件」
    panel.createDiv({ cls: "lh-ai-reply", text: r.result.trim() });
  } else panel.createDiv({ cls: "ls-empty", text: "没有改文件" });
}
