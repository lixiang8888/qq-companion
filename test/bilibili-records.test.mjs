// 刷 B 站的账本：一场一条、发了什么一条、今天刷了几次。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SESSION_TTL, createBiliRecords, noteSession, noteSend, todayCounts, shouldWatch, biliLine,
} from '../src/bilibili/records.js';

const H = 3600e3;
const NOW = new Date(2026, 10, 26, 20, 0, 0).getTime();
const DAY = '2026-11-26';

const session = (over = {}) => ({
  at: NOW, day: DAY, minutes: 18, frames: 7, sends: 1,
  videos: [{ bvid: 'BV1aa', title: '第一个视频', up: '甲', duration: 191, watchedSec: 30 }],
  facts: '刷了 18 分钟，看了《第一个视频》（3:11，看完了）',
  label: '触动', intensity: 2, anchor: '第一个视频', thought: '有点意思',
  quit: false, ...over,
});

test('空账本形状', () => {
  const st = createBiliRecords();
  assert.equal(st.version, 1);
  assert.equal(st.last, null);
  assert.deepEqual(st.recent, []);
  assert.deepEqual(st.sends, []);
});

test('记一场：当天次数累加、last 覆盖、recent 封顶 10', () => {
  let st = createBiliRecords();
  st = noteSession(st, session());
  assert.equal(st.sessionsToday, 1);
  assert.equal(st.last.label, '触动');
  for (let i = 0; i < 12; i += 1) st = noteSession(st, session({ at: NOW + i * 1000 }));
  assert.equal(st.recent.length, 10);
  assert.equal(st.sessionsToday, 13);
});

test('跨天：sessionsToday 从 1 重新算', () => {
  let st = noteSession(createBiliRecords(), session());
  st = noteSession(st, session({ day: '2026-11-27', at: NOW + 24 * H }));
  assert.equal(st.sessionsToday, 1);
  assert.equal(st.day, '2026-11-27');
});

test('收发的文字：成功/失败都记，sends 封顶 30', () => {
  let st = createBiliRecords();
  st = noteSend(st, { at: NOW, day: DAY, kind: 'danmaku', bvid: 'BV1', title: 'T', text: '好看', ok: true, code: 0 });
  assert.equal(st.sends.length, 1);
  assert.equal(st.sends[0].ok, true);
  for (let i = 0; i < 35; i += 1) {
    st = noteSend(st, { at: NOW + i, day: DAY, kind: 'danmaku', bvid: 'BV1', title: 'T', text: `t${i}`, ok: false, reason: 'x' });
  }
  assert.equal(st.sends.length, 30);
});

test('同一天失败两次：记下封禁日，当天不再发', () => {
  let st = createBiliRecords();
  st = noteSend(st, { at: NOW, day: DAY, kind: 'comment', text: 'a', ok: false });
  st = noteSend(st, { at: NOW + 1, day: DAY, kind: 'comment', text: 'b', ok: false });
  assert.equal(st.lastSendFailDay, DAY);
  st = noteSend(st, { at: NOW + 2, day: '2026-11-27', kind: 'comment', text: 'c', ok: false });
  assert.equal(st.lastSendFailDay, DAY, '换天不重置上次失败日，但也不会再把新一天封掉');
});

test('「没核实到」（not-verified）不算两次失败封禁：可能其实发出去了', () => {
  let st = createBiliRecords();
  st = noteSend(st, { at: NOW, day: DAY, kind: 'comment', text: 'a', ok: false, reason: 'not-verified' });
  st = noteSend(st, { at: NOW + 1, day: DAY, kind: 'comment', text: 'b', ok: false, reason: 'not-verified' });
  assert.equal(st.lastSendFailDay, '');
});

test('今天的次数：分弹幕/评论/场次', () => {
  let st = noteSession(createBiliRecords(), session());
  st = noteSend(st, { at: NOW, day: DAY, kind: 'danmaku', text: 'a', ok: true });
  st = noteSend(st, { at: NOW + 1, day: DAY, kind: 'danmaku', text: 'b', ok: true });
  st = noteSend(st, { at: NOW + 2, day: DAY, kind: 'comment', text: 'c', ok: false });
  assert.deepEqual(todayCounts(st, DAY), { sessions: 1, danmaku: 2, comments: 1 });
  assert.deepEqual(todayCounts(st, '2026-11-27'), { sessions: 0, danmaku: 0, comments: 0 });
});

test('闸门：他安静够久、心情够、今天没刷满', () => {
  const base = { now: NOW, lastUserAt: NOW - 40 * 60e3, lastWatchAt: 0, sessionsToday: 0, mood: 0.6 };
  assert.equal(shouldWatch(base), true);
  assert.equal(shouldWatch({ ...base, lastUserAt: NOW - 5 * 60e3 }), false, '他刚说完话');
  assert.equal(shouldWatch({ ...base, mood: 0.1 }), false, '心情太低');
  assert.equal(shouldWatch({ ...base, sessionsToday: 1, maxPerDay: 1 }), false, '今天刷满了');
  assert.equal(shouldWatch({ ...base, lastWatchAt: NOW - 10 * 60e3 }), false, '刚刷过，先缓缓');
  assert.equal(shouldWatch({ ...base, lastUserAt: 0 }), false, '还没说过话');
});

test('面板一行：有记录才显示，过期不说', () => {
  assert.equal(biliLine(createBiliRecords(), NOW), null);
  const st = noteSession(createBiliRecords(), session());
  const line = biliLine(st, NOW + H);
  assert.match(line.text, /最近在看/);
  assert.match(line.text, /第一个视频/);
  assert.equal(line.at, NOW);
  // 过期（超过 48 小时）就当没发生：她不会拿两天前的事当「我刚看了」。
  assert.equal(biliLine(st, NOW + SESSION_TTL + 1), null);
});

test('「没核实到」+ 一次真失败：不能凑成两次失败封一天', () => {
  let st = createBiliRecords();
  st = noteSend(st, { at: NOW, day: DAY, kind: 'comment', text: 'a', ok: false, reason: 'not-verified' });
  st = noteSend(st, { at: NOW + 1, day: DAY, kind: 'comment', text: 'b', ok: false, reason: 'no-csrf' });
  assert.equal(st.lastSendFailDay, '', '只有一次硬失败，不该封');
});
