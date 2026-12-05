// 连发合并：连续几条消息攒成一轮，安静窗口从最后一条算起。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMailbox, mergeTexts } from '../src/mailbox.js';

const msg = (text, chatId = 'private:42') => ({ chatId, userId: '42', text });

/** 手动调度器：不真等 3 秒，测试里自己决定什么时候"窗口到点"。 */
function fakeScheduler() {
  const timers = [];
  const fireAt = (i) => {
    const t = timers[i];
    timers[i] = null;
    t.fn();
  };
  return {
    later: (fn, ms) => { timers.push({ fn, ms }); return timers.length - 1; },
    clear: (h) => { if (typeof h === 'number') timers[h] = null; },
    fire() {
      const i = timers.findLastIndex((t) => t && typeof t.fn === 'function');
      assert.ok(i >= 0, '没有待触发的窗口');
      fireAt(i);
    },
    /** 按毫秒数找那个定时器（安静窗口 3000 / 总封顶 5000）。 */
    fireMs(ms) {
      const i = timers.findIndex((t) => t && t.ms === ms && typeof t.fn === 'function');
      assert.ok(i >= 0, `没有 ${ms} 毫秒的定时器`);
      fireAt(i);
    },
    get pending() { return timers.filter((t) => t && typeof t.fn === 'function').length; },
  };
}

test('三条连发：只触发一次，三条都在，顺序不变', async () => {
  const s = fakeScheduler();
  const got = [];
  const box = createMailbox({ windowMs: 3000, later: s.later, clear: s.clear, onFlush: (b) => { got.push(b); return 'ok'; } });

  box.push(msg('在吗'));
  box.push(msg('睡了吗'));
  box.push(msg('我跟你说个事'));
  assert.equal(got.length, 0, '窗口还没到，不该发');
  assert.equal(box.pending, 3);

  s.fire();
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].texts, ['在吗', '睡了吗', '我跟你说个事']);
  assert.deepEqual(got[0].msgs.map((m) => m.text), ['在吗', '睡了吗', '我跟你说个事'], '整条消息也带过去：媒体要按消息等预处理');
  assert.equal(box.pending, 0);
});

test('每条新消息都把安静窗口重置：间隔短就一直等（但总封顶还在）', () => {
  const s = fakeScheduler();
  const got = [];
  const box = createMailbox({ windowMs: 3000, maxWaitMs: 5000, later: s.later, clear: s.clear, onFlush: (b) => { got.push(b); } });
  box.push(msg('一'));
  box.push(msg('二'));
  assert.equal(s.pending, 2, '旧安静窗口被清掉；安静窗口 + 总封顶各一个');
  s.fire();
  assert.equal(got.length, 1);
});

// 2026-12-05：他一直发个不停时不能无限等——第一句之后最多 5 秒就开一轮，
// 这 5 秒里进来的都算同一轮。
test('5 秒封顶：一直有新消息也最多等到第一句之后 5 秒', () => {
  const s = fakeScheduler();
  const got = [];
  const box = createMailbox({ windowMs: 3000, maxWaitMs: 5000, later: s.later, clear: s.clear, onFlush: (b) => { got.push(b); } });
  box.push(msg('一'));
  box.push(msg('二'));   // 安静窗口被重置到 3 秒后，但封顶不会往后推
  box.push(msg('三'));
  assert.equal(got.length, 0, '还在攒');
  s.fireMs(5000);        // 第一句之后 5 秒，封顶到点
  assert.deepEqual(got.map((b) => b.texts), [['一', '二', '三']], '窗口内的话要合并');
  assert.equal(box.pending, 0);
  assert.equal(s.pending, 0, '两个定时器都清掉，不能反过来再触发一次');
});

test('封顶关掉（maxWaitMs=0）：退回纯安静窗口', () => {
  const s = fakeScheduler();
  const got = [];
  const box = createMailbox({ windowMs: 3000, maxWaitMs: 0, later: s.later, clear: s.clear, onFlush: (b) => { got.push(b); } });
  box.push(msg('一'));
  assert.equal(s.pending, 1, '只有安静窗口');
  s.fireMs(3000);
  assert.deepEqual(got.map((b) => b.texts), [['一']]);
});

test('隔了一次窗口再说话：是两轮', () => {
  const s = fakeScheduler();
  const got = [];
  const box = createMailbox({ windowMs: 3000, later: s.later, clear: s.clear, onFlush: (b) => { got.push(b); } });
  box.push(msg('一'));
  s.fire();
  box.push(msg('二'));
  s.fire();
  assert.deepEqual(got.map((b) => b.texts), [['一'], ['二']]);
});

test('windowMs=0：立刻发，不攒', () => {
  const got = [];
  const box = createMailbox({ windowMs: 0, onFlush: (b) => { got.push(b); } });
  box.push(msg('一'));
  box.push(msg('二'));
  assert.deepEqual(got.map((b) => b.texts), [['一'], ['二']]);
});

test('换了个聊天对象：旧的先发出去，不能把两段对话混成一轮', () => {
  const s = fakeScheduler();
  const got = [];
  const box = createMailbox({ windowMs: 3000, later: s.later, clear: s.clear, onFlush: (b) => { got.push(b); } });
  box.push(msg('一', 'private:42'));
  box.push(msg('二', 'private:99'));
  assert.deepEqual(got.map((b) => [b.chatId, b.texts]), [['private:42', ['一']]]);
  s.fire();
  assert.deepEqual(got.map((b) => [b.chatId, b.texts]), [['private:42', ['一']], ['private:99', ['二']]]);
});

test('push 的 promise 在一轮跑完时拿到结果', async () => {
  const s = fakeScheduler();
  const box = createMailbox({ windowMs: 3000, later: s.later, clear: s.clear, onFlush: async () => '结果' });
  const p1 = box.push(msg('一'));
  const p2 = box.push(msg('二'));
  s.fire();
  assert.equal(await p1, '结果');
  assert.equal(await p2, '结果');
});

test('合并后的文本：正常拼接；太长就留最近的部分并说清楚', () => {
  assert.equal(mergeTexts(['在吗', '睡了吗']), '在吗\n睡了吗');
  const long = mergeTexts(['啊'.repeat(3000), '嗯'.repeat(3000)]);
  assert.ok(long.length <= 4000 + 20, `别无限长：${long.length}`);
  assert.ok(long.endsWith('嗯'.repeat(10)), '要留住他最后说的话');
  assert.match(long, /前面太长/);
});
