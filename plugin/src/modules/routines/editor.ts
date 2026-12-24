import { DraftModal, readTimeRange, timeRange } from "../../ui/draftModal";
import { tooltipScope } from "../../ui/tooltip";
// 例行事项面板：两块，「习惯」和「提醒」，各自能添加、改名、删除（提醒还能改多久一次）。
//   习惯：每天打卡，没有间隔（写在 # 习惯 下面，间隔 1）。提醒：每 n 天一次（至少 2 天），或每周固定几天，不分组。
// 改动先攒在草稿里，页面不实时预览；点「完成」才一次写进 整理/22 例行/例行表.md，
// ×、Esc、点遮罩都是取消，这次的改动全部丢掉。
// 新库的例行表自带几条示例（template/整理/22 例行/例行表.md），用户不要就在面板里删掉。
import { Notice, setIcon, type App } from "obsidian";
import { enter, leave, stay } from "../../ui/leave";
import type { RoutineService } from "./service";
import { MIN_REMINDER_INTERVAL, RoutineDraft, TIME_ERROR } from "./table";
import { cadenceLabel, checkName, weekdaysLabel, isIcon, minInterval, parseTable, splitIcon, timeCol, type Cadence, type Routine } from "./engine";
import { isSheet, popup } from "../../ui/popup";
import { rovingGroup } from "../../ui/focus";
import { numberField } from "../../ui/numberField";
import { segSlide } from "../../ui/segSlide";
import { slideIn } from "../../ui/slide";

/** 两格时间合成例行表时间栏：都空为 ""；只填开始为 HH:MM；都填为 HH:MM-HH:MM */
function readRange(a: string, b: string): { ok: true; value: string; time?: string; end?: string } | { ok: false } {
  const r = readTimeRange(a, b);
  if (r === null) return { ok: false };
  if (r === "empty") return { ok: true, value: "" };
  return { ok: true, value: timeCol({ time: r.start, end: r.end }), time: r.start, end: r.end };
}

/** 图标浮层里的常用 emoji（习惯常见的事） */
const ICONS = ["🏃", "🚶", "🧘", "🏋️", "🚴", "🏊", "📖", "✍️", "🎸", "🎨", "💧", "🥗", "🍎", "💊", "😴", "🛏️", "🧹", "🧺", "🌱", "🐶", "💰", "📵", "🙏", "☀️"];

/** 星期按钮的顺序：周一到周日（0 = 周日） */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAME = "日一二三四五六";

/** 「多久一次」小浮层：分段切换「每几天 / 每周」，下面是天数步进或一到日七个格子。每点一下就交给 pick；pick 返回 false = 不合规，保持原样 */
const cadenceText = (c: Cadence) => (c.weekdays ? weekdaysLabel(c.weekdays) : `每 ${c.interval} 天`);

function cadencePop(anchor: HTMLElement, start: Cadence, min: number, pick: (c: Cadence) => boolean, onClose?: () => void) {
  let cur = start;
  let lastDays = start.interval ?? 7;
  /** 切到「每周」还没点哪一天：先都不勾，点了第一天才改（以前默认勾今天，再点别的就成了两天） */
  let choosing = false;
  popup(anchor, "lh-cadence-pop", "多久一次", (el) => {
    const seg = el.createDiv({ cls: "lh-seg lh-cadence-seg", attr: { role: "radiogroup", "aria-label": "按天数还是按星期" } });
    const body = el.createDiv({ cls: "lh-cadence-body" });
    const tabs = (["每几天", "每周"] as const).map((text) => seg.createEl("button", { text, attr: { type: "button", role: "radio" } }));
    let slide: (() => void) | null = null;
    let shownWeekly: boolean | null = null;
    const paint = () => {
      const weekly = choosing || !!cur.weekdays;
      tabs.forEach((b, i) => { b.toggleClass("is-on", (i === 1) === weekly); b.setAttr("aria-checked", String((i === 1) === weekly)); });
      (slide ??= segSlide(seg))();
      // 换了「每几天 / 每周」：下面的内容从切过去的方向滑进来（ui/slide.ts）；同一种里点格子不动
      const dir = shownWeekly === null || shownWeekly === weekly ? 0 : weekly ? 1 : -1;
      shownWeekly = weekly;
      body.empty();
      slideIn(body, dir, "cadence");
      if (!weekly) {
        numberField(body, {
          value: cur.interval!,
          min,
          prefix: "每",
          suffix: "天",
          groupLabel: "间隔",
          inputLabel: "间隔天数",
          decrementLabel: "减少一天",
          incrementLabel: "增加一天",
          onChange: (v) => {
            if (!pick({ interval: v })) return false;
            cur = { interval: v };
            lastDays = v;
            return true;
          },
        });
        return;
      }
      const days = body.createDiv({ cls: "lh-day-picks", attr: { role: "group", "aria-label": "每周哪几天" } });
      for (const d of WEEK) {
        const picked = choosing ? [] : cur.weekdays!;
        const on = picked.includes(d);
        const b = days.createEl("button", {
          cls: "lh-day-pick" + (on ? " is-on" : ""),
          text: DAY_NAME[d],
          attr: { type: "button", "aria-pressed": String(on), "data-state": on ? "on" : "off", "aria-label": "周" + DAY_NAME[d] },
        });
        b.onclick = () => {
          const next = on ? picked.filter((x) => x !== d) : [...picked, d].sort();
          if (!next.length) return; // 至少留一天
          if (pick({ weekdays: next })) {
            cur = { weekdays: next };
            choosing = false;
          }
          paint();
        };
      }
      rovingGroup(days, { selector: ":scope > button", orientation: "horizontal", activateOnFocus: false });
    };
    tabs[0].onclick = () => { if (choosing) { choosing = false; paint(); return; } if (!cur.weekdays) return; if (pick({ interval: lastDays })) cur = { interval: lastDays }; paint(); };
    tabs[1].onclick = () => {
      if (choosing || cur.weekdays) return;
      choosing = true;
      paint();
    };
    paint();
  }, { sheet: isSheet(), onClose });
}

export class RoutineEditor extends DraftModal {
  private draft!: RoutineDraft;
  /** 每次重画时收集：添加框里打了字没按「添加」的，点「完成」时先当作添加 */
  private flushes: (() => void)[] = [];
  private focusAdd: boolean | null = null;
  /** kind：只编辑习惯或只编辑提醒（两张卡片各有自己的铅笔）；不给 = 两块都有。
   *  opts.onSaved：例行表写成功后（关弹窗、刷新之前）调 */
  constructor(app: App, private svc: RoutineService, private today: string, private onChange: () => void, private kind?: "habit" | "reminder",
    private opts: { onSaved?: () => Promise<void> } = {}) {
    super(app);
  }

  async onOpen() {
    this.frame(this.kind === "habit" ? "编辑习惯" : this.kind === "reminder" ? "编辑提醒" : "例行事项");
    tooltipScope(this.modalEl);
    this.draft = new RoutineDraft((await this.svc.readTable().catch(() => null)) ?? "");
    this.paint();
    this.focusContent(this.body.querySelector<HTMLElement>(".lh-ed-name"));
  }

  protected isDirty(): boolean {
    if ((this.draft?.ops.length ?? 0) > 0) return true;
    const names = Array.from(this.body?.querySelectorAll<HTMLInputElement>(".lh-ed-name") ?? []);
    if (names.some((i) => i.value.trim().length > 0)) return true;
    // 行的顺序和 paint() 画出来的一致：先习惯后提醒，只画这次编辑的那一种（否则下标对不上，没改也判成有改动）
    const all = parseTable(this.draft?.text ?? "").routines;
    const routines = [...(this.kind !== "reminder" ? all.filter((r) => r.habit) : []), ...(this.kind !== "habit" ? all.filter((r) => !r.habit) : [])];
    const rows = Array.from(this.body?.querySelectorAll<HTMLElement>(".lh-ed-row") ?? []);
    return rows.some((row, idx) => {
      const r = routines[idx];
      if (!r) return false;
      const rn = row.querySelector<HTMLInputElement>(".lh-ed-rname")?.value.trim() ?? r.name;
      const times = Array.from(row.querySelectorAll<HTMLInputElement>(".lh-ed-time"));
      const changedTime = times.length >= 2
        ? times[0].value.trim() !== (r.time ?? "") || times[1].value.trim() !== (r.end ?? "")
        : (times[0]?.value.trim() ?? timeCol(r)) !== timeCol(r);
      return rn !== r.name || changedTime;
    });
  }

  onClose() {
    this.contentEl.empty();
    this.onChange();
  }

  /** 点「完成」：把草稿里的改动一次写进例行表 */
  protected async save() {
    for (const flush of this.flushes) flush();
    await this.svc.applyEdits(this.draft.ops, this.today);
    await this.opts.onSaved?.().catch((e) => console.error("[咕咕] 例行保存后", e));
  }

  /** 草稿里加一个改动；不合规时提示并返回 false。成功后整块重画（草稿还没写盘，没有滚动和闪烁的包袱） */
  private change(fn: () => void): boolean {
    try {
      fn();
      return true;
    } catch (e) {
      new Notice((e as Error).message, 6000);
      return false;
    }
  }

  private paint() {
    this.body.empty();
    this.flushes = [];
    const routines = parseTable(this.draft.text).routines;
    if (this.kind !== "reminder") this.part(this.body, true, routines.filter((r) => r.habit));
    if (this.kind !== "habit") this.part(this.body, false, routines.filter((r) => !r.habit));
    this.focusAdd = null;
  }

  private part(parent: HTMLElement, habit: boolean, list: Routine[]) {
    const part = parent.createDiv({ cls: "lh-ed-part" });
    // 只编辑一类时标题已经写明；两类同屏才分别标「习惯」「提醒」
    if (!this.kind) part.createDiv({ cls: "lh-ed-part-head" }).createSpan({ cls: "lh-ed-part-title", text: habit ? "习惯" : "提醒" });
    this.addRow(part, habit);
    const rows = part.createDiv({ cls: "lh-ed-rows" });
    this.foldRows(rows, habit ? "habit" : "reminder", list, (rows, r) => this.row(rows, r));
  }

  /** 顶部添加区，两行：名字 / 多久一次（习惯是「每天」）+ 几点 + 添加 */
  private addRow(parent: HTMLElement, habit: boolean) {
    const add = parent.createDiv({ cls: "lh-ed-add" });
    const name = add.createEl("input", { cls: "lh-ed-name", attr: { type: "text", placeholder: habit ? "新习惯，如：喝水" : "新提醒，如：洗毛巾", enterkeyhint: "done", "aria-label": habit ? "习惯名" : "提醒名" } });
    let cadence: Cadence = { interval: 7 };
    const fields = add.createDiv({ cls: "lh-ed-add-fields" });
    const every = fields.createDiv({ cls: "lh-ed-every" });
    if (habit) every.createSpan({ cls: "lh-label", text: "每天" });
    else {
      const btn = every.createEl("button", { cls: "ls-btn lh-ed-cadence", text: cadenceText(cadence), attr: { type: "button", "aria-haspopup": "dialog", "aria-label": "多久一次" } });
      btn.onclick = () => cadencePop(btn, cadence, MIN_REMINDER_INTERVAL, (c) => {
        if (c.weekdays?.length === 7) {
          new Notice("每天的事请建成习惯");
          return false;
        }
        cadence = c;
        btn.setText(cadenceText(c));
        return true;
      });
    }
    // 可以顺便写几点：只填开始是日历上一条细线，填起止是带勾的时间块
    const at = fields.createDiv({ cls: "lh-ed-at" });
    at.createSpan({ cls: "lh-label", text: "几点" });
    const { from, to } = timeRange(at, "开始（可以不填）", "结束（可以不填）");
    const btn = fields.createEl("button", { cls: "ls-btn", text: "添加", attr: { type: "button" } });
    const err = add.createDiv({ cls: "lh-ed-err lh-meta" });
    const check = () => {
      const bad = name.value.trim() ? checkName(name.value.trim()) : null;
      const range = readRange(from.value, to.value);
      err.setText(bad ?? (!range.ok ? TIME_ERROR : ""));
      btn.disabled = !name.value.trim() || !!bad || !range.ok;
    };
    name.addEventListener("input", check);
    from.addEventListener("input", check);
    to.addEventListener("input", check);
    check();
    const addDraft = () => {
      const n = name.value.trim();
      const range = readRange(from.value, to.value);
      if (!range.ok) throw new Error(TIME_ERROR);
      // 习惯名字开头写了 emoji（「🏃 跑步」）就当图标；提醒不用图标，原样当名字
      const { icon, name: bare } = habit ? splitIcon(n) : { icon: undefined, name: n };
      this.draft.add({ name: bare, habit, ...(habit ? { interval: 1 } : cadence) });
      if (range.value || icon) this.draft.edit(bare, { ...(range.value ? { time: range.value } : {}), ...(icon ? { icon } : {}) });
    };
    const submit = () => {
      if (btn.disabled) return;
      if (!this.change(addDraft)) return;
      this.focusAdd = habit;
      this.paint(); // 重画后焦点回到这个添加框，接着加下一条
    };
    this.flushes.push(() => {
      if (name.value.trim()) addDraft(); // 不合规会抛错，commit 会提示并停住
    });
    if (this.focusAdd === habit) name.focus();
    btn.onclick = submit;
    for (const box of [name, from, to]) box?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) submit();
    });
  }

  /** 名字前的图标按钮：点开选一个 emoji、粘贴别的，或者不要图标 */
  private iconButton(row: HTMLElement, r: Routine, name: () => string) {
    const btn = row.createEl("button", { cls: "ls-btn-icon lh-ed-icon" + (r.icon ? "" : " is-empty"), attr: { type: "button", "aria-label": `换图标：${r.name}`, "aria-haspopup": "dialog" } });
    if (r.icon) btn.setText(r.icon);
    else setIcon(btn, "smile-plus");
    const set = (icon: string) => this.change(() => this.draft.edit(name(), { icon })) && this.paint();
    btn.onclick = () => popup(btn, "lh-icon-pop", "选图标", (el, close) => {
      const grid = el.createDiv({ cls: "lh-icon-grid" });
      for (const e of ICONS) {
        const b = grid.createEl("button", { cls: "lh-icon-pick" + (e === r.icon ? " is-on" : ""), text: e, attr: { type: "button", "aria-label": e } });
        b.onclick = () => (close(), set(e));
      }
      const foot = el.createDiv({ cls: "lh-icon-foot" });
      const own = foot.createEl("input", { attr: { type: "text", placeholder: "或粘贴一个 emoji", "aria-label": "别的 emoji", enterkeyhint: "done" } });
      const pick = () => {
        const v = own.value.trim();
        if (!isIcon(v)) return false;
        close();
        set(v);
        return true;
      };
      // 手机 emoji 键盘点一下、粘贴进来就是一个 emoji：直接选上，不用再按回车
      own.addEventListener("input", () => void pick());
      own.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.isComposing) return;
        if (!pick()) new Notice("图标只能放一个 emoji");
      });
      if (r.icon) {
        const none = foot.createEl("button", { cls: "ls-btn-text", text: "不要图标", attr: { type: "button" } });
        none.onclick = () => (close(), set(""));
      }
    }, { sheet: isSheet() });
  }

  private row(parent: HTMLElement, r: Routine) {
    const row = parent.createDiv({ cls: "lh-ed-row" });
    let cur = r.name; // 名字框失焦会改草稿但不重画（免得吞掉同时点的按钮），所以名字用这个最新的
    let curTime = { time: r.time ?? "", end: r.end ?? "" };
    if (r.project) row.createSpan({ cls: "ls-tag ls-tag-outline lh-routine-project", text: r.project });
    if (r.habit) this.iconButton(row, r, () => cur); // 提醒不用图标
    const nameEl = row.createEl("input", { cls: "lh-ed-rname", attr: { type: "text", value: r.name, "aria-label": "名字" } });
    // 控件组：宽屏跟在名字后面，窄屏整体折到第二行（删除按钮留在第一行最右）
    const controls = row.createDiv({ cls: "lh-ed-controls" });
    // 习惯写「每天」；提醒是一个「多久一次」按钮（每 n 天 / 周三、周六），点开小浮层改。后面是几点（选填）：只填开始是细线，填起止是带勾时间块
    if (r.habit) controls.createDiv({ cls: "lh-ed-step lh-ed-daily", text: "每天" });
    else {
      const btn = controls.createEl("button", { cls: "ls-btn lh-ed-cadence", text: cadenceLabel(r), attr: { type: "button", "aria-haspopup": "dialog", "aria-label": `多久一次：${r.name}` } });
      let changed = false;
      btn.onclick = () => cadencePop(btn, r.weekdays ? { weekdays: r.weekdays } : { interval: r.interval }, minInterval(r),
        (c) => this.change(() => this.draft.edit(cur, c)) && (changed = true),
        () => { if (changed) this.paint(); });
    }
    const { wrap: timeWrap, from, to } = timeRange(controls, `开始时间：${r.name}`, `结束时间：${r.name}`, { start: r.time, end: r.end });
    const commitTime = (throwOnErr = false) => {
      if (from.value.trim() === curTime.time && to.value.trim() === curTime.end) return;
      const parsed = readRange(from.value, to.value);
      if (!parsed.ok) {
        if (throwOnErr) throw new Error(TIME_ERROR);
        new Notice(TIME_ERROR);
        from.value = curTime.time;
        to.value = curTime.end;
        return;
      }
      if (throwOnErr) {
        this.draft.edit(cur, { time: parsed.value });
        curTime = { time: parsed.time ?? "", end: parsed.end ?? "" };
        from.value = curTime.time;
        to.value = curTime.end;
      } else if (this.change(() => this.draft.edit(cur, { time: parsed.value }))) {
        curTime = { time: parsed.time ?? "", end: parsed.end ?? "" };
        from.value = curTime.time;
        to.value = curTime.end;
      } else {
        from.value = curTime.time;
        to.value = curTime.end;
      }
    };
    for (const box of [from, to]) box.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) box.blur();
    });
    timeWrap.addEventListener("focusout", (e) => {
      if (!timeWrap.contains(e.relatedTarget as Node | null)) commitTime();
    });
    this.flushes.push(() => commitTime(true));
    const commitName = () => {
      // 习惯名字开头写了 emoji 就换成图标（重画一次让图标按钮跟上）；提醒原样
      const { icon, name: v } = r.habit ? splitIcon(nameEl.value) : { icon: undefined, name: nameEl.value.trim() };
      if (v === cur && !icon) return;
      if (this.change(() => this.draft.edit(cur, { name: v, ...(icon ? { icon } : {}) }))) {
        cur = v;
        if (icon) this.paint();
      } else nameEl.value = cur;
    };
    nameEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) nameEl.blur();
    });
    nameEl.addEventListener("blur", commitName);

    // 删除：这一行就地变成确认；确认后从草稿里去掉，点「完成」才真删
    const del = row.createEl("button", { cls: "ls-btn-icon lh-ed-del", attr: { "aria-label": "删除" } });
    setIcon(del, "trash-2");
    del.onclick = () => {
      row.addClass("is-confirm");
      const ask = row.createDiv({ cls: "lh-ed-confirm" });
      enter(ask);
      ask.createSpan({ cls: "lh-meta", text: `删掉「${cur}」？记录会保留` });
      const no = ask.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } });
      const yes = ask.createEl("button", { cls: "ls-btn ls-btn-danger", text: "删除", attr: { type: "button" } });
      no.onclick = () => {
        ask.remove();
        row.removeClass("is-confirm");
      };
      yes.onclick = async () => {
        await leave(row);
        if (this.change(() => this.draft.remove(cur))) this.paint();
        else stay(row);
      };
    };
  }
}
