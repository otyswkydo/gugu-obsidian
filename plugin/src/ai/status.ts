// 右上角的 AI 状态（每一页都有）：没事时一个淡淡的图标；在跑时一个跳动的点 +「AI 整理笔记中」；
// 跑完打个勾「完成」，几秒后淡掉；没跑通、没登录是红点。点了弹出完整的进度、结果、停止、登录 / 再试一次。
// 跑完时如果弹层没开着，电脑右上角弹一条通知（人可能在别的页、别的文件里）。
import { Notice, setIcon, type App } from "obsidian";
import { noticeButton } from "../ui/noticeButton";
import { plannedProjectFromLog, startProjectWithSwap } from "../modules/projects/startAction";
import type { Store } from "../store";
import type { AiHub, AiLog } from "./hub";
import { lostCount } from "./lostText";
import { brief } from "./postRun";
import { popup, closePopup } from "../ui/popup";

type Draw = (panel: HTMLElement, log: AiLog | null) => void;

const noticed = new WeakSet<AiLog>();
let popOpen = false;
export interface FinishWatchDeps {
  app: App;
  store: Store;
  refresh: () => void;
}

/** 跑完时的通知：每次运行只发一次（不管开了几个主页）。新项目规划完变成排队时在通知上直接放「开工」按钮（决定 8） */
export function watchFinish(hub: AiHub, deps?: FinishWatchDeps) {
  return hub.on((log) => {
    const r = log?.result;
    if (!log || !r || noticed.has(log)) return;
    noticed.add(log);
    if (popOpen) return;
    const showDefault = () => {
      // 没改文件却留了话（停下来交代原因）：提示去看那句话
      const lost = lostCount(log);
      const said = r.ok && !log.changes.length && r.result.trim();
      new Notice(!r.ok ? `AI 没做完：${log.action}（点主页右上角看原因）` : said ? `AI 留了话：${log.action}（点主页右上角看）` : `AI 做完了：${log.action}${r.result.trim() ? `\n${brief(r.result)}` : ""}${lost ? `\n有 ${lost} 句原话没找到搬去哪（点主页右上角看）` : ""}`, 6000);
    };
    if (!r.ok || !deps) return showDefault();
    void plannedProjectFromLog(deps.store, log).then((planned) => {
      if (!planned) return showDefault();
      const msg = document.createDocumentFragment();
      msg.append(`项目「${planned.title}」规划好了 `);
      const start = noticeButton(msg, "开工");
      const notice = new Notice(msg, 10000);
      start.onclick = (e) => {
        e.stopPropagation();
        start.disabled = true;
        notice.hide();
        void startProjectWithSwap(deps, planned.path, planned.title, start);
      };
    }).catch(showDefault);
  });
}

export function mountAiStatus(parent: HTMLElement, hub: AiHub, draw: Draw): () => void {
  const btn = parent.createEl("button", { cls: "lh-ai-status is-idle", attr: { "aria-label": "AI 的状态" } });
  const icon = btn.createSpan({ cls: "lh-ai-status-icon" });
  const dot = btn.createSpan({ cls: "lh-ai-status-dot" });
  const label = btn.createSpan({ cls: "lh-ai-status-label" });
  let fade: number | null = null;
  let seen: AiLog | null = null; // 打开弹层看过的那次结果：红点不再一直挂着
  const paint = (log: AiLog | null) => {
    if (fade !== null) window.clearTimeout(fade);
    const h = hub.health;
    const r = log?.result;
    let state = "idle";
    let text = "";
    if (hub.login.step === 2) [state, text] = ["running", "等你登录"];
    else if (hub.login.step === 3) [state, text] = ["done", "已连接"];
    else if (h) [state, text] = ["fail", h.kind === "login" ? "AI 还没登录" : h.kind === "quota" ? "AI 额度用完了" : h.kind === "offline" ? "连不上 AI" : h.kind === "region" ? "所在地区用不了" : "找不到 AI"];
    else if (log && !r) [state, text] = ["running", `AI ${log.action}中`];
    else if (log && r && !r.ok && seen !== log) [state, text] = ["fail", "AI 没做完"];
    // 格式没过检查：一直挂着，点开弹层看过才收
    else if (log && r && log.validation?.length && seen !== log) [state, text] = ["fail", "格式有问题"];
    else if (log && r && r.ok && Date.now() - (log.started || 0) < 10 * 60_000 && seen !== log) {
      [state, text] = ["done", "完成"];
      fade = window.setTimeout(() => {
        seen = log;
        paint(hub.log);
      }, 5000);
    }
    btn.className = `lh-ai-status is-${state}`;
    icon.empty();
    setIcon(icon, state === "done" ? "check" : "sparkles");
    icon.toggleClass("is-hidden", state === "fail");
    dot.toggleClass("is-hidden", state === "idle" || state === "done");
    label.setText(text);
    label.toggleClass("is-hidden", !text);
    btn.setAttr("aria-label", text || "AI 现在没在做事");
  };
  paint(hub.log);
  const off = hub.on((log) => (btn.isConnected ? paint(log) : off()));
  btn.onclick = () => {
    const el = popup(btn, "lh-ai-pop", "AI 在做什么", (box) => {
      popOpen = true;
      const panel = box.createDiv({ cls: "lh-ai-panel" });
      const redraw = (log: AiLog | null) => {
        if (!panel.isConnected) return stop();
        draw(panel, log);
        if (!log && !hub.health) panel.createDiv({ cls: "lh-empty", text: "AI 现在没在做事" });
        panel.removeClass("is-hidden");
      };
      const stop = hub.on(redraw);
      redraw(hub.log);
      if (hub.log?.result) seen = hub.log;
      paint(hub.log);
    }, { alignEnd: true });
    // 弹层关掉时（点别处、Esc）记下来
    const mo = new MutationObserver(() => {
      if (!el.isConnected) {
        popOpen = false;
        mo.disconnect();
      }
    });
    mo.observe(document.body, { childList: true });
  };
  return () => {
    off();
    if (fade !== null) window.clearTimeout(fade);
    closePopup();
    btn.remove();
  };
}
