// .lifesystem/state.json 的读改写全走这一把锁：deviceState（经 vault.adapter）和 askHistory（经 Store）写的是同一个文件，
// 各用各的锁会互相覆盖。不依赖别的模块，两边都能引用、不成环。
let chain: Promise<unknown> = Promise.resolve();

export function withStateLock<T>(fn: () => Promise<T>): Promise<T> {
  const task = chain.catch(() => {}).then(fn);
  chain = task;
  return task;
}
