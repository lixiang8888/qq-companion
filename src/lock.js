// 一把最小的串行锁：同一把锁上的任务一个接一个跑，前一个抛错也不挡后面。
//
// 为什么需要：几个后台任务（读书/想一想）都会"开头 load 整份 → await 十几秒 → 整份 save"，
// 同一心跳里并发跑，后保存的会把先保存的改动整份盖掉（2026-12-04 审计）。消息走的是
// enqueue，后台任务没有队列；给它们一把自己的锁比塞进消息队列好——消息不能等在书后面。
//
// 纯逻辑：不读盘、不碰定时器。

/** @returns {(fn: () => any) => Promise<any>} */
export function createLock() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn, fn);
    tail = run.then(() => {}, () => {});
    return run;
  };
}
