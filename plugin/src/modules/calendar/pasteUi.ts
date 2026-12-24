// 今天顶上的输入框：识别到日程，下面出一行「加到日历：12/5 8:20–9:50 科目三考试」。
//   点一下：写进插件自己的苹果日历（没连就给「连接」开小弹窗；没开「写进苹果日历」就说明，给「开启并添加」），整条短信放进备注；
//   和哪个在做的项目有关（科目三 → 学车），就在那个项目的日志里记一行。
import { slashDate } from "../../day";
import { Notice, setIcon } from "obsidian";
import type { CardContext } from "../../cards";
import { projectService } from "../projects/service";
import { appendLog, logPath } from "../projects/logfile";
import { looksLikeEvent, matchProject, suggestEvent, type Pasted } from "./paste";
import { addPasted } from "./service";
import { calendarOf } from "./index";
import { openConnectCalendar } from "./connectUi";

const pastedLabel = (p: Pasted) => {
  const first = slashDate(p.date), last = slashDate(p.endDate);
  if (p.allDay) return `${p.date === p.endDate ? first : `${first}–${last}`} 全天 ${p.title}`;
  return `${first} ${p.start}–${p.date === p.endDate ? "" : `${last} `}${p.end} ${p.title}`;
};

async function doingTexts(ctx: CardContext) {
  const out: { path: string; name: string; texts: string[] }[] = [];
  for (const { path, project: p } of (await projectService(ctx.store).load()).doing) {
    const name = path.split("/").slice(-2)[0];
    out.push({ path, name, texts: [name, p.title, ...p.stages.map((s) => s.name), ...p.stages.flatMap((s) => s.actions.map((a) => a.text))] });
  }
  return out;
}

export function attachPasteSuggest(after: HTMLElement, box: HTMLTextAreaElement, ctx: CardContext) {
  const line = createDiv({ cls: "lh-paste is-hidden" });
  after.after(line);
  let cur: Pasted | null = null;
  let done = "";
  const paint = (msg?: { text: string; action?: [string, () => void] }) => {
    line.empty();
    line.toggleClass("is-hidden", !cur);
    if (!cur) return;
    const key = pastedLabel(cur);
    const b = line.createEl("button", { cls: "lh-paste-btn", attr: { "aria-label": `加到日历：${key}` } });
    setIcon(b.createSpan({ cls: "lh-paste-icon" }), done === key ? "calendar-check" : "calendar-plus");
    b.createSpan({ text: done === key ? "已加到日历：" : "加到日历：" });
    b.createSpan({ cls: "lh-paste-what", text: key });
    b.disabled = done === key;
    b.onclick = () => void add();
    if (msg) {
      const m = line.createDiv({ cls: "lh-paste-msg lh-meta", text: msg.text });
      if (msg.action) {
        const a = m.createEl("button", { cls: "ls-btn-text", text: msg.action[0] });
        a.onclick = msg.action[1];
      }
    }
  };
  const enableWrite = async () => {
    ctx.plugin.settings.writeAppleCal = true;
    await ctx.plugin.saveSettings();
    await add();
  };
  const add = async () => {
    if (!cur) return;
    const ev = cur;
    const s = calendarOf(ctx);
    const write = !!ctx.plugin.settings.writeAppleCal;
    if (!s.connected) return paint({ text: "未连接苹果日历", action: ["连接", () => openConnectCalendar(ctx, null, () => void add())] });
    if (!write) return paint({ text: "未开启写入苹果日历", action: ["开启并添加", () => void enableWrite()] });
    try {
      await addPasted(s, { ...ev, notes: box.value.trim() });
    } catch (e) {
      return paint({ text: "添加失败：" + (e as Error).message });
    }
    done = pastedLabel(ev);
    let extra = "";
    const ps = await doingTexts(ctx);
    const hit = matchProject(ev.title, ps);
    if (hit) {
      const name = ps.find((p) => p.path === hit)!.name;
      await ctx.store.update(logPath(hit), (c) => appendLog(c, ctx.today, `约好了 ${pastedLabel(ev)}（已加到日历）`, hit)).catch(() => false);
      extra = `，并记进「${name}」日志`;
    }
    new Notice(`已加到日历：${done}${extra}`);
    paint(extra ? { text: `已记进「${ps.find((p) => p.path === hit)!.name}」日志` } : undefined);
  };
  let t: number | null = null;
  box.addEventListener("input", (e) => {
    if (t !== null) window.clearTimeout(t);
    const parse = e instanceof InputEvent && e.inputType === "insertFromPaste" ? suggestEvent : looksLikeEvent;
    t = window.setTimeout(() => {
      cur = parse(box.value, ctx.today);
      paint();
    }, 120);
  });
}
