// 用起点到当前位置的距离判定，斜向滑动也能取消长按。
type Point = { clientX: number; clientY: number };
export const withinHoldSlop = (distance: number) => distance < 8;

export function startTouchHold(origin: Point, activate: () => void, delay = 400) {
  const timer = setTimeout(activate, delay);
  const cancel = () => clearTimeout(timer);
  return {
    move(point: Point) {
      if (!withinHoldSlop(Math.hypot(point.clientX - origin.clientX, point.clientY - origin.clientY))) cancel();
    },
    cancel,
  };
}
