// 局后反应的解析（她也用同一套情绪词表写「看完这个视频」）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGameReaction } from '../src/game.js';

test('游戏反应：标签和强度照旧', () => {
  const r = parseGameReaction('「第 3 波」差点没顶住。[玩:爽 3]', '第 3 波被突破，输了');
  assert.equal(r.label, '爽');
  assert.equal(r.intensity, 3);
  assert.ok(r.anchored);
});

test('看视频也用同一套：认 [看:触动 2] 这种标签', () => {
  const r = parseGameReaction('「第一条热评」说得挺准。[看:触动 2]', '热评第一：「第一条热评」', { tag: '看' });
  assert.equal(r.label, '触动');
  assert.equal(r.intensity, 2);
  assert.equal(r.anchored, true);
  assert.doesNotMatch(r.thought, /\[看/);
});
