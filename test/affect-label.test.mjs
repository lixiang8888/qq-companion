// 标签层：她「现在什么感觉」只看最近半小时。
//
// 以前标签跟着强度指数衰减：一次强刺激（强度 0.75）要挂两个多小时才清，
// 看起来像她一直在演。dsh-mind 的做法是数值层和标签层分开：
//   数值层答「攒了多少」，标签层答「刚刚发生了什么」——最近 30 分钟谁拿到的分最多。
// 强度语义不变（还是用来判「刚被戳到」和发几条），只是标签不再跟它一起漂。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EMOTION_HALF_MS, LABEL_WINDOW_MS, initState, pushEmotion, settle, stateHash } from '../src/affect/core.js';

const T0 = Date.UTC(2026, 0, 1);
const min = 60e3;

test('一次强刺激：30 分钟后标签走，强度按自己的半衰期慢慢散', () => {
  const st = pushEmotion(initState(T0), { v: 0.15, a: 0.75, d: 0.25, intensity: 0.75, label: '被凶' }, T0);
  assert.equal(st.emotion.label, '被凶');
  assert.equal(settle(st, T0 + 5 * min).emotion.label, '被凶', '半衰期内还在');
  const later = settle(st, T0 + LABEL_WINDOW_MS + min);
  assert.equal(later.emotion.label, '', '窗口过了就回到没标签');
  assert.equal(later.emotion.labelAt, 0);
  assert.ok(later.emotion.intensity > 0, '强度还在自己衰减，不归零');
});

test('两小时内连续被夸：标签一直是「被夸」', () => {
  let st = initState(T0);
  st = pushEmotion(st, { v: 0.8, a: 0.45, d: 0.6, intensity: 0.5, label: '被夸' }, T0);
  st = pushEmotion(st, { v: 0.8, a: 0.45, d: 0.6, intensity: 0.5, label: '被夸' }, T0 + 40 * min);
  st = pushEmotion(st, { v: 0.8, a: 0.45, d: 0.6, intensity: 0.5, label: '被夸' }, T0 + 80 * min);
  assert.equal(st.emotion.label, '被夸');
  assert.equal(settle(st, T0 + 100 * min).emotion.label, '被夸', '最后一次还在窗口里');
});

test('被夸 40 分钟后被凶：新的事赢过旧的事', () => {
  let st = pushEmotion(initState(T0), { v: 0.8, a: 0.45, d: 0.6, intensity: 0.6, label: '被夸' }, T0);
  st = pushEmotion(st, { v: 0.15, a: 0.75, d: 0.25, intensity: 0.7, label: '被凶' }, T0 + 40 * min);
  assert.equal(st.emotion.label, '被凶');
  assert.equal(st.emotion.labelAt, T0 + 40 * min);
});

test('窗口里两种都在：谁的分多算谁', () => {
  let st = pushEmotion(initState(T0), { v: 0.8, a: 0.45, d: 0.6, intensity: 0.8, label: '被夸' }, T0);
  st = pushEmotion(st, { v: 0.15, a: 0.75, d: 0.25, intensity: 0.3, label: '被凶' }, T0 + 2 * min);
  assert.equal(st.emotion.label, '被夸', '分高的那个');
});

test('settle 幂等：同一时刻调两次结果一样，事件不重复记', () => {
  const st = pushEmotion(initState(T0), { v: 0.45, a: 0.8, d: 0.2, intensity: 0.55, label: '羞' }, T0);
  const now = T0 + 3 * min;
  const a = settle(st, now);
  const b = settle(a, now);
  assert.deepEqual(a, b);
  assert.equal(a.emotion.recent.length, 1);
});

test('重放：同一事件序列算两次，哈希一致', () => {
  const run = () => {
    let s = initState(T0);
    s = pushEmotion(s, { v: 0.8, a: 0.45, d: 0.6, intensity: 0.5, label: '被夸' }, T0);
    s = pushEmotion(s, { v: 0.25, a: 0.3, d: 0.3, intensity: 0.4, label: '低落' }, T0 + 10 * min);
    return settle(s, T0 + 20 * min);
  };
  assert.equal(stateHash(run()), stateHash(run()));
  assert.ok(EMOTION_HALF_MS > 0);
});
