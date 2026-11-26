// 她发弹幕/评论：内容清洗、当天额度、失败不假装成功。
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLine, canSend, sendDanmaku, sendComment } from '../src/bilibili/interact.js';
import { createBiliRecords, noteSend } from '../src/bilibili/records.js';

const DAY = '2026-11-26';
const NOW = new Date(2026, 10, 26, 20, 0, 0).getTime();

test('清洗：去链接/@/换行/首尾引号，压空白', () => {
  assert.equal(cleanLine('  哈哈\n\n https://b23.tv/xx @小明  '), '哈哈');
  assert.equal(cleanLine('「好玩」'), '好玩');
  assert.equal(cleanLine('"有点东西"'), '有点东西');
  assert.equal(cleanLine('。。。！！'), '');
  assert.equal(cleanLine('一二三四五六', { max: 3 }), '一二三');
});

test('额度：按当天计数和上限算，失败日当天全停', () => {
  const cfg = { danmakuPerDay: 2, commentPerDay: 1 };
  let st = createBiliRecords();
  st = noteSend(st, { at: NOW, day: DAY, kind: 'danmaku', text: 'a', ok: true });
  st = noteSend(st, { at: NOW + 1, day: DAY, kind: 'danmaku', text: 'b', ok: true });
  assert.equal(canSend(st, { kind: 'danmaku', day: DAY, cfg }), false);
  assert.equal(canSend(st, { kind: 'comment', day: DAY, cfg }), true);
  st = noteSend(st, { at: NOW + 2, day: DAY, kind: 'comment', text: 'c', ok: true });
  assert.equal(canSend(st, { kind: 'comment', day: DAY, cfg }), false);
  // 失败日：当天什么都不发
  let bad = createBiliRecords();
  bad = noteSend(bad, { at: NOW, day: DAY, kind: 'danmaku', text: 'a', ok: false });
  bad = noteSend(bad, { at: NOW + 1, day: DAY, kind: 'danmaku', text: 'b', ok: false });
  assert.equal(canSend(bad, { kind: 'danmaku', day: DAY, cfg }), false);
  assert.equal(canSend(bad, { kind: 'comment', day: DAY, cfg }), false);
});

test('发弹幕：页面里 POST，成功/失败都原样交回', async () => {
  const okBrowser = { calls: [], async evaluate(expr) { this.calls.push(expr); return { ok: true, code: 0 }; } };
  assert.deepEqual(await sendDanmaku({ browser: okBrowser, bvid: 'BV1', cid: 8, text: '好看', progressSec: 12 }), { ok: true, code: 0 });
  assert.ok(okBrowser.calls.some((e) => /\/x\/v2\/dm\/post/.test(e)));
  assert.ok(okBrowser.calls.some((e) => /BV1/.test(e)));

  const noCsrf = { async evaluate() { return { ok: false, reason: 'no-csrf' }; } };
  assert.deepEqual(await sendDanmaku({ browser: noCsrf, bvid: 'BV1', cid: 8, text: 'x', progressSec: 1 }), { ok: false, reason: 'no-csrf' });
});

test('发评论：找到输入框→点→打字→点发布→重新拉到这条才算成功', async () => {
  const calls = { clicks: [], typed: [], evals: [] };
  const browser = {
    calls,
    async evaluate(expr) {
      calls.evals.push(expr);
      if (/contenteditable/.test(expr)) return { x: 10, y: 20 };
      if (/发布|发送/.test(expr)) return { x: 30, y: 40 };
      if (/x\/v2\/reply/.test(expr)) return { count: 1, replies: [{ member: { uname: '我' }, like: 0, content: { message: '好好笑' } }] };
      return null;
    },
    async click(x, y) { calls.clicks.push([x, y]); },
    async insertText(text) { calls.typed.push(text); },
  };
  const out = await sendComment({ browser, text: '好好笑', aid: 7, sleep: async () => {} });
  assert.deepEqual(out, { ok: true });
  assert.deepEqual(calls.clicks, [[10, 20], [30, 40]]);
  assert.deepEqual(calls.typed, ['好好笑']);
});

test('发评论：找不到输入框 / 拉不到自己那条，都算失败，不假装发了', async () => {
  const noInput = { async evaluate() { return null; }, async click() {}, async insertText() {} };
  assert.deepEqual(await sendComment({ browser: noInput, text: 'x', aid: 7, sleep: async () => {} }), { ok: false, reason: 'no-input' });

  const notVerified = {
    async evaluate(expr) {
      if (/contenteditable/.test(expr)) return { x: 1, y: 2 };
      if (/发布|发送/.test(expr)) return { x: 3, y: 4 };
      if (/x\/v2\/reply/.test(expr)) return { count: 0, replies: [] };
      return null;
    },
    async click() {}, async insertText() {},
  };
  assert.deepEqual(await sendComment({ browser: notVerified, text: 'x', aid: 7, sleep: async () => {} }), { ok: false, reason: 'not-verified' });
});
