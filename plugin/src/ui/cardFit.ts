/** 列表型 md 卡片的内容行数标记（不量尺寸，只按 DOM 条数标类）：
 *  is-short：1–2 行（或空状态，配合空态降 bar 规则让同排伙伴知道自己不是高卡） */
export function syncCardFit(col: HTMLElement): void {
  const id = col.dataset.card;
  if (id === "events") {
    const total = col.querySelectorAll(".lh-tt").length;
    col.classList.toggle("is-short", total > 0 && total <= 2);
    return;
  }
  if (id === "reminders" || id === "todo") {
    const err = col.querySelector(".lh-error");
    const n = col.querySelectorAll(".lh-card-body > .lh-snap .lh-item").length;
    col.classList.toggle("is-short", !err && n <= 2);
    return;
  }
  if (id === "queue") {
    col.classList.toggle("is-short", col.querySelectorAll(".lh-later-row").length <= 2);
    return;
  }
  if (id === "experience") {
    col.classList.toggle("is-short", col.querySelectorAll(".lh-rm-bar").length <= 2);
    return;
  }
  if (id === "report-adjust") {
    col.classList.toggle("is-short", col.querySelectorAll(".lh-rp-adj").length <= 2);
    return;
  }
  if (id === "works") {
    col.classList.toggle("is-short", col.querySelectorAll(".lh-work").length <= 2);
  }
}
