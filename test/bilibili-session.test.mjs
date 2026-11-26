// 一场「刷 B 站」：登录检查、挑片、真播放、抽帧、弹幕/热评、可选发一条。
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { runBilibiliSession, factsOf, parseSend } from '../src/bilibili/session.js';
import { createBiliRecords } from '../src/bilibili/records.js';

const H = 3600e3;
const T = new Date(2026, 10, 26, 20, 0, 0).getTime();
const DAY = '2026-11-26';

const CARDS = [
  { bvid: 'BV1', title: '第一个视频', up: '甲', durText: '01:00', playsText: '1 万', href: 'https://www.bilibili.com/video/BV1' },
  { bvid: 'BV2', title: '第二个视频', up: '乙', durText: '00:30', playsText: '2 万', href: 'https://www.bilibili.com/video/BV2' },
];
const VIDEOS = {
  BV1: { title: '第一个视频', up: '甲', duration: 60 },
  BV2: { title: '第二个视频', up: '乙', duration: 30 },
  BV3: { title: '第三个视频', up: '丙', duration: 30 },
};

let tinyDataUrl = '';
async function tinyJpeg() {
  if (tinyDataUrl) return tinyDataUrl;
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#334455' } }).jpeg().toBuffer();
  tinyDataUrl = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  return tinyDataUrl;
}

function makeBrowser({ loggedIn = true, dmPost = { ok: true, code: 0 }, playOk = true, cards = CARDS, stall = false } = {}) {
  const calls = { nav: [], evals: [], shots: 0 };
  let current = null;
  let cur = 0;
  const durationOf = () => (current ? VIDEOS[current].duration : 0);
  return {
    calls,
    async openUrl(url) { calls.nav.push(url); },
    async navigate(url) {
      calls.nav.push(url);
      const m = String(url).match(/\/video\/(BV[0-9A-Za-z]+)/);
      current = m ? m[1] : null;
      cur = 0;
    },
    async screenshot() { calls.shots += 1; return { dataUrl: await tinyJpeg() }; },
    async evaluate(expr) {
      calls.evals.push(expr);
      if (/web-interface\/nav/.test(expr)) return { isLogin: loggedIn };
      if (/bili-video-card/.test(expr)) return cards;
      if (/__INITIAL_STATE__/.test(expr)) {
        if (!current) return null;
        const v = VIDEOS[current];
        return { bvid: current, aid: current === 'BV1' ? 11 : 22, cid: current === 'BV1' ? 111 : 222, title: v.title, up: v.up, duration: v.duration, desc: '', stat: { view: 1, danmaku: 2, reply: 3 } };
      }
      if (/dm\/list\.so/.test(expr)) return '<i><d p="10.0,1,25,0,1,0,a,b">这画面有点东西</d></i>';
      if (/x\/v2\/reply/.test(expr)) return { code: 0, count: 1, replies: [{ member: { uname: '网友' }, like: 3, content: { message: '第一条热评' } }] };
      if (/x\/v2\/dm\/post/.test(expr)) return dmPost;
      if (/\.play\(\)/.test(expr)) return playOk ? { ok: true, duration: durationOf() } : { ok: false, duration: 0 };
      if (/currentTime/.test(expr)) {
        const d = durationOf();
        if (stall) return { currentTime: 0, duration: d, paused: false, ended: false };
        cur = Math.min(d, cur + 30);
        return { currentTime: cur, duration: d, paused: false, ended: cur >= d };
      }
      if (/pause\(\)/.test(expr)) return true;
      if (/bili-comments/.test(expr)) return null;
      return 'ok';
    },
  };
}

function makeAsk(pick = '1', say = '不说') {
  const calls = [];
  const ask = async (p) => {
    calls.push(p);
    const all = `${p.instructions || ''}\n${p.user || ''}`;
    if (/候选/.test(all)) return pick;
    if (/刚看完一个视频/.test(all)) return say;
    return '嗯';
  };
  ask.calls = calls;
  return ask;
}

const cfg = { maxMinutes: 60, videosPerSession: 1, maxWatchSeconds: 480, frameEverySec: 20, maxFrames: 9, danmakuPerDay: 10, commentPerDay: 5 };

function deps(over = {}) {
  let clock = T;
  const sleep = async (ms) => { clock += Math.max(1, Number(ms) || 1); };
  return {
    browser: over.browser === undefined ? makeBrowser() : makeBrowser(over.browser),
    ask: makeAsk(over.pick, over.say),
    see: async () => '画面里是两个人坐在房间里',
    state: over.state || createBiliRecords(),
    day: DAY,
    cfg: { ...cfg, ...(over.cfg || {}) },
    now: () => clock,
    sleep,
    log: { warn() {}, info() {} },
    ...over.extra,
  };
}

test('没登录：这一场直接跳过，不编事实', async () => {
  const out = await runBilibiliSession(deps({ browser: { loggedIn: false } }));
  assert.equal(out.reason, 'not-logged-in');
  assert.equal(out.facts, '');
  assert.deepEqual(out.videos, []);
});

test('看一个视频：真播放到结尾，事实里有标题/时长/弹幕/热评/抽帧', async () => {
  const out = await runBilibiliSession(deps());
  assert.equal(out.reason, 'done');
  assert.equal(out.videos.length, 1);
  assert.equal(out.videos[0].title, '第一个视频');
  assert.equal(out.videos[0].watchedSec, 60);
  assert.equal(out.videos[0].ended, true);
  assert.ok(out.videos[0].frames >= 1, '应该真截到帧');
  assert.match(out.facts, /第一个视频/);
  assert.match(out.facts, /弹幕里在刷/);
  assert.match(out.facts, /热评第一/);
  assert.match(out.facts, /抽了/);
  assert.ok(out.observations.some((x) => /两个人/.test(x)), '画面描述要带回来');
});

test('一场看两个视频：看完一个接着从剩下的候选里挑', async () => {
  const out = await runBilibiliSession(deps({ cfg: { videosPerSession: 2 } }));
  assert.equal(out.videos.length, 2);
  assert.deepEqual(out.videos.map((v) => v.title), ['第一个视频', '第二个视频']);
});

test('她想说一句：真发弹幕，成功才写进事实', async () => {
  const out = await runBilibiliSession(deps({ say: '[弹幕:这画面有点东西]' }));
  assert.equal(out.sends.length, 1);
  assert.equal(out.sends[0].kind, 'danmaku');
  assert.equal(out.sends[0].ok, true);
  assert.match(out.facts, /发了一条弹幕/);
});

test('弹幕发失败：失败照记，事实不写「发了」', async () => {
  const out = await runBilibiliSession(deps({ say: '[弹幕:这画面有点东西]', browser: { dmPost: { ok: false, code: -412, message: '风控' } } }));
  assert.equal(out.sends.length, 1);
  assert.equal(out.sends[0].ok, false);
  assert.doesNotMatch(out.facts, /发了一条弹幕/);
  assert.match(out.facts, /没发出去/);
});

test('她说「不说」就不发，也不扣额度', async () => {
  const out = await runBilibiliSession(deps({ say: '不说' }));
  assert.deepEqual(out.sends, []);
});

test('播放没起来：不算看了，也不问她要不要发弹幕/评论', async () => {
  const ask = makeAsk('1', '[弹幕:不该发的一条]');
  const out = await runBilibiliSession(deps({ browser: { playOk: false }, extra: { ask } }));
  assert.deepEqual(out.videos, [], '没播起来不能算「看了」');
  assert.equal(out.facts, '');
  assert.deepEqual(out.sends, [], '没看就不该发弹幕');
  assert.ok(!ask.calls.some((p) => /刚看完一个视频/.test(p.instructions || '')), '不该问她想说什么');
});

test('一场最多看几个视频：上限到了就收', async () => {
  const out = await runBilibiliSession(deps({ cfg: { videosPerSession: 1 } }));
  assert.equal(out.videos.length, 1);
});

test('播放卡住不动：不空转到整场结束，也不算看了', async () => {
  const d = deps({ browser: { stall: true }, cfg: { maxMinutes: 1 } });
  const out = await runBilibiliSession(d);
  assert.deepEqual(out.videos, [], '进度不动就不能算看了');
  assert.equal(out.facts, '');
  const polls = d.browser.calls.evals.filter((e) => /currentTime/.test(e)).length;
  assert.ok(polls <= 8, `不该空转，实际 ${polls} 次`);
});

test('本场连续两次发失败：当天不再发', async () => {
  const cards = [...CARDS, { bvid: 'BV3', title: '第三个视频', up: '丙', durText: '00:30', playsText: '3 万', href: 'https://www.bilibili.com/video/BV3' }];
  const out = await runBilibiliSession(deps({
    browser: { cards, dmPost: { ok: false, code: -412, message: '风控' } },
    say: '[弹幕:好看]',
    cfg: { videosPerSession: 3 },
  }));
  assert.equal(out.videos.length, 3);
  assert.equal(out.sends.length, 2, '两次失败后当天不再试');
  assert.ok(out.sends.every((s) => !s.ok));
});

test('同一支视频以前发过：不在这一场再发同一种', async () => {
  const state = {
    ...createBiliRecords(),
    sends: [{ at: T, day: DAY, kind: 'danmaku', bvid: 'BV1', text: '以前发的', ok: true }],
  };
  const out = await runBilibiliSession(deps({ say: '[弹幕:现在发的]', state, cfg: { videosPerSession: 1 } }));
  assert.deepEqual(out.sends, []);
});

test('parseSend：只认 [弹幕:…] / [评论:…]，清洗后为空就丢', () => {
  assert.deepEqual(parseSend('[弹幕:好看]'), [{ kind: 'danmaku', text: '好看' }]);
  assert.deepEqual(parseSend('[评论:这段太离谱了]'), [{ kind: 'comment', text: '这段太离谱了' }]);
  assert.deepEqual(parseSend('不说'), []);
  assert.deepEqual(parseSend('[弹幕:...]'), []);
});

test('factsOf：没有视频就是空；失败会写一句', () => {
  assert.equal(factsOf({ videos: [], minutes: 5, sends: [] }), '');
  const facts = factsOf({
    videos: [{ title: 'T', up: 'U', duration: 60, watchedSec: 60, ended: true, frames: 3, dm: { sample: [{ text: '弹幕一' }] }, replies: { top: [{ text: '热评一' }] } }],
    minutes: 3,
    sends: [{ kind: 'danmaku', text: '好', ok: false }],
  });
  assert.match(facts, /T/);
  assert.match(facts, /弹幕一/);
  assert.match(facts, /热评一/);
  assert.match(facts, /没发出去/);
});

test('factsOf：评论是「没确认拉到自己那条」，不能写成「没发出去」', () => {
  const facts = factsOf({
    videos: [{ title: 'T', duration: 60, watchedSec: 60, ended: true }],
    minutes: 3,
    sends: [{ kind: 'comment', text: '好', ok: false, reason: 'not-verified' }],
  });
  assert.match(facts, /没确认/);
  assert.doesNotMatch(facts, /没发出去/);
});
