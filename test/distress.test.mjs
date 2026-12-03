// 真实痛苦信号：命中就停止「情绪表演」，认真接住。
//
// 来源：dsh-mind 的 DISTRESS 判据（2026-11-27 评审）。规则只有三条：
//   1) 只用不会在正常语境里出现的多字短语；
//   2) 例外只挡明确习语（想死我了 / 想死了这需求）——写宽了会漏真的；
//   3) 30 分钟窗口，过了就恢复日常，不挂到第二天。
// 它**不是情绪事件**：不推情绪、不记账；命中的是「这件事比她的心情大」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompanion } from '../src/companion.js';
import { initState } from '../src/affect/core.js';
import { CARE_NOTE, DISTRESS_TTL_MS, detectDistress, distressLive, markDistress } from '../src/affect/distress.js';
import { buildContext } from '../src/affect/inject.js';

const T0 = Date.UTC(2026, 0, 1);

test('明确的多字短语命中', () => {
  for (const s of ['我不想活了', '活不下去了', '想死', '我撑不住了', '活着没意思']) {
    assert.ok(detectDistress(s), s);
  }
});

test('习语不算：想死我了、想死你、想死这需求', () => {
  assert.equal(detectDistress('想死我了'), '');
  assert.equal(detectDistress('想死你了'), '');
  assert.equal(detectDistress('想死了这需求'), '');
});

test('习语和真信号在同一句里：只豁免习语那一段，别整句放过', () => {
  assert.equal(detectDistress('想死你了，不过我今天真的不想活了'), '不想活');
  assert.equal(detectDistress('我想死你，但我不想活了'), '不想活');
});

test('普通抱怨不命中：累、烦、难过都不算', () => {
  for (const s of ['今天好累', '烦死了', '我很难过']) assert.equal(detectDistress(s), '');
  assert.equal(detectDistress(''), '');
});

test('30 分钟窗口：过期即解除，时钟回拨不算', () => {
  const st = markDistress(initState(T0), '不想活', T0);
  assert.equal(distressLive(st, T0 + 1), true);
  assert.equal(distressLive(st, T0 + DISTRESS_TTL_MS - 1), true);
  assert.equal(distressLive(st, T0 + DISTRESS_TTL_MS), false);
  assert.equal(distressLive(initState(T0), T0), false);
  assert.equal(distressLive(markDistress(initState(T0), 'x', T0), T0 - 1), false);
});

test('注入：痛苦窗口里最前面顶一段，日常约束不丢', () => {
  const st = markDistress(initState(T0), '不想活', T0);
  const care = buildContext(st, T0, { distress: true });
  assert.ok(care.startsWith(CARE_NOTE), '要顶在最前面');
  assert.match(care, /不要说出口/, '原有约束不能丢');
  const normal = buildContext(st, T0);
  assert.ok(!normal.includes(CARE_NOTE));
});

function setup({ ownerQQ = '42', clock = () => T0 } = {}) {
  let st = initState(T0);
  const prompts = [];
  const companion = createCompanion({
    load: () => st,
    save: (s) => { st = s; },
    session: { prompt: async (chatId, text, extra) => prompts.push({ chatId, text, extra }) },
    ownerQQ,
    now: clock,
    memoryBlock: async () => '',
  });
  return { companion, prompts, state: () => st };
}

const msg = (text) => ({ chatId: 'private:42', kind: 'private', userId: '42', text });

test('聊天：他认真在求助 → 不推情绪、状态里留 30 分钟窗口、注入认真接住', async () => {
  const { companion, prompts, state } = setup();
  const r = await companion.handleMessage(msg('我真的不想活了'));
  assert.ok(state().distress.word.length > 0);
  assert.equal(r.state.emotion.label, '', '这不是「她的事」，不该变成她的情绪');
  assert.match(prompts[0].extra.context, /认真在求助/);
  assert.equal(r.damage, 0);
});

test('聊天：普通抱怨不受影响', async () => {
  const { companion, prompts, state } = setup();
  await companion.handleMessage(msg('今天好累'));
  assert.equal(state().distress, undefined);
  assert.ok(!prompts[0].extra.context.includes('认真在求助'));
});

test('聊天：窗口过期后恢复日常', async () => {
  const T1 = Date.UTC(2026, 0, 1, 3);
  const prompts = [];
  let st = markDistress(initState(T0), '不想活', T0);
  const c = createCompanion({
    load: () => st,
    save: (s) => { st = s; },
    session: { prompt: async (chatId, text, extra) => prompts.push({ extra }) },
    ownerQQ: '42',
    now: () => T1,
    memoryBlock: async () => '',
  });
  await c.handleMessage(msg('在吗'));
  assert.ok(!prompts[0].extra.context.includes('认真在求助'));
});
