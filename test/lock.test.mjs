// 串行锁：同一把锁上的任务一个接一个；前一个抛错也不挡后面。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLock } from '../src/lock.js';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test('串行：同一把锁上的两个任务不会重叠', async () => {
  const lock = createLock();
  const events = [];
  const task = (name) => async () => {
    events.push(`${name}+`);
    await tick(5);
    events.push(`${name}-`);
    return name;
  };
  const both = Promise.all([lock(task('A')), lock(task('B'))]);
  assert.deepEqual(await both, ['A', 'B']);
  assert.deepEqual(events, ['A+', 'A-', 'B+', 'B-'], 'B 必须等 A 结束');
});

test('前一个抛错不影响后一个；返回值各自独立', async () => {
  const lock = createLock();
  const bad = lock(async () => { throw new Error('boom'); });
  const good = lock(async () => 'ok');
  await assert.rejects(bad, /boom/);
  assert.equal(await good, 'ok');
  // 锁没有被错误卡死：再来一个也能跑
  assert.equal(await lock(async () => 3), 3);
});
