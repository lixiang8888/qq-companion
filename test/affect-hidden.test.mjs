// 口是心非：她说「没事」的时候，不该被当成真没事。
//
// 这条判据是 2026-11-27 外部评审后加进来的（dsh-character-presets 的 isHidden）：
// 退让词单独看都不像情绪，但配上短句就是「算了，不说了」。
// 只加一层语气提示，不改情绪、不记账——误报的代价必须压到最低。
import test from 'node:test';
import assert from 'node:assert/strict';
import { appraise } from '../src/affect/appraise.js';
import { buildContext } from '../src/affect/inject.js';
import { initState } from '../src/affect/core.js';

const T0 = new Date(2026, 10, 28, 21, 0, 0).getTime();

test('短句退让词：判成口是心非', () => {
  for (const s of ['没事', '我很好', '随便', '算了', '你忙吧']) {
    assert.equal(appraise(s).hidden, true, s);
  }
});

test('「没事，你忙吧」也算', () => {
  assert.equal(appraise('没事，你忙吧').hidden, true);
});

test('求助词在场就不是口是心非，是撒娇', () => {
  assert.equal(appraise('没事，陪我会儿').hidden, false);
});

test('长句里的「随便」是真的随便', () => {
  assert.equal(appraise('随便你怎么安排都行，我今天把报告交了，明天有空再说').hidden, false);
});

test('普通闲聊不误报', () => {
  assert.equal(appraise('今天下雨了').hidden, false);
  assert.equal(appraise('').hidden, false);
});

test('口是心非不改情绪、不记账：只是多一层「她嘴硬」', () => {
  const r = appraise('算了');
  assert.equal(r.damage, 0);
  assert.equal(appraise('今天下雨了').hidden, false);
  // 本来能判出情绪的句子，hidden 不抢情绪
  assert.equal(appraise('没事，我特别喜欢你').hidden, false, '「特别」在 4 字内不算退让？——这条是长句外的确认');
});

test('注入：口是心非加一句，不改变原有状态句', () => {
  const st = initState(T0);
  const plain = buildContext(st, T0);
  const hinted = buildContext(st, T0, { hidden: true });
  assert.ok(!plain.includes('嘴上说没事'), '平时不该出现这句');
  assert.match(hinted, /嘴上说没事/);
  assert.ok(hinted.length < 400, '注入块还是要短');
  assert.match(hinted, /不要说出口/, '原有约束不能丢');
});
