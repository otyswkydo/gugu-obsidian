// 手机标签条的选中胶囊：换页时从上一页的位置用弹簧滑过来，越快拉得越长、越淡，停下回到实心
// （照 leibox glass-tab-menu 的选中块：弹簧 stiffness 330 / damping 26，按速度 scale(1 + .08t, 1 + .25t)，移动中变透；
//   https://leibox.pantoria.cn/docs/animations/glass-tab-menu ）。减少动态效果时直接放到位。

export interface PillSpot { x: number; w: number }

const STIFFNESS = 330;
const DAMPING = 26;
/** 速度到这个值（px/s）时拉伸、变淡到最大 */
const FULL_SPEED = 1200;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** 把 pill 从 from 弹到 to；onFrame 每帧回报当前位置（下一次换页从这里接着走），停下后调 onDone */
export function springPill(pill: HTMLElement, from: PillSpot | null, to: PillSpot, onFrame: (at: PillSpot) => void, onDone: () => void) {
  const put = (x: number, w: number, travel: number) => {
    pill.style.width = `${w}px`;
    pill.style.transform = `translateX(${x}px) scale(${1 + travel * 0.08}, ${1 + travel * 0.25})`;
    pill.style.opacity = String(1 - travel * 0.5);
    onFrame({ x, w });
  };
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const stop = () => { put(to.x, to.w, 0); onDone(); };
  if (!from || reduce || (from.x === to.x && from.w === to.w)) return stop();
  // 位置 p 从 0 到 1，x、宽度跟着 p 插值；半隐式欧拉，每帧分 3 小步（同参考实现）
  let p = 0, v = 0, last = 0;
  const dist = Math.abs(to.x - from.x) || 1;
  const tick = (time: number) => {
    if (!pill.isConnected) return;
    const dt = Math.min(0.032, (time - (last || time - 16)) / 1000);
    last = time;
    for (let i = 0; i < 3; i++) {
      const h = dt / 3;
      v += ((1 - p) * STIFFNESS - v * DAMPING) * h;
      p += v * h;
    }
    const done = Math.abs(1 - p) < 0.0005 && Math.abs(v) < 0.005;
    if (done) return stop();
    put(from.x + (to.x - from.x) * p, from.w + (to.w - from.w) * p, clamp01((Math.abs(v) * dist) / FULL_SPEED));
    window.requestAnimationFrame(tick);
  };
  put(from.x, from.w, 0);
  window.requestAnimationFrame(tick);
}
