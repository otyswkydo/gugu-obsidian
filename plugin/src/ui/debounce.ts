/** 防抖：run(delay) 重新计时，delay 毫秒内没有新的 run 才执行一次；cancel 取消还没执行的那次。
 *  Obsidian 的 debounce 每个实例延迟固定，这里每次调用的延迟可以不同。 */
export function debouncer(fn: () => void): { run(delay: number): void; cancel(): void } {
  let timer: number | null = null;
  const cancel = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
  return {
    run(delay) {
      cancel();
      timer = window.setTimeout(() => {
        timer = null;
        fn();
      }, delay);
    },
    cancel,
  };
}
