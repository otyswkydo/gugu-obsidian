import { tooltip } from "../../ui/tooltip";
import { rovingGroup } from "../../ui/focus";
// 签到模块（整理/22 例行/签到）：顶部的心情 1–5。
// 分数存在 整理/22 例行/签到/YYYY-MM.md（每天一行）。心情的原因直接记进当天日记，去向（开心 / 困扰 / 日记）按分数选（#163）。
import { openRecord } from "../../ui/recordModal";
import { Notice } from "obsidian";
import type { CardContext, HomeModule } from "../../cards";
import { perStore } from "../../store";
import { dateHead, moodDest, moodPrompt, moodWhere, nextMood } from "./head";
import { CHECKIN_DIR } from "./log";
import { CheckinService } from "./service";
import { saveCapture } from "../capture";

const FACES = ["😣", "🙁", "😐", "🙂", "😄"];
const MOOD_WORDS = ["难受", "低落", "一般", "不错", "很好"];
const svc = perStore((store) => new CheckinService(store));
const watches = (path: string) => path.startsWith(CHECKIN_DIR + "/");

function date(el: HTMLElement, ctx: CardContext) {
  const d = ctx.today;
  el.addClass("lh-hero-date");
  const h = dateHead(d);
  el.createDiv({ cls: "lh-hero-big", text: h.big });
  el.createDiv({ cls: "lh-hero-sub", text: h.sub });
}

async function mood(el: HTMLElement, ctx: CardContext) {
  const d = ctx.today;
  const sv = svc(ctx.store);
  el.addClass("lh-status-row", "lh-mood-row");
  el.createSpan({ cls: "lh-status-label", text: "心情" });
  const word = el.createDiv({ cls: "lh-mood-word" });
  const circles = el.createDiv({ cls: "lh-status-circles" });
  // 原因（164 号票）：卡片右上角一个文字按钮「记一句」（照便当盒原型），点开写一条记录的弹窗：标题是跟着分数变的问句，小字写这句记到哪；还没选心情也能写，按「今天怎么样？」记进日记
  let cur = (await sv.get(d).catch(() => new Map<string, number>())).get("心情") ?? null;
  let saved = false;
  circles.setAttr("role", "radiogroup");
  circles.setAttr("aria-label", "心情");
  // 五个脸一直都在，选中的那个高亮；重画只改状态不换按钮，高亮的过渡和键盘焦点都留着
  const faces = FACES.map((face, i) => {
    const v = i + 1;
    const b = circles.createEl("button", { cls: "lh-circle lh-mood", text: face, attr: { type: "button", role: "radio", "aria-label": MOOD_WORDS[i] } });
    tooltip(b, { label: MOOD_WORDS[i], cls: "", draw: (tip) => tip.setText(v === cur ? "取消心情" : MOOD_WORDS[i]) });
    b.onclick = async () => {
      const before = cur;
      cur = nextMood(before, v);
      saved = false;
      paint();
      try {
        await sv.set(d, "心情", cur);
        ctx.refresh("week");
      } catch (e) {
        cur = before;
        paint();
        new Notice((before === v ? "心情没取消：" : "心情保存失败：") + (e as Error).message);
        ctx.refresh();
      }
    };
    return b;
  });
  const roving = rovingGroup(circles, { selector: ":scope > button.lh-mood", orientation: "horizontal", activateOnFocus: false });
  const paint = () => {
    word.setText(cur ? MOOD_WORDS[cur - 1] : "");
    word.toggleClass("is-none", !cur);
    faces.forEach((b, i) => {
      const on = i + 1 === cur;
      b.toggleClass("is-on", on);
      b.toggleClass("selected", on);
      b.setAttr("aria-checked", String(on));
      b.setAttr("data-state", on ? "on" : "off");
    });
    roving.sync();
    if (reason) reason.setText(saved ? "再记一句" : "记一句");
  };
  let reason: HTMLButtonElement | null = null;
  ctx.headerSlot((bar) => {
    const r = (reason = bar.createEl("button", { cls: "ls-btn-text lh-reason-btn", attr: { type: "button", "aria-haspopup": "dialog" } }));
    r.onclick = () => {
      const v = cur ?? 3;
      openRecord(ctx.app, {
        title: moodPrompt(v),
        placeholder: "写点什么",
        hint: moodWhere(v),
        submit: async (text) => {
          await saveCapture(ctx, text, [], moodDest(v));
          saved = true;
          paint();
        },
      }, r);
    };
  });
  paint();
}

export const checkin: HomeModule = {
  id: "checkin",
  cards: [
    { id: "date", column: "hero", order: 5, render: date },
    // 按需出现（ADR-0007）：签到过一次（有签到文件）才常驻；新库从「＋ 加模块」加
    { id: "checkin", column: "hero", order: 10, watches, render: mood },
  ],
};
