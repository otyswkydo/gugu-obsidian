import { snapWindow, SHOWN } from "./snapWindow";

/** 收件箱另有规定：先露 6 行 */
const INBOX_SHOWN = 6;
export const shownFor = (cardId: string) => (cardId === "inbox" ? INBOX_SHOWN : SHOWN);
const ROWS = ":scope > :is(.lh-item, .lh-tile, .lh-later-row, .lh-habit, .lh-proj)";
/** 每张卡片里的列表超过 max 行（界面规则「列表行」；收件箱另定 6 行）就把行挪进吸附小窗，先露 max 行、下一行露一截。滑到哪儿记着（这次打开主页期间） */
export function capRows(body: HTMLElement, key: string, max = SHOWN) {
  const lists = [body, ...Array.from(body.querySelectorAll<HTMLElement>(".lh-list, .lh-later, .lh-habits"))].filter(
    (el) => !el.closest(".lh-fold, .lh-snap, .lh-planner, .lh-pf, .lh-month, .lh-ask"),
  );
  lists.forEach((list, i) => {
    const rows = Array.from(list.querySelectorAll<HTMLElement>(ROWS));
    if (rows.length <= max) return;
    const { win, content } = snapWindow(list, `${key}#${i}`, { rows: max });
    rows[0].before(win);
    content.append(...rows);
  });
}
