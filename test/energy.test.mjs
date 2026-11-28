// 回复代谢：说话会累。
//
// 来源：BioCore 的 homeostasis.metabolize_reply（2026-11-27 评审）。它补的是
// 「她不是永动机」——以前心情低才会慢，现在连着说十句也会慢下来。
// 数值是设计选择：成本 = 0.015 + 0.0004×字数（按 120 字封顶），安静一小时回 0.1。
import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyOf, initBody, metabolizeBody, replyCost, settleBody } from '../src/energy.js';
import { replyPlan } from '../src/affect/behavior.js';
import { initState } from '../src/affect/core.js';
import { createCompanion } from '../src/companion.js';

const T0 = Date.UTC(2026, 0, 1);
const hour = 3600e3;

test('老状态没有 body：按默认值起步，不抛错', () => {
  const b = bodyOf(initState(T0));
  assert.equal(b.energy, 0.7);
  assert.equal(b.fatigue, 0.2);
  assert.equal(bodyOf({ body: { energy: 'x' } }).energy, 0.7, '脏数据也回默认');
  assert.equal(initBody(T0).at, T0);
});

test('安静回血：一小时 +0.1，封顶 0.9，时钟回拨不推进', () => {
  const b = initBody(T0);
  assert.ok(Math.abs(settleBody(b, T0 + hour).energy - 0.8) < 1e-9);
  assert.equal(settleBody(b, T0 + 100 * hour).energy, 0.9);
  assert.ok(Math.abs(settleBody({ ...b, fatigue: 0.5 }, T0 + hour).fatigue - 0.38) < 1e-9);
  assert.equal(settleBody(b, T0 - hour).energy, b.energy);
});

test('成本：按字数涨，封顶 0.06', () => {
  assert.equal(replyCost(''), 0.015);
  assert.ok(replyCost('嗯'.repeat(30)) > replyCost('嗯'));
  assert.equal(replyCost('字'.repeat(500)), 0.06);
});

test('发一条：精力降、疲劳升', () => {
  const b = initBody(T0);
  const after = metabolizeBody(b, '字'.repeat(100), T0 + 60e3);
  assert.ok(after.energy < b.energy);
  assert.ok(after.fatigue > b.fatigue);
  assert.ok(Math.abs(after.energy - (0.7 - 0.6 * 0.055)) < 1e-9);
  assert.equal(after.at, T0 + 60e3);
});

test('精力低：回得更慢、只发一条；精力正常不受影响', () => {
  const tiredSt = { ...initState(T0), body: { energy: 0.2, fatigue: 0.6, at: T0 } };
  const normalSt = { ...initState(T0), body: { energy: 0.7, fatigue: 0.2, at: T0 } };
  const tired = replyPlan(tiredSt);
  const normal = replyPlan(normalSt);
  assert.ok(tired.delayMs > normal.delayMs);
  assert.ok(tired.maxParts <= normal.maxParts);
  assert.match(tired.reason, /精力低/);
});

function setup() {
  let st = initState(T0);
  const companion = createCompanion({
    load: () => st,
    save: (s) => { st = s; },
    session: { prompt: async () => '嗯' },
    ownerQQ: '42',
    now: () => T0,
    memoryBlock: async () => '',
  });
  return { companion, state: () => st };
}

test('聊天：身体状态落盘；说过的话才会扣精力', async () => {
  const { companion, state } = setup();
  await companion.handleMessage({ chatId: 'private:42', kind: 'private', userId: '42', text: '你好' });
  assert.equal(state().body.energy, 0.7, '只是聊一句，还没说话，不该扣');
  companion.noteSpoke('字'.repeat(100));
  assert.ok(state().body.energy < 0.7);
  assert.ok(state().body.fatigue > 0.2);
});
