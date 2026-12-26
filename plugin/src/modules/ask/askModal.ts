import { SURVEY as QUARTER_SURVEY, scoreQuarterScales } from "../week/quarterScales";
import { resetWeeklyZeroStreak, reviewPeriodOfAsk } from "../week/autoReview";
import { discardAsk, restoreAsk, type Discarded } from "./discard";
import { scorePortraitScale } from "../direction/portraitScales";
import { settleRound, type Settlement } from "./confirm";
import { TransientModal } from "../../ui/modal";
import { rovingGroup } from "../../ui/focus";
import { slideIn } from "../../ui/slide";
import { aiButton } from "../../ui/aiButton";
import { PHONE_QUEUE_NOTE } from "../../ai/requests";
import { tooltip, tooltipScope } from "../../ui/tooltip";
import { infoTip } from "../../ui/info";
import { plainBlockLinks } from "../../ui/blockLinks";
import { Component, MarkdownRenderer, Notice, Platform, setIcon, type App } from "obsidian";
import { type Store } from "../../store";
import { DELETE, OTHER, askTitle, SCALE, SKIPPED, otherAnswer, previousAnswered, thinkingNext, type Answer, type Question } from "./askfile";
import { termsIn, type Glossary } from "./glossary";
import { displayOptions, optionBlockedHint, optionView } from "./optstate";
import { AskService, attachDir, type Round } from "./service";
import { attachZone, handleDrop, isImage } from "../../ui/attach";
import { logicalToday } from "../../day";
import { askClosed, queuedGrade, recheckAutoReview, roundSettled, type QueueHub } from "./listing";

/** 一个会随内容长高的多行框（label 为空时不画字段标签） */
function textField(parent: HTMLElement, label: string, placeholder: string, rows = 2) {
  const wrap = parent.createDiv({ cls: "lh-field" });
  const head = label ? wrap.createDiv({ cls: "lh-label", text: label }) : null;
  const box = wrap.createEl("textarea", { cls: "lh-ask-text", attr: { rows: String(rows), placeholder } });
  box.addEventListener("input", () => {
    box.style.height = "auto";
    box.style.height = box.scrollHeight + "px";
  });
  return { box, head };
}

/** 题目的参考材料：放在题目上面，先看材料再读题 */
/** 材料：固定高度的框，长了在框里上下滑。材料卡写了出处（「<文件> 第 a–b 行」）就读出处全文，替换卡上的前几行和「还有 N 行」 */
/** 材料框：先摆题里抄的那几行，读到出处原文后换成「出处一行 + 原文」；原文按 markdown 渲染（标题、链接、图片不露符号） */
function material(el: HTMLElement, q: Question, full: Promise<{ image: string | null; text: string[] | null }>, render: (md: string, into: HTMLElement) => void) {
  if (!q.material.length) return;
  const box = el.createDiv({ cls: "lh-ask-material", attr: { role: "group", "aria-label": "参考材料", tabindex: "0" } });
  // 表格、双链不露符号；双链只写最后一段名字
  render(q.material.map((l) => l.replace(/\[\[(?:[^\]|]*\/)?([^\]|/]+)\]\]/g, (m, name) => (m.includes("/") ? `[[${m.slice(2, -2)}|${name}]]` : m))).join("\n"), box.createDiv({ cls: "lh-ask-material-full" }));
  void full.then(({ image, text }) => {
    if (!box.isConnected || (!image && !text)) return;
    box.empty();
    if (image) {
      box.toggleClass("is-image", !image.includes("|"));
      return render(image, box.createDiv({ cls: "lh-ask-material-full" }));
    }
    if (!text) return;
    box.createDiv({ cls: "lh-ask-material-src", text: q.material[0] });
    render(text.join("\n").replace(/\n\s*\n/g, "\n").trim(), box.createDiv({ cls: "lh-ask-material-full" }));
  }).catch(() => {});
}

interface QuestionField {
  box: HTMLTextAreaElement;
  other: () => boolean;
  answer: () => Answer | null;
}

export class AskModal extends TransientModal {
  private round: Round | null = null;
  private busy = false;
  /** 交材料的题：传完附件还停在这一题，点「下一题」才往下走 */
  private pinned: string | null = null;
  /** 拖进弹窗的文件交给谁：只有当前显示的那一题（有附件区时） */
  private dropTo: ((files: File[]) => void) | null = null;
  private glossary: Glossary = new Map();
  private result?: Settlement;
  private quarterScore: { ok: true } | { ok: false; error: string } | null = null;
  /** 画像问卷计分写进画像：成功 / 失败原因（失败时结束页给「计分」重试） */
  private portraitScore: { ok: true } | { ok: false; error: string } | null = null;
  /** 这一轮已经删掉（当场跳完整轮）：结束页按它显示，「重新答」用它写回 */
  private gone: Discarded | null = null;
  private svc: AskService;
  constructor(
    app: App,
    store: Store,
    private path: string,
    private onChange: () => void,
    private ai?: (action: string, param: string) => void | Promise<void>,
    private hub?: QueueHub,
  ) {
    super(app, "keepOnRedraw");
    this.svc = new AskService(store, { onFinished: async (path, doc) => {
      if (doc.survey === QUARTER_SURVEY && this.hub && Platform.isDesktopApp) {
        try {
          await scoreQuarterScales(app, store, path);
          this.quarterScore = { ok: true };
        } catch (e) {
          const msg = (e as Error).message;
          this.quarterScore = { ok: false, error: msg };
          new Notice("季度量表没计分成：" + msg);
        }
      } else if (doc.survey === "TwIVI") {
        // 画像问卷（价值观）答完插件当场计分写进画像，手机上也一样，不叫 AI
        await this.scorePortrait(path);
      } else if (!doc.survey && this.ai) {
        try {
          this.result = await settleRound(store, path, logicalToday(), this.ai);
        } catch (e) {
          new Notice("这一轮已保存，批改没完成：" + (e as Error).message);
        }
      }
      roundSettled(store);
    } });
  }

  private off: (() => void) | null = null;
  /** 材料原文渲染用：弹窗开着时加载，关了卸掉 */
  private md = new Component();
  private render = (text: string, into: HTMLElement) => void MarkdownRenderer.render(this.app, text, into, "", this.md);

  async onOpen() {
    this.md.load();
    this.modalEl.addClass("lh-ask-modal");
    tooltipScope(this.modalEl);
    // 排着的任务有变化就重画，「AI 在处理你的回答…」才会跟着消失
    this.off = this.hub?.on(() => { if (this.round?.finished && !this.pinned) this.draw(); }) ?? null;
    handleDrop(this.modalEl, () => this.dropTo); // 整个弹窗只挂这一个拖放监听
    try {
      this.round = await this.svc.open(this.path);
      this.glossary = await this.svc.glossary().catch(() => new Map());
      for (const w of this.round.warnings) new Notice(w, 8000);
      this.draw();
    } catch (e) {
      this.contentEl.createDiv({ cls: "lh-error", text: "⚠️ " + (e as Error).message });
    }
  }

  onClose() {
    this.off?.();
    this.md.unload();
    this.contentEl.empty();
    askClosed(this.svc.store);
    this.onChange();
  }

  private draw() {
    this.dropTo = null; // 换题了：在新的这一题设置之前，拖进来的文件谁都不给
    const r = this.round!;
    const el = this.contentEl;
    el.empty();
    el.addClass("lh-ask");
    this.setTitle("");
    const q = (this.pinned && r.doc.questions.find((x) => x.id === this.pinned)) || r.plan.next;
    // 顶部：这一轮的标题 + 进度
    const head = el.createDiv({ cls: "lh-ask-head" });
    head.createDiv({ cls: "lh-label", text: askTitle(r.doc.title) });
    const p = r.plan;
    const done = p.answered + p.skipped.length;
    const counted = !!q && (!!q.answer || !!q.files?.length); // 停在已经交了材料的题上时，它已经算进 done 了
    if (!r.finished && q) head.createDiv({ cls: "lh-meta", text: `${Math.min(done + (counted ? 0 : 1), p.total)} / ${p.total}` });
    const pct = Math.round(((r.finished || !q ? p.total : done) / Math.max(1, p.total)) * 100);
    const bar = el.createDiv({
      cls: "lh-bar",
      attr: { role: "progressbar", "aria-label": "答题进度", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct), "data-state": pct >= 100 ? "complete" : "loading" },
    });
    const fill = bar.createDiv({ cls: "lh-bar-fill" });
    fill.style.width = `${pct}%`;
    if (this.gone || r.skippedAll) bar.hide(); // 跳过的不算答完：不画满格进度条
    if (r.finished && this.pinned) head.createDiv({ cls: "lh-meta", text: "修改" });
    if ((r.finished && !this.pinned) || !q) return this.drawDone();
    // 换了一题：下一题从右边、上一题从左边滑进来（ui/slide.ts）；同一题重画（加附件等）不动，页脚不动
    const ids = r.doc.questions.map((x) => x.id);
    const dir = this.shownQ && this.shownQ !== q.id ? Math.sign(ids.indexOf(q.id) - ids.indexOf(this.shownQ)) : 0;
    this.shownQ = q.id;
    const box = el.createDiv({ cls: "lh-ask-q" });
    this.drawQuestion(box, q);
    slideIn(() => Array.from(box.children).filter((c): c is HTMLElement => c instanceof HTMLElement && !c.hasClass("lh-ask-foot")), dir, "ask-q");
  }
  /** 上一次画的是哪一题（换题时定滑进来的方向） */
  private shownQ: string | null = null;

  /** 量表题（标准问卷）：一次一句，量表是一排按钮（手机上是一列），点了写序号（1 开始）、马上到下一句。没有跳过 */
  private drawScale(el: HTMLElement, q: Question, scale: string[]) {
    el.addClass("lh-ask-scale-q");
    // 读屏用 aria-labelledby 指向上面的题目（不用 aria-label：Obsidian 会把它当悬停提示，把题目再显示一遍）
    const promptId = `lh-ask-p-${q.id}`;
    material(el, q, this.full(q), this.render);
    el.createDiv({ cls: "lh-ask-prompt", text: plainBlockLinks(q.prompt ?? q.name ?? q.id), attr: { id: promptId } });
    const row = el.createDiv({ cls: "lh-ask-scale", attr: { role: "radiogroup", "aria-labelledby": promptId } });
    const cur = parseInt(q.answer, 10);
    let going = false;
    const pick = (n: number) => {
      if (going) return;
      going = true;
      this.pinned = null;
      // 先给手指一个回应（填色 + 轻轻按下去），再到下一句
      row.querySelectorAll(".lh-ask-scale-btn").forEach((b, i) => {
        b.toggleClass("is-on", i === n - 1);
        b.toggleClass("is-pressed", i === n - 1);
        b.setAttr("aria-checked", String(i === n - 1));
        b.setAttr("data-state", i === n - 1 ? "on" : "off");
      });
      window.setTimeout(() => void this.save(q, { answer: String(n) }), 180);
    };
    scale.forEach((label, i) => {
      const on = cur === i + 1;
      const b = row.createEl("button", { cls: "lh-ask-scale-btn" + (on ? " is-on" : ""), attr: { type: "button", role: "radio", "aria-checked": String(on), "data-state": on ? "on" : "off" } });
      b.createSpan({ cls: "lh-ask-scale-n", text: String(i + 1) });
      b.setAttr("aria-label", `${i + 1} ${label}`);
      b.onclick = () => pick(i + 1);
    });
    // 1–5 量表漫游焦点（不自动提交，避免按一次方向键直接跳题；Enter / 空格或数字键 1–5 确认）
    rovingGroup(row, { selector: ":scope > button", orientation: "horizontal", activateOnFocus: false });
    // 连体分段下面只写两端的说明
    const anch = el.createDiv({ cls: "lh-ask-anch" });
    anch.createSpan({ text: scale[0] });
    anch.createSpan({ text: scale[scale.length - 1] });
    // 电脑上可以直接按数字键
    el.tabIndex = -1;
    el.addEventListener("keydown", (e) => {
      const n = parseInt(e.key, 10);
      if (n >= 1 && n <= scale.length) pick(n);
    });
    const foot = el.createDiv({ cls: "lh-ask-foot" });
    this.prevButton(foot.createSpan({ cls: "lh-ask-foot-l" }), q);
    foot.createSpan({ cls: "lh-ask-foot-c lh-meta", text: "凭第一感觉，按你一般的样子" });
    foot.createSpan({ cls: "lh-ask-foot-r" });
    this.focusContent(row.querySelector<HTMLElement>(".lh-ask-scale-btn.is-on") ?? row.querySelector<HTMLElement>(".lh-ask-scale-btn") ?? el);
  }

  /** 图片的识别文字换成原图；别的读出处全文 */
  private async full(q: Question) {
    const doc = this.round!.doc;
    const image = await this.svc.imageMaterial(doc, q).catch(() => null);
    return { image, text: image ? null : await this.svc.fullMaterial(doc, q.material) };
  }

  /** 页脚左边的「上一题」：图标按钮；没有上一题时禁用而不是消失 */
  private prevButton(host: HTMLElement, q: Question) {
    const prev = previousAnswered(this.round!.doc, q.id);
    const back = host.createEl("button", { cls: "ls-btn-icon lh-ask-prev", attr: { "aria-label": "上一题", type: "button" } });
    setIcon(back, "chevron-left");
    back.disabled = !prev;
    if (prev)
      back.onclick = () => {
        this.pinned = prev.id;
        this.draw();
      };
  }

  private drawQuestion(el: HTMLElement, q: Question) {
    const scale = this.round!.doc.scale;
    if (q.type === SCALE && scale) return this.drawScale(el, q, scale);
    this.drawPrompt(el, q);
    const refresh = () => updateFooter();
    const field = q.options.length ? this.drawOptions(el, q, refresh) : this.drawOpenAnswer(el, q, refresh);
    this.drawFiles(el, q, field.box);
    const updateFooter = this.drawQuestionFooter(el, q, field);
    updateFooter();
    this.focusContent(q.options.length ? el.querySelector<HTMLElement>(".lh-ask-opt") : field.box);
  }

  private drawPrompt(el: HTMLElement, q: Question) {
    // 依次呈现：材料 → 题目 → 作答区（AUD-44，不显示题号和难度代码）
    material(el, q, this.full(q), this.render);
    const text = plainBlockLinks(q.prompt ?? q.name ?? q.id);
    const promptEl = el.createDiv({ cls: "lh-ask-prompt", text, attr: { id: `lh-ask-p-${q.id}` } });
    // 题目句尾只放一个 ⓘ：为什么问，加上题目和选项里出现的术语说明
    const terms = termsIn([text, ...q.options.map((o) => o.label)].join("\n"), this.glossary);
    const tip = [q.why ? `为什么问：${q.why}` : "", ...terms.map((t) => `${t}：${this.glossary.get(t)}`)].filter(Boolean).join("\n");
    if (tip) infoTip(promptEl, tip, q.why ? "为什么问" : "术语");
  }

  private drawOpenAnswer(el: HTMLElement, q: Question, refresh: () => void): QuestionField {
    if (q.hint) el.createDiv({ cls: "lh-ask-hint", text: q.hint });
    const { box } = textField(el, "", q.hint ? "" : "写下你的回答");
    box.setAttr("aria-labelledby", `lh-ask-p-${q.id}`);
    box.addEventListener("input", refresh);
    if (q.answer !== SKIPPED) box.value = q.answer;
    return { box, other: () => false, answer: () => box.value.trim() ? { answer: box.value } : null };
  }

  private drawOptions(el: HTMLElement, q: Question, refresh: () => void): QuestionField {
    let chosen: string | null = null;
    const opts = el.createDiv({ cls: "lh-ask-options" });
    const rec = /^(\S+?)(?:[（(](.*)[）)])?$/.exec(q.recommend ?? "");
    const all = displayOptions(q.type, q.options);
    const keys = all.map((o) => o.key);
    // 选中状态统一由 optionView 算：选中的实心圆点，有选中时其余变淡
    const paint = () => {
      const v = optionView(keys, chosen);
      opts.toggleClass("has-sel", v.hasSel);
      opts.querySelectorAll<HTMLElement>(".lh-ask-opt").forEach((x, n) => {
        x.toggleClass("is-on", v.on[n]);
        x.setAttr("aria-checked", String(v.on[n]));
        x.setAttr("data-state", v.on[n] ? "on" : "off");
      });
    };
    opts.setAttr("role", "radiogroup");
    const chooseOption = (b: HTMLElement, key: string, focusOther: boolean) => {
      chosen = key;
      opts.querySelectorAll(".lh-ask-opt").forEach((x) => x.removeClass("is-pressed"));
      paint();
      void b.offsetWidth;
      b.addClass("is-pressed"); // 点下去的一下回应
      updateThought();
      refresh();
      if (focusOther && key === OTHER) window.setTimeout(() => think.box.focus(), 30);
    };
    const keyByBtn = new WeakMap<HTMLElement, string>();
    for (const o of all) {
      const b = opts.createEl("button", { cls: "lh-ask-opt" + (o.key === OTHER ? " is-other" : ""), attr: { role: "radio", "aria-checked": "false", "data-state": "off", "aria-keyshortcuts": o.key, type: "button" } });
      keyByBtn.set(b, o.key);
      b.createSpan({ cls: "lh-ask-opt-dot" });
      const body = b.createSpan({ cls: "lh-ask-opt-body" });
      body.createSpan({ text: o.label.replace(/`/g, "") }); // 路径两边的反引号不露出来
      if (rec && o.key === rec[1] && o.label !== DELETE) { // 删除只能自己选，不标推荐
        b.addClass("is-rec");
        b.createSpan({ cls: "ls-tag lh-pill", text: "推荐" });
        if (rec[2]) body.createSpan({ cls: "lh-meta", text: rec[2] }); // 推荐理由挂在这个选项下面
      }
      b.createSpan({ cls: "lh-ask-opt-key", text: o.key }); // 字母键选择保留，但不显示（CSS 隐藏，读屏读 aria-keyshortcuts）
      b.onclick = () => chooseOption(b, o.key, true);
    }
    // W3C ARIA APG RadioGroup 漫游焦点：上下左右与 Home/End 在选项间移动并同步选中（经过「其他」时不抢走焦点，按 Enter/点按再进输入框）
    const roving = rovingGroup(opts, {
      selector: ":scope > .lh-ask-opt",
      orientation: "both",
      activateOnFocus: true,
      onActivate: (item) => {
        const key = keyByBtn.get(item);
        if (key) chooseOption(item, key, false);
      },
    });
    // 按字母键直接选（输入框里打字不算）
    el.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
      const hit = Array.from(opts.querySelectorAll<HTMLElement>(".lh-ask-opt")).find((x) => x.querySelector(".lh-ask-opt-key")?.textContent === e.key.toUpperCase());
      if (hit) {
        e.preventDefault();
        hit.click();
      }
    });
    const think = textField(el, "补一句", "可以不写");
    think.box.addEventListener("input", refresh);
    // 没有常驻的输入框：点「+ 补一句」才展开；选了「其他」或这题以前补过，就直接展开
    const wrap = think.box.parentElement!;
    const add = createEl("button", { cls: "ls-btn-text lh-ask-add", text: "+ 补一句", attr: { type: "button" } });
    wrap.before(add);
    wrap.addClass("is-hidden");
    const revealThink = () => {
      wrap.removeClass("is-hidden");
      add.addClass("is-hidden");
    };
    add.onclick = () => {
      revealThink();
      think.box.focus();
    };
    // 回到答过的题：原来的答案填好
    const old = q.answer === SKIPPED ? "" : q.answer;
    think.box.value = q.thought;
    if (q.thought) revealThink();
    if (old) {
      const key = old.startsWith(OTHER + "：") ? OTHER : old.split(/[\s（(]/)[0];
      const btn = Array.from(el.querySelectorAll<HTMLElement>(".lh-ask-opt")).find((b) => b.querySelector(".lh-ask-opt-key")?.textContent === key);
      if (btn) {
        chosen = key;
        el.querySelector<HTMLElement>(".lh-ask-options")?.addClass("has-sel");
        btn.addClass("is-on");
        btn.setAttr("aria-checked", "true");
        btn.setAttr("data-state", "on");
        roving.sync(btn);
        if (key === OTHER) {
          think.box.value = old.slice(OTHER.length + 1);
          revealThink();
        }
      }
    }

    const updateThought = () => {
      think.head?.setText(chosen === OTHER ? "你的回答" : "补一句");
      think.box.placeholder = chosen === OTHER ? q.hint ?? "写下你的回答" : "可以不写";
      think.box.toggleClass("is-required", chosen === OTHER);
      if (chosen === OTHER) revealThink();
    };
    updateThought();
    return {
      box: think.box,
      other: () => chosen === OTHER,
      answer: () => chosen === null ? null : { answer: chosen === OTHER ? otherAnswer(think.box.value) : chosen, thought: chosen === OTHER ? "" : think.box.value.trim() },
    };
  }

  private drawFiles(el: HTMLElement, q: Question, box: HTMLTextAreaElement) {
    // 交材料的题：上传区（📎 多选、拖进来、粘贴；缩略图；× 去掉）
    if (q.files !== null) {
      const files = q.files;
      const sec = el.createDiv({ cls: "lh-field lh-ask-files" });
      const head = sec.createDiv({ cls: "lh-ask-files-head" });
      head.createSpan({ cls: "lh-label", text: "附件" });
      const status = head.createSpan({ cls: "lh-meta" });
      const take = (picked: File[]) => void this.upload(q, picked, status);
      const zone = attachZone(null, box, take, sec);
      this.dropTo = take;
      head.prepend(zone.clip);
      sec.appendChild(zone.tray);
      const dir = attachDir(this.path);
      zone.draw(files.map((name) => {
        const f = this.app.vault.getFileByPath(`${dir}/${name}`);
        return {
          name,
          url: f && isImage(name) ? this.app.vault.getResourcePath(f) : null,
          onRemove: () => void this.removeFile(q, name),
        };
      }));
      status.setText(files.length ? `${files.length} 个` : "可以多选，也可以拖进来");
      if (!q.options.length && !q.hint) box.placeholder = "没有就写“没有”";
      const anchor = box.parentElement;
      if (anchor) el.insertBefore(sec, anchor);
    }
  }

  private drawQuestionFooter(el: HTMLElement, q: Question, field: QuestionField) {
    // 底部：左边上一题（图标），中间没法往下时的提示，右边「跳过这题」「下一题」（顺序在 styles/shell.css）
    const foot = el.createDiv({ cls: "lh-ask-foot" });
    this.prevButton(foot.createSpan({ cls: "lh-ask-foot-l" }), q);
    const mid = foot.createSpan({ cls: "lh-ask-foot-c" });
    const skip = mid.createEl("button", { cls: "ls-btn-text", text: "跳过这题" });
    skip.onclick = () => {
      this.pinned = null;
      const a = { answer: SKIPPED, thought: q.options.length ? field.box.value.trim() : undefined };
      void this.step(async () => this.afterSkip(await this.svc.answer(this.path, q.id, a)), true);
    };
    const right = foot.createSpan({ cls: "lh-ask-foot-r" });
    const block = right.createSpan({ cls: "lh-ask-block lh-meta" });
    const submit = right.createEl("button", { cls: "ls-btn-primary", text: this.isLast(q) ? "完成" : "下一题" });
    const ready = () => !!q.files?.length || (!!field.answer() && (!field.other() || !!field.box.value.trim()));
    submit.onclick = () => {
      if (!ready()) return;
      this.pinned = null;
      const answer = field.answer();
      if (answer) void this.save(q, answer);
      else void this.step(() => this.svc.advance(this.path)); // 只交了材料
    };
    return () => {
      submit.disabled = !ready();
      block.setText(submit.disabled ? optionBlockedHint({ hasOptions: q.options.length > 0, other: field.other() }) : "");
    };
  }

  /** 答完这一题就没有别的没答的了：按钮写「完成」 */
  private isLast(q: Question) {
    const { answered, skipped, total } = this.round!.plan;
    const counted = !!q.answer || !!q.files?.length;
    return answered + skipped.length + (counted ? 0 : 1) >= total;
  }

  private async scorePortrait(path: string) {
    try {
      await scorePortraitScale(this.svc.store, path, logicalToday());
      this.portraitScore = { ok: true };
    } catch (e) {
      const error = (e as Error).message;
      this.portraitScore = { ok: false, error };
      new Notice("问卷已保存，没计分成：" + error);
    }
  }

  /** 当场跳完整轮：不交 AI，直接删掉（提醒是「这次先不做」并归档）；删之前重读一遍，别的设备刚补了回答就不删 */
  private async afterSkip(r: Round): Promise<Round> {
    if (!r.skippedAll) return r;
    try {
      this.gone = await discardAsk(this.svc.store, this.path, { onlyIfAllSkipped: true, app: this.app });
      if (this.gone) recheckAutoReview(this.svc.store);
    } catch (e) {
      new Notice("没删掉：" + (e as Error).message);
    }
    return r;
  }

  /** 存一题的回答，翻到下一题（带翻页动画） */
  private save = (q: Question, a: Answer) => {
    if (a.answer !== SKIPPED && reviewPeriodOfAsk(this.path)?.kind === "weekly") {
      void resetWeeklyZeroStreak(this.app, this.svc.store);
    }
    return this.step(() => this.svc.answer(this.path, q.id, a), true);
  };

  /** turn：答完一题翻到下一题，加一下翻页动画 */
  private async step(fn: () => Promise<Round>, turn = false) {
    if (this.busy) return;
    this.busy = true;
    try {
      this.round = await fn();
      if (turn) {
        this.contentEl.addClass("lh-ask-turn");
        window.setTimeout(() => this.contentEl.removeClass("lh-ask-turn"), 300);
      }
      this.draw();
    } catch (e) {
      new Notice("保存失败：" + (e as Error).message);
    } finally {
      this.busy = false;
    }
  }

  private async upload(q: Question, picked: File[], status: HTMLElement) {
    status.setText(`上传中…`);
    const files = await Promise.all(picked.map(async (f) => ({ name: f.name, data: await f.arrayBuffer(), mtime: f.lastModified || undefined })));
    this.pinned = q.id;
    await this.step(() => this.svc.attach(this.path, q.id, files));
  }

  private async removeFile(q: Question, name: string) {
    this.pinned = q.id;
    await this.step(() => this.svc.detach(this.path, q.id, name));
  }

  /** 结束页底栏：右边一排按钮，最后一个是「关闭」 */
  private doneFoot(buttons: [string, () => void, string?][] = []) {
    const right = this.contentEl.createDiv({ cls: "lh-ask-foot is-done" }).createDiv({ cls: "lh-btns" });
    for (const [text, fn, cls = "ls-btn"] of buttons) right.createEl("button", { cls, text, attr: { type: "button" } }).onclick = fn;
    const closeBtn = right.createEl("button", { cls: "ls-btn", text: "关闭", attr: { type: "button" } });
    closeBtn.onclick = () => this.close();
    this.focusContent(closeBtn);
  }

  /** 当场跳完整轮、已经删掉：提醒是「这次先不做」，不给重新答 */
  private drawGone(gone: Discarded) {
    const box = this.contentEl.createDiv({ cls: "lh-ask-done" });
    if (gone.how === "reminder") {
      box.createDiv({ cls: "lh-ask-done-title", text: "这次先不做" });
      box.createDiv({ cls: "lh-meta", text: "想做时去复盘页开始" });
      return this.doneFoot();
    }
    box.createDiv({ cls: "lh-ask-done-title", text: "这一轮已跳过" });
    box.createDiv({ cls: "lh-meta", text: "不再显示在待答里" });
    this.doneFoot([["重新答", () => void this.step(async () => {
      if (!(await restoreAsk(this.svc.store, this.path, gone.snapshot, { app: this.app }))) new Notice("这一轮已经从别的设备同步回来了，打开的是那一份");
      this.gone = null;
      return this.svc.open(this.path);
    }), "ls-btn-text"]]);
  }

  private drawDone() {
    if (this.gone) return this.drawGone(this.gone);
    const survey = this.round!.doc.survey;
    const box = this.contentEl.createDiv({ cls: "lh-ask-done" });
    if (this.round!.skippedAll) {
      // 打开时才发现整轮都跳过了（旧库、别的设备）：不自动删，不交 AI；要删去待答列表
      box.createDiv({ cls: "lh-ask-done-title", text: "这一轮都跳过了" });
      box.createDiv({ cls: "lh-meta", text: "不会交给 AI" });
      return this.doneFoot([["重新答", () => void this.step(() => this.svc.restart(this.path))]]);
    }
    box.createDiv({ cls: "lh-ask-done-mark", text: "✓" });
    box.createDiv({ cls: "lh-ask-done-title", text: survey ? `已答完${survey === "TwIVI" ? "价值观问卷" : survey}` : "已答完这一轮" });
    if (this.result === "改好了" || (survey === QUARTER_SURVEY && this.quarterScore?.ok) || this.portraitScore?.ok) {
      box.createDiv({ cls: "lh-meta", text: survey === QUARTER_SURVEY ? "已计分，分数写进本季季报" : survey ? "分数已写进画像" : "已按你的选择改好" });
      const closeBtn = this.contentEl.createDiv({ cls: "lh-ask-foot is-done" }).createDiv({ cls: "lh-btns" }).createEl("button", { cls: "ls-btn", text: "关闭", attr: { type: "button" } });
      closeBtn.onclick = () => this.close();
      this.focusContent(closeBtn);
      return;
    }
    const thinking = !survey && Platform.isDesktopApp && !!this.hub && thinkingNext(this.hub.queue.jobs, this.path);
    if (thinking) box.createDiv({ cls: "lh-ask-thinking", text: "AI 在处理你的回答…" });
    let message = "点「关闭」回到卡片，接着往下走";
    if (survey === QUARTER_SURVEY) {
      if (!Platform.isDesktopApp) message = "已答完，回电脑上点「计分」";
      else if (this.quarterScore && !this.quarterScore.ok) message = `没计分成：${this.quarterScore.error}`;
      else message = "点「计分」，分数写进本季季报";
    } else if (survey === "TwIVI") message = this.portraitScore && !this.portraitScore.ok ? `没计分成：${this.portraitScore.error}` : "还没计分，计分后写进画像";
    else if (this.result === "未同步") message = "文件还没同步下来，等一会再试";
    else if (this.result === "交给 AI") message = Platform.isDesktopApp
      ? "已交给 AI，关掉面板也不会中断；没做完的在右上角 AI 状态里重试"
      : `已排到电脑。${PHONE_QUEUE_NOTE}`;
    else if (!survey && this.ai) message = "这一轮在等 AI 批改";
    box.createDiv({ cls: "lh-meta", text: message });
    const row = this.contentEl.createDiv({ cls: "lh-ask-foot is-done" });
    const prev = previousAnswered(this.round!.doc, null);
    if (prev && !this.round!.doc.questions.some(q => q.confirm)) {
      const back = row.createEl("button", { cls: "ls-btn-text", attr: { type: "button" } });
      setIcon(back.createSpan(), "chevron-left");
      back.createSpan({ text: "上一题" });
      back.onclick = () => {
        this.pinned = prev.id;
        this.draw();
      };
    } else row.createDiv();
    const right = row.createDiv({ cls: "lh-btns" });
    if (survey === QUARTER_SURVEY && Platform.isDesktopApp) {
      const score = right.createEl("button", { cls: "ls-btn-primary", text: "计分", attr: { type: "button" } });
      tooltip(score, "插件计分，分数写进这一季的季报");
      score.onclick = () => void scoreQuarterScales(this.app, this.svc.store, this.path).then(
        () => { this.quarterScore = { ok: true }; this.draw(); },
        (e) => {
          const msg = (e as Error).message;
          this.quarterScore = { ok: false, error: msg };
          new Notice("没计分成：" + msg);
          this.draw();
        },
      );
    } else if (survey === "TwIVI") {
      // 画像问卷答完已自动计分；没计分成才露按钮重试
      const score = right.createEl("button", { cls: "ls-btn-primary", text: this.portraitScore && !this.portraitScore.ok ? "重新计分" : "计分", attr: { type: "button" } });
      score.onclick = async () => {
        score.disabled = true;
        try { await this.scorePortrait(this.path); }
        finally { this.draw(); }
      };
    } else if (survey) {
      // 季度量表在手机上不计分
    } else if (this.ai && this.result !== "交给 AI" && !queuedGrade(this.hub, this.path)) {
      // 交给 AI 以后不再出「批改」：没做完的在右上角 AI 状态里重试。这里只补没交出去的（文件没同步下来、交的时候出错）
      const retry = async () => {
        if (this.busy) return false as const;
        this.busy = true;
        try {
          this.result = await settleRound(this.svc.store, this.path, logicalToday(), this.ai!);
          this.draw();
        } finally { this.busy = false; }
        return false as const;
      };
      aiButton(right, "重试", "根据回答批改并准备下一轮", retry, { className: "ls-btn-primary" });
    }
    const closeBtn = right.createEl("button", { cls: "ls-btn", text: "关闭", attr: { type: "button" } });
    closeBtn.onclick = () => this.close();
    this.focusContent(right.querySelector<HTMLElement>(".ls-btn-primary") ?? closeBtn);
  }
}
