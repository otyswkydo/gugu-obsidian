// 方向页：我是谁、想成为谁、往哪走。
//   画像（整理/11 画像/画像.md 每节的结论）· 愿景（整理/12 愿景/，下挂各领域在做的项目与排队计数）
import { emptyState, infoTip } from "../../ui/info";
import { progressBar } from "../../ui/progress";
import { snapList, snapWindow } from "../../ui/snapWindow";
import { shortDate } from "../../day";
import { openFile, openPath } from "../../ui/open";
import { Notice, setIcon } from "obsidian";
import { enter, leave } from "../../ui/leave";
import { parseFrontmatter, unquote } from "../../frontmatter";
import { F, P } from "../../paths";
import type { CardContext, HomeModule } from "../../cards";
import { openQuestions } from "./openqUi";
import { type PortraitSection, addDisputed, parsePortrait, disputedEntry, removeDisputed, setReviewed, unreviewedChanges, valueDeltas, valueRadar } from "./portrait";
import { domainRows, isVisionFile, queuedCount, unassignedProjects, visionTail, type Queued, type VisionProject } from "./vision";
import { ensureVisionAsk } from "./visionAsk";
import { openAsk } from "../ask";
import { dueShort, isProjectPath } from "../projects/projfile";
import { parseQueue } from "../projects/queuefile";
import { projectService } from "../projects/service";
import { DEFAULT_DOMAINS, PREF_PATH, domainNameError, hiddenDomains, parseDomains, shownDomains, writeDomains } from "../../domains";
import { radar } from "../../ui/radar";
import { summaryRows } from "../../ui/summaryCard";
import { portraitSummaryRows, valueSentences } from "./portraitSummary";
import { aiButton } from "../../ui/aiButton";
import { portraitHandoff } from "../../ai/handoff";
import { vaultBase } from "../../desktopCommand";
import { openCopyPreview } from "../../ui/copyPreview";
import { isSheet, popup } from "../../ui/popup";
import { openPanel } from "../../ui/modal";
import { showTooltip, tooltip } from "../../ui/tooltip";
import { renderInline } from "../../ui/inline";
import { openRecord } from "../../ui/recordModal";
import { hasValueScores } from "./portraitScales";
import { openPortraitScale } from "./portraitUi";

const PORTRAIT = F.portrait;

async function portrait(el: HTMLElement, ctx: CardContext) {
  const f = ctx.app.vault.getFileByPath(PORTRAIT);
  const text = f ? await ctx.app.vault.cachedRead(f) : null;
  const p = parsePortrait(text);
  // 偏好、画像与「复制给 AI」收进卡头单个 ⋯ 菜单，不再增加常驻按钮
  const pref = ctx.app.vault.getFileByPath(PREF_PATH);
  if (f || pref) {
    ctx.action("ellipsis", "更多操作", (btn) => popup(btn, "lh-oq-pop", "更多", (pop, close) => {
      const copy = pop.createEl("button", { cls: "ls-btn-text", text: "复制给 AI", attr: { type: "button" } });
      copy.onclick = () => {
        close(false);
        openCopyPreview(btn, { title: "复制给 AI", text: portraitHandoff(vaultBase(ctx.app)), alignEnd: true });
      };
      if (f) {
        pop.createEl("button", { cls: "ls-btn-text", text: "打开画像", attr: { type: "button" } }).onclick = () => { close(); openFile(ctx.app, f); };
      }
      if (pref) {
        pop.createEl("button", { cls: "ls-btn-text", text: "打开偏好", attr: { type: "button" } }).onclick = () => { close(); openFile(ctx.app, pref); };
      }
    }, { alignEnd: true }));
  }
  const valueTest = (box: HTMLElement, cls: string) => {
    const b = box.createEl("button", { cls, text: "做价值观问卷", attr: { type: "button" } });
    b.onclick = async () => {
      b.disabled = true;
      try { await openPortraitScale(ctx, "画像", b); }
      catch (e) { new Notice("没打开问卷：" + (e as Error).message); }
      finally { b.disabled = false; }
    };
  };
  // 还没有画像：空状态 + 价值观问卷（插件出题、计分，不叫 AI；其余结论由每周回顾从记录里慢慢补，ADR-0007）
  if (!f || !p?.sections.length) {
    return valueTest(emptyState(el, "还没有画像", { info: "价值观问卷共 20 题" }), "ls-btn-primary");
  }
  const scores = valueDeltas(p);
  summaryRows(el, portraitSummaryRows(p.sections, scores), (title, row) => {
    const section = p.sections.find((s) => s.title === title);
    if (section) sectionPopup(row, ctx, section, title === "价值观" ? scores : [], () => openFile(ctx.app, f));
  });
  // 说得不准的结论由每周回顾来问（ADR-0021），这里不放追问按钮
  if (!hasValueScores(text)) valueTest(el.createDiv({ cls: "lh-btns" }), "ls-btn-primary");
}

/** 画像卡点一行：在原地看这一节。价值观先用一两句话说问卷结果，再列结论；要看原文从底下「打开画像」走 */
function sectionPopup(row: HTMLElement, ctx: CardContext, section: PortraitSection, scores: ReturnType<typeof valueDeltas>, openPortrait: () => void) {
  popup(row, "lh-oq-pop lh-portrait-pop", section.title, (pop, close) => {
    pop.createDiv({ cls: "lh-popup-title", text: section.title });
    if (scores.length) {
      const said = pop.createDiv({ cls: "lh-portrait-said" });
      for (const line of valueSentences(scores)) said.createDiv({ text: line });
      said.createDiv({ cls: "lh-meta", text: "和你自己的平均分比，不是和别人比" });
    }
    const scored = new Set(scores.map((s) => s.tip));
    const rest = section.items.filter((item) => !scored.has(item.text));
    if (rest.length) {
      if (scores.length) pop.createDiv({ cls: "lh-label", text: "AI 从记录里看到的" });
      snapList(pop.createDiv({ cls: "lh-portrait-list" }), rest, (list, item) => {
        const line = list.createDiv({ cls: "lh-portrait-item" });
        const [, value, text] = /^(?:〔([^〕]+)〕)?(.*)$/s.exec(item.text)!; // 「〔自主〕……」：说的是哪一项价值，写到小字里
        line.createDiv({ text });
        const meta = [value, item.sure && `AI 的把握：${item.sure}`, item.date && shortDate(item.date, ctx.today)].filter(Boolean).join("　");
        if (meta) line.createDiv({ cls: "lh-meta", text: meta });
      });
    }
    const foot = pop.createDiv({ cls: "lh-oq-pop-foot" });
    foot.createEl("button", { cls: "ls-btn-text", text: "打开画像", attr: { type: "button" } }).onclick = () => { close(false); openPortrait(); };
  }, { alignEnd: true, sheet: isSheet() });
}

/** 「已确认 · 撤回」的回执：留 RECEIPT_MS（和底部提示的撤销一样 10 秒），过时自己消失 */
type Receipt = { label: string; undo: (text: string) => string; until: number };
const RECEIPT_MS = 10000;
const receipts = new WeakMap<CardContext["store"], Set<Receipt>>();

async function portraitChanges(el: HTMLElement, ctx: CardContext) {
  const p = parsePortrait(await ctx.store.read(PORTRAIT));
  const changes = p ? unreviewedChanges(p, ctx.today) : [];
  // 有数据才出现（ADR-0007）：没有待确认的变化、也没有刚点过的回执，就什么都不画
  if (!changes.length && !receipts.get(ctx.store)?.size) return;
  const footer = el.createDiv({ cls: "ls-claim-feedback", attr: { "aria-live": "polite" } });
  const changeFile = async (edit: (text: string) => string) => {
    const written = await ctx.store.update(PORTRAIT, (cur) => {
      if (cur === null) throw new Error("画像文件已移走");
      return edit(cur);
    });
    if (!written) throw new Error("画像没有更新");
  };
  const recent = receipts.get(ctx.store) ?? new Set<Receipt>();
  receipts.set(ctx.store, recent);
  const renderReceipt = (receipt: Receipt) => {
    const left = receipt.until - Date.now();
    if (left <= 0) return void recent.delete(receipt);
    const status = footer.createDiv({ text: receipt.label });
    enter(status);
    window.setTimeout(() => (recent.delete(receipt), status.remove()), left);
    const undo = status.createEl("button", { cls: "ls-btn-text", text: "撤回", attr: { type: "button" } });
    undo.onclick = async () => {
      undo.disabled = true;
      try {
        await changeFile(receipt.undo);
        recent.delete(receipt);
        ctx.refresh("portrait-changes");
        ctx.refresh("portrait");
      } catch (e) {
        new Notice((e as Error).message);
        undo.disabled = false;
      }
    };
  };
  recent.forEach(renderReceipt);
  // 全部未核对的语言结论放进吸附小窗（不限 30 天，不折叠）
  const holder = createDiv({ cls: "ls-claim-list" });
  footer.before(holder);
  snapList(holder, changes, (list, c) => {
    const parent = list.createDiv({ cls: "ls-claim-item" });
    const row = parent.createDiv({ cls: "ls-claim" });
    const main = row.createDiv({ cls: "ls-claim-main" });
    main.createSpan({ cls: "ls-claim-text", text: c.text });
    if (c.date) main.createSpan({ cls: "ls-dir-note", text: shortDate(c.date, ctx.today) });
    if (c.evidence) renderInline(main.createDiv({ cls: "ls-dir-note" }), `依据：${c.evidence}`);
    const acts = row.createDiv({ cls: "ls-claim-actions" });
    const yes = acts.createEl("button", { cls: "ls-btn", text: "对" });
    const no = acts.createEl("button", { cls: "ls-btn", text: "不对" });
    const apply = async (label: string, edit: (text: string) => string, undoEdit: (text: string) => string, inModal = false) => {
      yes.disabled = no.disabled = true;
      try {
        await changeFile(edit);
        await leave(parent);
        row.hidden = true;
        // 只留最近一条回执，写明是哪一条，免得几条「撤回」叠在一起分不清
        const receipt = { label: `${label}：${c.text}`, undo: undoEdit, until: Date.now() + RECEIPT_MS };
        recent.clear();
        recent.add(receipt);
        footer.empty();
        renderReceipt(receipt);
        ctx.refresh("portrait");
      } catch (e) {
        if (inModal) throw e;
        new Notice((e as Error).message);
      } finally {
        yes.disabled = no.disabled = false;
      }
    };
    const confirm = (text: string) => setReviewed(text, c, ctx.today);
    const confirmed = setReviewed(c.raw, c, ctx.today);
    yes.onclick = () => void apply("已确认", confirm, (text) => setReviewed(text, { raw: confirmed }, null));
    no.onclick = () => openRecord(ctx.app, {
      title: "哪里不对",
      placeholder: "实际是怎样的",
      hint: "下次每周回顾会问",
      submit: async (words) => {
        const reason = words.replace(/\s*\n\s*/g, " ");
        await apply("已记下，下次每周回顾会问", (text) => addDisputed(text, c.text, reason),
          (text) => removeDisputed(text, disputedEntry(c.text, reason)), true);
      },
    }, no);
  }, { key: "portrait-changes" });
}

// ---- AI 看到的你：固定两张、固定顺序 ①问卷（价值观问卷和个人平均的差值）②AI 观察（按画像结论的把握加权）；两张都没数据时整张卡不出现 ----
async function values(el: HTMLElement, ctx: CardContext) {
  const f = ctx.app.vault.getFileByPath(PORTRAIT);
  const p = f && parsePortrait(await ctx.app.vault.cachedRead(f));
  const deltas = p ? valueDeltas(p) : [];
  const axes = p ? valueRadar(p) : null;
  if (!deltas.length && !axes) return;
  const section = (title: string, info: string) => {
    const box = el.createDiv({ cls: "ls-dir-chart" });
    infoTip(box.createDiv({ cls: "ls-dir-chart-head", text: title }), info, title);
    return box;
  };
  const survey = section("问卷", "价值观问卷的分数减去你自己的平均分：中间那圈是平均，越靠外越看重");
  if (deltas.length) {
    const span = Math.max(...deltas.map((d) => Math.abs(d.value))) || 1;
    radar(survey, "问卷：价值观与个人平均的差值", deltas.map((d) => ({ ...d, ratio: (1 + d.value / span) / 2 })), "delta");
  } else {
    emptyState(survey, "还没有价值观问卷结果", {
      action: {
        label: "做问卷",
        run: (btn) => {
          const b = btn as HTMLButtonElement;
          b.disabled = true;
          void openPortraitScale(ctx, "画像", b).catch((e) => new Notice("没打开问卷：" + (e as Error).message)).finally(() => { b.disabled = false; });
        },
      },
    });
  }
  const seen = section("AI 观察", "按画像里的结论加权，把握高 3、中 2、低 1");
  if (axes) {
    const max = Math.max(...axes.map((a) => a.weight), 1);
    radar(seen, "AI 观察", axes.map((a) => ({ name: a.name, ratio: a.weight / max, tip: a.tip })), "values");
  } else emptyState(seen, "还没有足够的结论");
}

/** 愿景「聊聊」「接着聊」：第一次是插件写的 5 道固定题，直接打开作答；之后交给 next（默认 AI 出下一轮）。
 *  开始弹窗第 7 步「聊聊」自己开固定首轮（onboarding/wizard.ts），答完回到开始弹窗 */
async function visionRound(ctx: CardContext, domain: string, next: () => void | false | Promise<void | false> = () => ctx.ai("补一轮愿景", `领域 ${domain}`)): Promise<void | false> {
  const r = await ensureVisionAsk(ctx.store, domain, ctx.today);
  if (!("path" in r)) return next();
  openAsk(ctx.app, ctx.store, r.path, () => ctx.refresh(), (a, p) => ctx.ai(a, p));
  return false;
}

/** 愿景卡和开始弹窗第 7 步共用：各领域一行（状态、项目、排队），没写领域的在做项目，偏好原文，「调整领域」里去不掉的领域 */
export async function visionState(ctx: CardContext) {
  // 属性读原文：插件刚写完（确认愿景）马上重画时，metadataCache 还是旧的
  const visions = await Promise.all(ctx.app.vault.getMarkdownFiles().filter((f) => isVisionFile(f.path)).map(async (f) => {
    const { fm } = parseFrontmatter(await ctx.app.vault.cachedRead(f));
    return { path: f.path, basename: f.basename, status: unquote(fm["状态"] ?? "") || null, summary: unquote(fm["摘要"] ?? "") || null };
  }));
  const pref = ctx.app.vault.getFileByPath(PREF_PATH);
  const prefText = pref ? await ctx.app.vault.cachedRead(pref) : null;
  const st = await projectService(ctx.store).load();
  const queue = parseQueue((await ctx.store.readCached(F.queue).catch(() => null)) ?? "");
  const rows = domainRows(shownDomains(prefText), visions, st.doing, st.later, queue);
  const loose = unassignedProjects(rows.map(r => r.domain), st.doing);
  const locked = new Set(rows.filter((r) => r.state !== "还没聊过" || r.projects.length || r.queued.length).map((r) => r.domain));
  return { visions, prefText, rows, loose, locked };
}

async function vision(el: HTMLElement, ctx: CardContext) {
  const { prefText, rows, loose, locked } = await visionState(ctx);
  const list = snapWindow(el, "vision", 360).content.createDiv({ cls: "ls-vision-list" });
  // 领域放进定高的吸附小窗（同工作台项目卡），上下滑、停下吸到一个领域的顶，不折叠；没写领域的在做项目排在最后一行「未归领域」
  const items: ({ row: VisionRow } | { loose: VisionProject[] })[] = [...rows.map((row) => ({ row })), ...(loose.length ? [{ loose }] : [])];
  for (const it of items) "loose" in it ? looseRow(list, ctx, it.loose) : visionRow(list, ctx, it.row);
  domainControls(ctx, prefText, locked);
}

type VisionRow = ReturnType<typeof domainRows>[number];

function visionRow(parent: HTMLElement, ctx: CardContext, r: VisionRow) {
  const row = parent.createDiv({ cls: "ls-vision-row" + (r.state === "还没聊过" ? " is-muted" : "") });
  row.style?.setProperty("--ev", `var(--lh-c-${r.domain}, var(--ls-cat-slate))`);
  const top = row.createDiv({ cls: "ls-vision-top" });
  const head = top.createDiv({ cls: "ls-vision-head" });
  head.createSpan({ cls: "ls-cat-dot", attr: { "aria-hidden": "true" } });
  const f = r.file && ctx.app.vault.getFileByPath(r.file);
  if (f) {
    const name = head.createEl("button", { cls: "ls-vision-name", text: r.domain, attr: { type: "button", "aria-label": `打开${r.domain}愿景` } });
    name.onclick = () => openFile(ctx.app, f);
  } else head.createSpan({ cls: "ls-vision-name", text: r.domain });
  const tail = visionTail(r);
  if (tail === "menu") {
    const more = top.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": `${r.domain}愿景的更多操作`, "aria-haspopup": "dialog" } });
    setIcon(more, "ellipsis");
    more.onclick = () => popup(more, "lh-oq-pop", "更多", (el, close) => {
      const split = el.createEl("button", { cls: "ls-btn-text", text: "拆成项目", attr: { type: "button" } });
      split.onclick = () => { close(); void ctx.ai("拆成项目", `领域 ${r.domain}`); };
      const edit = el.createEl("button", { cls: "ls-btn-text", text: "改愿景", attr: { type: "button" } });
      edit.onclick = () => { close(); void ctx.ai("补一轮愿景", `领域 ${r.domain}｜愿景已确认，用户要改`); };
    });
  } else {
    const hint = tail === "chat" ? "聊这个领域想要的日子，第一次是 5 道固定题" : "接着上次的草稿再聊一轮";
    aiButton(top, tail === "chat" ? "聊聊" : "接着聊", hint, () => visionRound(ctx, r.domain), { className: "ls-btn-text" });
  }
  if (r.summary && r.state !== "还没聊过") row.createDiv({ cls: "ls-vision-text", text: r.summary });
  if (r.projects.length) {
    const projects = row.createDiv({ cls: "ls-vision-projects" });
    for (const p of r.projects) projectLine(projects, ctx, p);
  }
  queuedLine(row, ctx, r.queued);
}

function looseRow(parent: HTMLElement, ctx: CardContext, loose: VisionProject[]) {
  const row = parent.createDiv({ cls: "ls-vision-row" });
  row.createDiv({ cls: "ls-vision-top" }).createDiv({ cls: "ls-vision-head" }).createSpan({ cls: "ls-vision-name", text: "未归领域" });
  const projects = row.createDiv({ cls: "ls-vision-projects" });
  for (const p of loose) projectLine(projects, ctx, p);
}

/** 愿景标题右边「调整领域」：默认领域还没聊过、也没有项目的可以收起（颜色不变，可以再加回来）；自己加的直接删；也可以加新领域 */
function domainControls(ctx: CardContext, prefText: string | null, locked: Set<string>) {
  ctx.headerSlot((bar) => {
    const btn = bar.createEl("button", { cls: "ls-btn-text", attr: { type: "button", "aria-haspopup": "dialog" } });
    setIcon(btn.createSpan({ cls: "lh-btn-icon" }), "tags");
    btn.createSpan({ text: "调整领域" });
    btn.onclick = () => openDomains(btn, ctx, prefText, locked);
  });
}

/** onDone：开始弹窗第 7 步用，存完回到弹窗（不刷新主页，刷新会把重新打开的弹窗关掉）；不给就存完刷新方向页 */
export function openDomains(btn: HTMLElement, ctx: CardContext, prefText: string | null, locked: Set<string>, onDone?: () => void) {
  const all = [...(parseDomains(prefText) ?? DEFAULT_DOMAINS)];
  let hidden = hiddenDomains(prefText);
  let changed = false;
  openPanel(ctx.app, "调整领域", "lh-domains-modal", (box) => {
    const draw = (error = "", draft = "") => {
      box.empty();
      const list = box.createDiv({ cls: "lh-mod-list" });
      snapList(list, all.filter((x) => !hidden.includes(x)), (list, d) => {
        const row = list.createDiv({ cls: "lh-mod-row" });
        row.createSpan({ cls: "lh-mod-name", text: d });
        const own = !DEFAULT_DOMAINS.includes(d);
        const isLocked = locked.has(d);
        const tip = isLocked ? "聊过或有项目的领域不能去掉" : own ? "删除这个领域" : "收起，之后可以加回来";
        const x = row.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": `${own ? "删除" : "收起"}：${d}`, ...(isLocked ? { "aria-disabled": "true" } : {}) } });
        setIcon(x, own ? "trash-2" : "x");
        tooltip(x, tip);
        x.onclick = async () => {
          if (isLocked) return showTooltip(x, tip);
          await leave(row);
          own ? all.splice(all.indexOf(d), 1) : (hidden = [...hidden, d]);
          changed = true;
          draw();
        };
      }, { key: "domains" });
      if (hidden.length) {
        const removed = box.createDiv({ cls: "lh-mod-removed" });
        removed.createDiv({ cls: "lh-label", text: "可以加回" });
        const more = removed.createDiv({ cls: "lh-add-modules-list" });
        for (const d of hidden) {
          const b = more.createEl("button", { cls: "ls-btn", text: d, attr: { type: "button" } });
          b.onclick = () => ((hidden = hidden.filter((x) => x !== d)), (changed = true), draw());
        }
      }
      if (error) box.createDiv({ cls: "lh-domains-error", text: error, attr: { role: "alert" } });
      const add = box.createDiv({ cls: "lh-domains-add" });
      const input = add.createEl("input", { cls: "lh-domains-input", attr: { type: "text", placeholder: "新领域，如：家庭", maxlength: "8", "aria-label": "新领域的名字", value: draft, "data-autofocus": "true" } });
      const go = add.createEl("button", { cls: "ls-btn", text: "添加", attr: { type: "button" } });
      const submit = () => {
        const name = input.value.trim();
        if (hidden.includes(name)) return (hidden = hidden.filter((x) => x !== name)), (changed = true), draw();
        const err = domainNameError(name, all);
        if (err) return draw(err, input.value);
        all.push(name);
        changed = true;
        draw();
      };
      go.onclick = submit;
      input.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); submit(); } };
      if (error || draft) input.focus();
    };
    draw();
  }, {
    trigger: btn,
    onClose: () => {
      const saved = changed ? ctx.store.update(PREF_PATH, (cur) => writeDomains(cur, all, hidden)) : Promise.resolve(false);
      void saved.catch((e) => new Notice("领域没存上：" + (e as Error).message)).then(() => (onDone ? onDone() : changed && ctx.refresh()));
    },
  });
}

/** 想做、排队收成一行计数，点了去工作台「想做和排队」（每件事只在一页里列，别的页最多一个数字） */
function queuedLine(row: HTMLElement, ctx: CardContext, queued: Queued[], parent: HTMLElement = row) {
  const text = queuedCount(queued);
  if (!text) return;
  const btn = parent.createEl("button", { cls: "ls-btn-text ls-vision-queued", text, attr: { type: "button" } });
  setIcon(btn.createSpan({ cls: "ls-go-ic", attr: { "aria-hidden": "true" } }), "chevron-right");
  tooltip(btn, queued.map((q) => q.name).join("、"));
  btn.onclick = (e) => { e.stopPropagation(); void ctx.go("work"); };
}

/** 愿景里的一个在做项目：名字 | 项目进度条 第几段 截止日 */
function projectLine(container: HTMLElement, ctx: CardContext, p: VisionProject) {
  const line = container.createDiv({ cls: "ls-vision-project" });
  const name = line.createEl("button", { cls: "ls-vision-project-name", text: p.title, attr: { type: "button" } });
  tooltip(name, p.title);
  name.onclick = () => openPath(ctx.app, p.path);
  const meter = line.createSpan({ cls: "ls-vision-project-meter" });
  if (p.pct !== null) {
    progressBar(meter, p.pct, { decorative: true });
    meter.createSpan({ cls: "ls-dir-note ls-vision-project-pct", text: p.at });
  }
  if (p.due) meter.createSpan({ cls: "ls-dir-note ls-vision-project-due", text: `${dueShort(p.due)} 截止` });
}

const watches = (p: string) => isProjectPath(p) || p === F.queue || [P.openq, P.portrait, P.vision].some((d) => p.startsWith(d + "/"));

export const direction: HomeModule = {
  id: "direction",
  cards: [
    { id: "openq", column: "openq", order: 5, watches: (p) => p.startsWith(P.openq + "/"), render: openQuestions },
    { id: "values", column: "values", order: 8, watches: (p) => p.startsWith(P.portrait + "/"), render: values },
    { id: "portrait", column: "portrait", order: 10, watches, render: portrait },
    { id: "portrait-changes", column: "portrait-changes", order: 10, watches, render: portraitChanges },
    { id: "vision", column: "vision", order: 10, watches, render: vision },
  ],
};
