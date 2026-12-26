import { openRecord } from "../../ui/recordModal";
import { infoTip } from "../../ui/info";
import { openPath } from "../../ui/open";
import { aiButton } from "../../ui/aiButton";
import { snapList } from "../../ui/snapWindow";
import { emptyBlock, noteBlock, pager, swapIn, swapTo, talkBlock, threadCard, writeButton } from "../../ui/threadCard";
// 方向页顶部的「开放问题」卡：和想法卡同一个骨架（ui/threadCard.ts），卡头「‹ k/N ›」一条一条翻；
// 卡里标题、AI 出的问题，小窗里 AI 的看法和之前写过的，卡底「写下想法」；落地／解开／放下在 ⋯ 里；
// 卡头「挂开放问题」「已结束 N」。逻辑在 openq.ts。
import { Notice, setIcon } from "obsidian";
import { shortDate } from "../../day";
import type { CardContext } from "../../cards";
import { readDeviceState, updateDeviceState } from "../../deviceState";
import { isSheet, popup } from "../../ui/popup";
import { tooltip } from "../../ui/tooltip";
import { saveDiary } from "../capture";
import { DESTINATIONS, DROP_REASONS, SOLVED_REASONS, answerOpenQ, answeredQs, nextPending, endOpenQ, OQ_LIMIT, hasDot, listOpen, loadOpenQs, nextPriority, oqTitle, rehangOpenQ, setPriority, splitVisible, type OpenQ, type SeenViews } from "./openq";

const fail = (e: unknown) => new Notice(e instanceof Error ? e.message : String(e));

/** 满 12 条：列出挂着的，让用户先放下一条，或请 AI 合并。quote 是要挂的新问题（日记里那一条的引用），after 是放下一条后接着做的事 */
function fullPopup(anchor: HTMLElement, ctx: CardContext, open: OpenQ[], quote: string, after?: () => void) {
  popup(anchor, "lh-oq-pop", "挂满了", (el, close) => {
    el.createDiv({ cls: "lh-meta", text: "已挂满 12 条。请放下一条或合并相近的问题" });
    for (const q of open) {
      const row = el.createDiv({ cls: "lh-item" });
      row.createSpan({ cls: "lh-item-label", text: oqTitle(q) });
      const b = row.createEl("button", { cls: "ls-btn-text", text: "放下…", attr: { type: "button" } });
      b.onclick = () => {
        close();
        endPopup(b, ctx, q, "放下", after);
      };
    }
    aiButton(el, "交给 AI", "找出可以合并的开放问题并请你确认", () => ctx.ai("合并开放问题", quote), { className: "ls-btn-primary" });
  });
}

/** AI 提议落地时写的去向 */
const landDest = (q: OpenQ) => (q.proposal?.state === "落地" ? q.proposal.dest : "");

/** 选原因（解开、放下）再补一句，插件直接写；AI 提议过同一结局的，预先选好它的原因 */
function endPopup(anchor: HTMLElement, ctx: CardContext, q: OpenQ, state: "解开" | "放下", after?: () => void) {
  const reasons = state === "解开" ? SOLVED_REASONS : DROP_REASONS;
  popup(anchor, "lh-oq-pop", state, (el, close) => {
    el.createDiv({ cls: "lh-popup-title", text: state });
    el.createDiv({ cls: "lh-meta", text: "选一个原因" });
    let reason = "";
    const hint = state === "放下" ? "接下来想做什么（选填）" : "补一句话（选填）";
    const note = el.createEl("input", { attr: { type: "text", placeholder: hint, "aria-label": hint } });
    const foot = createDiv({ cls: "lh-oq-pop-foot" });
    foot.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } }).onclick = () => close();
    const ok = foot.createEl("button", { cls: "ls-btn-primary", text: "记下", attr: { type: "button", disabled: "" } });
    for (const r of reasons) {
      const label = el.createEl("label", { cls: "lh-oq-reason" });
      const radio = label.createEl("input", { attr: { type: "radio", name: "oq-reason" } });
      if (q.proposal?.state === state && q.proposal.reason === r) {
        radio.checked = true;
        reason = r;
        ok.disabled = false;
      }
      label.createSpan({ text: r });
      radio.onchange = () => {
        reason = r;
        ok.disabled = false;
      };
    }
    el.appendChild(note);
    el.appendChild(foot);
    ok.onclick = async () => {
      if (!reason) return;
      try {
        await endOpenQ(ctx.store, q.path, state, { today: ctx.today, reason, note: note.value });
        close();
        ctx.refresh();
        after?.();
      } catch (e) {
        fail(e);
      }
    };
  }, { sheet: isSheet() });
}

/** 已结束浮层：按落地、解开、放下分组，每条可重新挂上 */
function endedRows(parent: HTMLElement, anchor: HTMLElement, ctx: CardContext, ended: OpenQ[], close: () => void) {
  // 按去向分组，每组前面一个小标题；先露 3 条，其余收进「再显示 N 条」（小标题跟着收进去）
  const rows = (["落地", "解开", "放下"] as const).flatMap((state) => ended.filter((q) => q.state === state));
  snapList(parent, rows, (parent, q, i) => {
    if (i === 0 || rows[i - 1].state !== q.state) parent.createEl("h3", { text: q.state });
    {
      const row = parent.createDiv({ cls: "lh-oq-ended-row" });
      const main = row.createDiv();
      main.createEl("strong", { text: oqTitle(q) });
      const detail = [q.ended && shortDate(q.ended, ctx.today), q.reason || q.to].filter(Boolean).join("　");
      if (detail) main.createDiv({ cls: "lh-oq-ended-detail", text: detail });
      const b = row.createEl("button", { cls: "ls-btn-text", text: "重新挂上", attr: { type: "button" } });
      b.onclick = async () => {
        b.disabled = true;
        try {
          const r = await rehangOpenQ(ctx.store, q.path, ctx.today);
          close();
          if (r.ok) ctx.refresh();
          else fullPopup(anchor, ctx, r.open, "");
        } catch (e) {
          b.disabled = false;
          fail(e);
        }
      };
    }
  });
}

/** 看过的看法版本存在库里 .lifesystem/state.json：文件名 → 看过时的 看法更新 日期 */
const loadSeen = async (ctx: CardContext): Promise<SeenViews> =>
  (await readDeviceState(ctx.app, { readOnly: Boolean(ctx.plugin.store.readOnly || ctx.plugin.lock) })).openqSeen ?? {};

/** 正在看的那一条（路径），重画后保持；答完一题跳到下一条还有题的 */
let current: string | null = null;

/** 看过这条的看法：记进 .lifesystem/state.json，小点下次不再出 */
function markSeen(ctx: CardContext, q: OpenQ, seen: SeenViews) {
  const viewUpdated = q.viewUpdated;
  if (!viewUpdated || seen[q.name] === viewUpdated) return;
  seen[q.name] = viewUpdated;
  if (ctx.plugin.store.readOnly || ctx.plugin.lock) return;
  void updateDeviceState(ctx.app, (st) => {
    const prev = st.openqSeen?.[q.name];
    if (!prev || viewUpdated > prev) st.openqSeen = { ...st.openqSeen, [q.name]: viewUpdated };
  }).catch((e) => console.error("[咕咕] 保存开放问题已读", e));
}

/** 一条开放问题：和想法卡同一个骨架。标题行右边小点、优先级、⋯；问题是 AI 出的「继续思考」；小窗里 AI 的看法和之前写过的 */
async function card(el: HTMLElement, ctx: CardContext, q: OpenQ, seen: SeenViews) {
  const question = q.pending[0];
  // 小点：实心 = 有题没答，空心圈 = 看法有更新（形状区分，不只靠颜色）
  const dot = hasDot(q, seen) ? (q.pending.length ? "有一道题待答" : "AI 的看法有更新") : "";
  const { top, name, body, foot } = threadCard(el, {
    cls: "ls-oq-card", title: oqTitle(q), titleLabel: `打开笔记：${q.name}${dot && `，${dot}`}`, onTitle: () => openPath(ctx.app, q.path),
    question: question ?? "还没有新问题", muted: !question, key: `openq:${q.path}`,
  });
  // 放在标题文字最前面：标题折行也跟着标题，不会跑到「高」旁边像在标优先级
  if (dot) {
    const el = createSpan({ cls: `ls-oq-dot ${q.pending.length ? "is-ask" : "is-view"}`, attr: { "aria-hidden": "true" } });
    name.prepend(el);
    tooltip(el, dot);
  }
  const ctrl = top.createDiv({ cls: "ls-oq-ctrl" });
  if (q.proposal) {
    const prop = ctrl.createSpan({ cls: "ls-tag ls-oq-proposal", text: `提议${q.proposal.state}` });
    tooltip(prop, q.proposal.state === "落地" ? `去向：${q.proposal.dest}` : q.proposal.reason);
  }
  const priTip = `优先级：${q.priority}（点一下改成${nextPriority(q.priority)}）`;
  const pri = ctrl.createEl("button", { cls: "ls-oq-pri", text: q.priority, attr: { type: "button", "data-pri": q.priority, "aria-label": priTip } });
  tooltip(pri, priTip);
  pri.onclick = () => void setPriority(ctx.store, q.path, nextPriority(q.priority)).then(() => ctx.refresh(), fail);
  const more = ctrl.createEl("button", { cls: "ls-btn-icon ls-oq-more", attr: { type: "button", "aria-label": "更多：落地、解开、放下", "aria-haspopup": "dialog" } });
  setIcon(more, "ellipsis");
  // ⋯ 菜单：落地选去向后起一次 AI 办理；解开、放下选原因后插件直接写。AI 提议的那一项标「推荐」，理由取看法里的「卡在哪」（2b Q32）
  const rec = q.proposal ? (q.proposal.state === "落地" ? `落地 · ${landDest(q)}` : q.proposal.state) : "";
  const tagRec = (b: HTMLElement, key: string) => {
    if (key === rec) b.createSpan({ cls: "ls-tag ls-oq-rec", text: "推荐" });
  };
  more.onclick = () =>
    popup(more, "lh-oq-pop", "更多", (el, close) => {
      if (rec && q.stuck) el.createDiv({ cls: "lh-meta", text: `建议${rec.replace(" · ", "成")}。卡在${q.stuck}` });
      el.createDiv({ cls: "lh-meta", text: "落地成" });
      const lands = el.createDiv({ cls: "lh-btns ls-oq-lands" });
      for (const dest of DESTINATIONS) {
        const b = lands.createEl("button", { cls: "ls-btn-text", text: dest, attr: { type: "button" } });
        tagRec(b, `落地 · ${dest}`);
        b.onclick = () => { close(false); void ctx.ai("落地开放问题", `${q.path}｜去向：${dest}`); };
      }
      for (const s of ["解开", "放下"] as const) {
        const b = el.createEl("button", { cls: "ls-btn-text", text: s, attr: { type: "button" } });
        tagRec(b, s);
        b.onclick = () => { close(false); endPopup(more, ctx, q, s); };
      }
    });

  const view = [["卡在", q.stuck], ["下一步", q.next]].filter(([, v]) => v);
  if (view.length) noteBlock(body, (box) => {
    for (const [k, v] of view) {
      const line = box.createDiv({ cls: "ls-oq-view" });
      line.createSpan({ cls: "ls-oq-view-k", text: `${k}：` });
      line.createSpan({ text: v });
    }
  }, "AI 的看法");
  for (const a of await answeredQs(ctx.store, q.name).catch(() => [])) talkBlock(body, a.question, a.answer, a.date && shortDate(a.date, ctx.today), () => openPath(ctx.app, a.path));
  if (!body.childElementCount) emptyBlock(body, "暂无看法");
  writeButton(foot, ctx.app, {
    title: question ?? "",
    primary: true,
    hint: "记进我的问答，并留作线索",
    submit: async (text) => {
      await answerOpenQ(ctx.store, q.path, question!, text, ctx.today);
      const next = nextPending(await listOpen(ctx.store), await loadSeen(ctx), q.path);
      if (next && next !== q.path) {
        current = next;
        swapTo("openq", () => ctx.refresh("openq"), 1, "写下想法");
      } else ctx.refresh("openq");
    },
  }, question ? undefined : "还没有新问题");
  markSeen(ctx, q, seen);
}

export async function openQuestions(el: HTMLElement, ctx: CardContext) {
  const [{ open, ended }, seen] = await Promise.all([loadOpenQs(ctx.app), loadSeen(ctx)]);
  let hangBtn!: HTMLButtonElement;
  let endedBtn: HTMLButtonElement | null = null;
  ctx.headerSlot((bar) => {
    bar.addClass("ls-oq-bar");
    hangBtn = bar.createEl("button", { cls: "ls-btn", attr: { type: "button" } });
    setIcon(hangBtn.createSpan({ cls: "ls-oq-icon" }), "plus");
    hangBtn.createSpan({ text: "挂开放问题" });
    if (ended.length)
      endedBtn = bar.createEl("button", { cls: "ls-btn-text ls-oq-ended-btn", text: `已结束 ${ended.length}`, attr: { type: "button", "aria-haspopup": "dialog" } });
  });
  const endedAnchor = endedBtn as HTMLButtonElement | null;
  if (endedAnchor)
    endedAnchor.onclick = () =>
      popup(endedAnchor, "lh-oq-pop lh-oq-ended", `已结束 ${ended.length}`, (box, close) => {
        infoTip(box.createDiv({ cls: "lh-oq-ended-title", text: `已结束 ${ended.length}` }), "已结束的问题，原话和线索都保留");
        endedRows(box, endedAnchor, ctx, ended, close);
      }, { alignEnd: true });
  // 写一大段：先原样记进今天的日记（困扰），再把日记里这一条交给 AI 提炼成开放问题挂上。
  // 日记写好了、后面没交成时，同样的字再点一次只重试交给 AI，不重复写日记
  let saved: { text: string; ref: string } | null = null;
  hangBtn.onclick = () =>
    openRecord(ctx.app, {
      title: "挂开放问题",
      info: "直接写困扰，多件事会先在待答里确认",
      placeholder: "困扰是什么、卡在哪",
      hint: "记进今天日记的「困扰」",
      ok: "交给 AI",
      draftKey: "openq:hang",
      submit: async (text) => {
        if (saved?.text !== text) {
          const r = await saveDiary(ctx, "困扰", text);
          saved = { text, ref: `${r.path}#^${r.id}` };
        }
        const ref = saved.ref;
        const now = await listOpen(ctx.store);
        if (now.length >= OQ_LIMIT) {
          saved = null;
          window.setTimeout(() => fullPopup(hangBtn, ctx, now, ref, () => void ctx.ai("挂开放问题", ref)), 0);
          return;
        }
        await ctx.ai("挂开放问题", ref);
        saved = null;
      },
    }, hangBtn);
  if (!open.length) {
    el.createDiv({ cls: "ls-empty", text: "还没有开放问题" });
    return swapIn(el, "openq");
  }
  // 有小点的、高优先级的排前面（splitVisible），卡头「‹ k/N ›」按这个顺序翻
  const { top, rest } = splitVisible(open, seen);
  const order = [...top, ...rest];
  const i = Math.max(0, order.findIndex((q) => q.path === current));
  current = order[i].path;
  if (order.length > 1) ctx.headerSlot((bar) => pager(bar, "条", i, order.length, (to, step) => {
    current = order[to].path;
    swapTo("openq", () => ctx.refresh("openq"), step, step < 0 ? "上一条" : "下一条");
  }, true, false));
  await card(el, ctx, order[i], seen);
  swapIn(el, "openq");
}
