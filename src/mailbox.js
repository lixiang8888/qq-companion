// 连发合并：他连着打三条，她只该想一次。
//
// 两条时间线：
//   · 安静窗口（windowMs，从**最后一条**算）：每条新消息重新点一次，安静下来才开一轮。
//   · 总封顶（maxWaitMs，从**第一句**算）：他一直发个不停时，最多等这么久就开一轮，
//     不能无限等下去（2026-12-05 用户要求：有消息先进，5 秒内还有就合并，到点就处理）。
// 为什么不是每条都回：一次「在吗 / 睡了吗 / 我跟你说个事」是**一个念头**，
// 分三次回既不像人，也多烧三次模型调用。
//
// 只做攒和发，不认识消息里的内容，所以可以离线测。

export const DEFAULT_WINDOW_MS = 3000;
export const DEFAULT_MAX_WAIT_MS = 5000;
// 合并后的文本上限：跟单条入站一致。超了留最近的——他刚说的话才是要回答的。
export const MAX_MERGED_CHARS = 4000;

export function mergeTexts(texts, max = MAX_MERGED_CHARS) {
  const joined = (texts || []).map((t) => String(t ?? '')).join('\n');
  if (joined.length <= max) return joined;
  return `（前面太长，没看完）\n${joined.slice(-max)}`;
}

/**
 * @param {object} o
 * @param {number} [o.windowMs] 安静窗口；0 = 不合并（每条立刻一轮）
 * @param {number} [o.maxWaitMs] 从第一句算的封顶；0 = 不封顶
 * @param {(fn: Function, ms: number) => any} [o.later] 注入的调度器
 * @param {(h: any) => void} [o.clear]
 * @param {(batch: {chatId: string, userId: string, texts: string[], msgs: object[], last: object}) => any} [o.onFlush]
 */
export function createMailbox({ windowMs = DEFAULT_WINDOW_MS, maxWaitMs = DEFAULT_MAX_WAIT_MS, later = (fn, ms) => setTimeout(fn, ms), clear = (h) => clearTimeout(h), onFlush = () => {} } = {}) {
  let timer = null;      // 安静窗口
  let capTimer = null;   // 总封顶（从第一句算）
  let batch = null;

  const stopTimer = () => {
    if (timer !== null) {
      clear(timer);
      timer = null;
    }
  };
  const stopCap = () => {
    if (capTimer !== null) {
      clear(capTimer);
      capTimer = null;
    }
  };

  function flush() {
    stopTimer();
    stopCap();
    const b = batch;
    batch = null;
    if (!b) return undefined;
    const result = onFlush({ chatId: b.chatId, userId: b.userId, texts: b.texts.slice(), msgs: b.msgs.slice(), last: b.last });
    for (const resolve of b.waiters) resolve(result);
    return result;
  }

  function push(msg) {
    // 换了聊天对象：旧的那批先发出去，不能把两段对话混成一轮。
    if (batch && batch.chatId !== msg.chatId) flush();
    const first = !batch;
    if (first) batch = { chatId: msg.chatId, userId: msg.userId, texts: [], msgs: [], waiters: [], last: msg };
    batch.texts.push(String(msg.text ?? ''));
    batch.msgs.push(msg);
    batch.last = msg;
    const done = new Promise((resolve) => batch.waiters.push(resolve));
    if (windowMs <= 0) {
      flush();
      return done;
    }
    stopTimer();
    timer = later(flush, windowMs);
    // 封顶只从第一句算一次：中间来多少条都不往后推。
    if (first && maxWaitMs > 0) capTimer = later(flush, maxWaitMs);
    return done;
  }

  return {
    push,
    flush,
    get pending() { return batch ? batch.texts.length : 0; },
  };
}
