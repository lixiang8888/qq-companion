import test from 'node:test';
import assert from 'node:assert/strict';
import { deskBatch, historyOf, visibleUserText } from '../src/desk.js';
import { splitReply } from '../src/message.js';

const T0 = new Date(2026, 11, 10, 20, 0).getTime();

test('deskBatch：造一个和 QQ 同形的消息，标记为桌面入口', () => {
  const b = deskBatch({ text: '在吗', ownerQQ: '42', at: T0, inboundSeq: 7 });
  assert.equal(b.texts.length, 1);
  assert.equal(b.last.text, '在吗');
  assert.equal(b.last.channel, 'desk');
  assert.equal(b.last.kind, 'private');
  assert.equal(String(b.last.userId), '42');
  assert.equal(b.last.at, T0);
  assert.equal(b.last.inboundSeq, 7);
  assert.deepEqual(b.msgs, [b.last]);
});

test('deskBatch：超长按 QQ 的口径截断，不让她读半句', () => {
  const b = deskBatch({ text: 'x'.repeat(5000), ownerQQ: '42', at: T0 });
  assert.equal(b.last.text.length, 4000 + '…（后面太长，没看完）'.length);
  assert.match(b.last.text, /…（后面太长，没看完）$/);
});

test('historyOf：assistant 去标记再按句分泡，user 原样', () => {
  const h = [
    { role: 'user', text: '在吗', at: T0 },
    { role: 'assistant', text: '嗯\n在呢[表情:疑惑]', at: T0 + 1000 },
  ];
  assert.deepEqual(historyOf(h, 10), [
    { role: 'user', texts: ['在吗'], at: T0 },
    { role: 'assistant', texts: ['嗯', '在呢'], at: T0 + 1000 },
  ]);
});

test('historyOf：只要最后 limit 条，空文本条目丢掉', () => {
  const h = Array.from({ length: 30 }, (_, i) => ({ role: 'user', text: `第${i}句`, at: i }));
  h.push({ role: 'assistant', text: '  ', at: 99 });
  const out = historyOf(h, 3);
  assert.equal(out.length, 3);
  assert.equal(out[2].texts[0], '第29句');
});

test('historyOf：长文本按在线同一口径拆条（关掉再开气泡数不变，不截断）', () => {
  const long = `【聊天记录】${'一'.repeat(2000)}`;
  const out = historyOf([{ role: 'assistant', text: long, at: T0 }], 5);
  assert.ok(out[0].texts.length > 1, '长消息和在线一样拆成多条气泡');
  assert.deepEqual(out[0].texts, splitReply(long), '和在线发出去的气泡完全一致');
  assert.equal(out[0].texts.join('').replace(/\s/g, ''), long.replace(/\s/g, ''), '一个字都不少');
});

test('historyOf：用户那句不显示内部图注和「他在回复…」前缀', () => {
  const note = '（你看了一眼他刚发来的图：一个穿红裙子的女孩。知道就行，别复述）';
  const h = [
    { role: 'user', text: `[他是在回复「昨天那句」] ${note}你看看这张`, at: T0 },
    { role: 'user', text: '（他发了一张图，你看不到内容——别猜，就说你看不到）在吗', at: T0 + 1 },
  ];
  const out = historyOf(h, 10);
  assert.deepEqual(out[0].texts, ['你看看这张']);
  assert.deepEqual(out[1].texts, ['在吗']);
  assert.equal(visibleUserText('正常一句话'), '正常一句话');
});

test('historyOf：表情行（她发的）原样保留', () => {
  const out = historyOf([
    { role: 'assistant', text: '嗯', at: T0 },
    { role: 'assistant', text: '（表情：无语）', at: T0 + 1 },
  ], 5);
  assert.deepEqual(out.map((m) => m.texts), [['嗯'], ['（表情：无语）']]);
});
