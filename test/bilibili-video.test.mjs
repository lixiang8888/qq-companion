// 视频页事实、弹幕 XML、热评、播放控制。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isLoggedIn, readVideo, parseDanmakuXml, readDanmaku, readReplies,
  startPlayback, playbackState, stopPlayback,
} from '../src/bilibili/video.js';

function fakeBrowser(fn) {
  const calls = { evals: [] };
  return {
    calls,
    async evaluate(expr) {
      calls.evals.push(expr);
      return typeof fn === 'function' ? fn(expr) : fn;
    },
  };
}

test('登录检查：nav 接口说登录了才算', async () => {
  assert.equal(await isLoggedIn(fakeBrowser({ isLogin: true })), true);
  assert.equal(await isLoggedIn(fakeBrowser({ isLogin: false })), false);
  assert.equal(await isLoggedIn(fakeBrowser(() => { throw new Error('网络断了'); })), false);
});

test('读视频事实：从 __INITIAL_STATE__.videoData 取，缺 bvid 报错', async () => {
  const vd = {
    bvid: 'BV1aa', aid: 7, cid: 8, title: '标题', up: 'UP 名',
    duration: 191, desc: '简介', stat: { view: 10, danmaku: 2, reply: 3 },
  };
  const v = await readVideo(fakeBrowser(vd));
  assert.deepEqual(v, {
    bvid: 'BV1aa', aid: 7, cid: 8, title: '标题', up: 'UP 名',
    duration: 191, desc: '简介', stat: { view: 10, danmaku: 2, reply: 3 },
  });
  await assert.rejects(() => readVideo(fakeBrowser({ title: '没有 bvid' })));
});

test('弹幕 XML：解析总条数，按时间/长度/上限抽样本', () => {
  const xml = [
    '<i><chatserver>chat.bilibili.com</chatserver>',
    '<d p="1.50000,1,25,16777215,1,0,abc,def">哈哈</d>',
    '<d p="2.00000,1,25,16777215,1,0,abc,def">这画面有点东西</d>',
    '<d p="3.00000,1,25,16777215,1,0,abc,def">。</d>',
    '<d p="4.00000,1,25,16777215,1,0,abc,def">啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊</d>',
    '</i>',
  ].join('');
  const all = parseDanmakuXml(xml, { limit: 10 });
  assert.equal(all.total, 4);
  assert.deepEqual(all.sample.map((x) => x.text), ['哈哈', '这画面有点东西']);
  const early = parseDanmakuXml(xml, { untilSec: 1.9, limit: 10 });
  assert.deepEqual(early.sample.map((x) => x.text), ['哈哈']);
});

test('弹幕：读页面 XML 交回解析结果', async () => {
  const xml = '<i><d p="1.0,1,25,0,1,0,a,b">第一条弹幕</d></i>';
  const out = await readDanmaku(fakeBrowser(xml), { cid: 8, limit: 5 });
  assert.equal(out.total, 1);
  assert.deepEqual(out.sample, [{ at: 1, text: '第一条弹幕' }]);
});

test('热评：正常映射；接口失败返回空，不抛', async () => {
  const raw = { count: 2, replies: [
    { member: { uname: '甲' }, like: 9, content: { message: '第一条' } },
    { member: { uname: '乙' }, like: 1, content: { message: '第二条' } },
  ] };
  const out = await readReplies(fakeBrowser(raw), { aid: 7, limit: 1 });
  assert.equal(out.count, 2);
  assert.deepEqual(out.top, [{ user: '甲', like: 9, text: '第一条' }]);
  const empty = await readReplies(fakeBrowser(() => { throw new Error('风控'); }), { aid: 7 });
  assert.deepEqual(empty, { count: 0, top: [] });
});

test('播放：静音开播，能读进度，也能停', async () => {
  const b = fakeBrowser((expr) => {
    if (/\.play\(\)/.test(expr)) return { ok: true, duration: 191 };
    if (/currentTime/.test(expr)) return { currentTime: 6.5, duration: 191, paused: false, ended: false };
    return 'ok';
  });
  assert.deepEqual(await startPlayback(b), { ok: true, duration: 191 });
  assert.deepEqual(await playbackState(b), { currentTime: 6.5, duration: 191, paused: false, ended: false });
  await stopPlayback(b);
  assert.ok(b.calls.evals.some((e) => /pause\(\)/.test(e)));
});

test('播放失败：返回 ok:false，不抛', async () => {
  const b = fakeBrowser(() => { throw new Error('播放器没起来'); });
  assert.deepEqual(await startPlayback(b), { ok: false, duration: 0 });
  assert.equal(await playbackState(b), null);
});
