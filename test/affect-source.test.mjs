// 来源过滤：引用回来的那句不是他这一轮说的话，不能拿来改她的情绪。
//
// 来源：QingyiPersonal 的「只认可归因证据」+ dsh-mind 的 isInjected（2026-11-27 评审）。
// 我们的具体形状：`withQuote` 把引用写成 `[他是在回复「…」] ` 缩在正文前面；
// 转发的聊天记录被包在一对括号里（`withoutStageDirections` 本来就会去掉）。
// 引用/转发照常给模型看，只是**不参与情绪判定**——否则他引一句「你真笨」就能把她惹毛。
import test from 'node:test';
import assert from 'node:assert/strict';
import { ownWords, withoutStageDirections } from '../src/message.js';
import { appraise } from '../src/affect/appraise.js';
import { detectDistress } from '../src/affect/distress.js';
import { createCompanion } from '../src/companion.js';
import { initState } from '../src/affect/core.js';

const T0 = Date.UTC(2026, 0, 1);

test('引用前缀剥掉，他自己写的话留下', () => {
  assert.equal(ownWords('[他是在回复「你真笨」] 你怎么看这一版'), '你怎么看这一版');
});

test('连发几条、每条都带引用：每条都剥', () => {
  const text = '[他是在回复「a」] 你好\n[他是在回复「b」] 在吗';
  assert.equal(ownWords(text), '你好\n在吗');
});

test('引用里的骂不算：他自己在问看法，不推「被凶」', () => {
  const r = appraise(ownWords('[他是在回复「闭嘴」] 你怎么看这句话'));
  assert.notEqual(r.emotion?.label, '被凶');
  assert.equal(r.damage, 0);
});

test('他自己在骂照常算', () => {
  const r = appraise(ownWords('[他是在回复「在吗」] 你真笨'));
  assert.equal(r.emotion.label, '被凶');
  assert.ok(r.damage > 0);
});

test('转发的聊天记录不算：括号里的内容本来就被剥掉', () => {
  const text = '你看这个（他转发了一段聊天记录，下面这些话不是他说的：\nA：你真笨\nB：滚）';
  assert.equal(withoutStageDirections(text).replace(/\s+/g, ' ').trim(), '你看这个');
  assert.equal(appraise(ownWords(text)).damage, 0);
});

test('引用里的求助不触发痛苦窗口', () => {
  assert.equal(detectDistress(ownWords('[他是在回复「我不想活了」] 你怎么看')), '');
});

test('聊天：引用一句骂人的话不扣信任，他自己说的话照常', async () => {
  let st = initState(T0);
  const prompts = [];
  const companion = createCompanion({
    load: () => st,
    save: (s) => { st = s; },
    session: { prompt: async (chatId, text, extra) => prompts.push({ extra }) },
    ownerQQ: '42',
    now: () => T0,
    memoryBlock: async () => '',
  });
  await companion.handleMessage({
    chatId: 'private:42', kind: 'private', userId: '42',
    text: '[他是在回复「你真笨」] 你怎么看这条',
  });
  assert.equal(st.relation.trust, 0.5, '引用不算他说的');
  assert.equal(st.damage === undefined, true);
  assert.equal(st.emotion.label, '');
});
