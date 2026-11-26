// 她刷 B 站：整条链路（闸门 → 起浏览器 → 跑一场 → 反应 → 账本 → 记忆/情绪 → 面板/上下文）。
// 浏览器和「一场」都是假的（真那层用 .tmp 冒烟脚本验），走的是 host 里真实的流程。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHost } from '../src/host.js';

const quiet = { warn() {}, info() {}, error() {} };
const H = 3600e3;
const T = new Date(2026, 10, 26, 12, 0, 0).getTime();
const REACTION = '「第一个视频」的弹幕挺好笑，笑完又有点空。[看:触动 2]';
const FACTS = '刷了 18 分钟，看了 1 个视频：\n《第一个视频》（甲）（3:11，看完了，抽了 6 帧）\n弹幕里在刷「好看」；热评第一：「有意思」\n发了一条弹幕：「好看」';

function fakeCtx({ reaction = REACTION } = {}) {
  const calls = [];
  return {
    calls,
    get: () => undefined,
    llm: {
      listProviders: () => ['deepseek-official'],
      listModels: async () => [{ id: 'deepseek-flash' }],
      async *stream(opts) {
        calls.push(opts);
        const all = (opts.messages || []).map((m) => (m.content || []).map((c) => c.text || '').join('')).join('\n');
        let text = '嗯';
        if (/【这一场】/.test(all)) text = reaction;
        yield { type: 'text-delta', index: 0, text };
        yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0 } };
        yield { type: 'finish', reason: { kind: 'done' } };
      },
    },
    systemPrompt: { variable: () => () => {} },
    webServer: { register: () => () => {} },
    effect: (fn) => { fn(); return () => {}; },
  };
}

function fakeBrowser(calls) {
  return {
    async openUrl(url) { calls.openUrl.push(url); },
    async close() { calls.close += 1; },
    async evaluate() { return 'ok'; },
    async screenshot() { return { dataUrl: 'data:image/jpeg;base64,AAAA' }; },
  };
}

function setup({ runner, ctxOpts = {}, biliCfg = {} } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-bili-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    bilibili: { enabled: true, edgePath: 'C:\\fake\\msedge.exe', ...biliCfg },
  }));
  const calls = { openUrl: [], close: 0, runner: [] };
  let clock = T;
  const ctx = fakeCtx(ctxOpts);
  const run = async ({ day }) => {
    calls.runner.push({ day });
    if (runner) return runner();
    return {
      facts: FACTS, at: clock + 1000, minutes: 18,
      videos: [{ bvid: 'BV1', title: '第一个视频', up: '甲', duration: 191, watchedSec: 191, ended: true }],
      frames: 6, observations: ['画面里是两个人'],
      sends: [{ at: clock + 1000, day, kind: 'danmaku', bvid: 'BV1', title: '第一个视频', text: '好看', ok: true, code: 0 }],
      quit: false, reason: 'done',
    };
  };
  const host = createHost(ctx, {
    dataDir,
    now: () => clock,
    log: quiet,
    autoStart: false,
    sleep: async () => {},
    browserFactory: () => fakeBrowser(calls),
    biliRunner: run,
    fetchImpl: async (url) => {
      if (String(url).includes('api.deepseek.com')) {
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '嗯' } }] }) };
      }
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
    },
  });
  return { dataDir, ctx, host, calls, tick: (ms) => { clock += ms; } };
}

async function say(host, text = '去吧', ms = T) {
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: text, time: Math.floor(ms / 1000) });
}

test('她自己刷一场：开浏览器、真记录落盘、反应带锚点、记忆/情绪/面板都对得上', async () => {
  const { dataDir, host, calls, tick } = setup();
  await say(host);
  tick(40 * 60e3);

  const st = await host.bilibili.play();
  assert.equal(calls.runner.length, 1, '应该真跑了一场');
  assert.equal(calls.close, 1, '一场结束必须关掉浏览器');
  assert.equal(calls.runner.length, 1);

  assert.equal(st.last.label, '触动');
  assert.match(st.last.facts, /第一个视频/);
  assert.equal(st.sends[0].kind, 'danmaku');
  assert.equal(st.sends[0].ok, true);
  assert.equal(st.sessionsToday, 1);

  const mem = JSON.parse(readFileSync(join(dataDir, 'memory.json'), 'utf8'));
  assert.ok(mem.records.some((r) => /刷 B 站/.test(r.text) && r.source === 'seen'), '有锚点的强感触要进记忆');

  const aff = JSON.parse(readFileSync(join(dataDir, 'affect.json'), 'utf8'));
  assert.equal(aff.emotion.label, '触动');

  assert.match(host.bilibili.line().text, /最近在看/);
  assert.match(host.bilibili.line().text, /第一个视频/);
});

test('没登录：这一场不记账，六小时内不再试', async () => {
  const runner = async () => ({ facts: '', at: T + 1, minutes: 0, videos: [], sends: [], observations: [], quit: false, reason: 'not-logged-in' });
  const { host, calls, tick } = setup({ runner });
  await say(host);
  tick(40 * 60e3);
  const st = await host.bilibili.play();
  assert.equal(st.last, null);
  assert.equal(calls.close, 1);
  assert.equal(calls.runner.length, 1);
  // 六小时内不再开浏览器重试
  tick(60 * 60e3);
  await host.bilibili.play();
  assert.equal(calls.runner.length, 1, '登录没过期前不反复重试');
});

test('一天最多 3 场；满了就不刷', async () => {
  const { host, calls, tick } = setup({ biliCfg: { maxPerDay: 3 } });
  await say(host);
  for (let i = 0; i < 4; i += 1) {
    tick(40 * 60e3);
    await host.bilibili.play();
  }
  assert.equal(calls.runner.length, 3, '第 4 次不该再刷');
});

test('facts 为空但真发了东西：账本也要记（不然额度能绕过）', async () => {
  const runner = async () => ({
    facts: '', at: T + 1, minutes: 0, videos: [], observations: [],
    sends: [{ at: T + 1, day: '2026-11-26', kind: 'danmaku', bvid: 'BV1', text: '好', ok: true, code: 0 }],
    quit: false, reason: 'done',
  });
  const { host, tick } = setup({ runner });
  await say(host);
  tick(40 * 60e3);
  const st = await host.bilibili.play();
  assert.equal(st.last, null, '没形成事实就不算一场');
  assert.equal(st.sends.length, 1, '真发出去的一条也要落账，否则额度能绕过');
  assert.equal(st.sends[0].ok, true);
});

test('他刚说完话：不刷', async () => {
  const { host, calls } = setup();
  await say(host);
  const st = await host.bilibili.play();
  assert.equal(calls.runner.length, 0);
  assert.equal(st.last, null);
});
