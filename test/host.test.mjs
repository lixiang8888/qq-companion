// 插件入口：注入面、路由、以及不碰网络的那几条路径。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUNDLED_LAUNCHER, createHost } from '../src/host.js';
import { appendTranscript } from '../src/transcript.js';
import { apply } from '../src/host.js';
import { initState, pushEmotion } from '../src/affect/core.js';
import { createCard, remember } from '../src/memory/card.js';
import { renderPanel } from '../src/panel.js';

const quiet = { warn() {}, info() {}, error() {} };

function fakeCtx({ providers = ['deepseek-official'], models = [{ id: 'deepseek-flash' }], reply = '嗯', replies = null } = {}) {
  const routes = [];
  const effects = [];
  const vars = {};
  const calls = [];
  return {
    routes, effects, vars, calls,
    llm: {
      listProviders: () => providers,
      listModels: async () => models,
      async *stream(opts) {
        calls.push(opts);
        const text = replies ? (replies[calls.length - 1] ?? '') : reply;
        yield { type: 'text-delta', index: 0, text };
        // usage 在协议里紧挨着 finish，她的账全靠这一块。
        yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 0 } };
        yield { type: 'finish', reason: { kind: 'done' } };
      },
    },
    systemPrompt: { variable: (n, fn) => { vars[n] = fn; return () => {}; } },
    webServer: { register: (d) => { routes.push(d); return () => {}; } },
    effect: (fn, label) => { effects.push(label); const off = fn(); return off; },
  };
}

const setup = (opts) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-host-'));
  const ctx = fakeCtx(opts);
  const host = createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false });
  return { ctx, host, dataDir };
};

test('主动搭话：默认关闭，不会偷偷调用模型', async () => {
  const { host, ctx } = setup();
  let calls = 0;
  const original = ctx.llm.stream.bind(ctx.llm);
  ctx.llm.stream = (...args) => { calls += 1; return original(...args); };
  const r = await host.proactive.tick();
  assert.deepEqual(r, { poked: false, reason: '未开启' });
  assert.equal(calls, 0);
});

test('主动搭话：期待到了就自己想一次，发出去的那句她才记得', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-poke-'));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, body: init?.body });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true,
    ownerQQ: '42',
    onebot: { httpUrl: 'http://127.0.0.1:9' },
    // quietFrom === quietTo 表示没有安静时段，免得这条测试跟着跑在一个半夜的钟点上翻车。
    proactive: { enabled: true, minIdleMinutes: 180, quietFrom: 0, quietTo: 0 },
  }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯', '{"send":true,"message":"在干嘛"}', '{"send":false,"waitMinutes":45}'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  // 聊一轮：她最后说话。以前到这个状态，那个「上一条是我说的」闸门就永远关着。
  // time 要显式给：没给的话会落到真实时钟上，和这条测试的假时钟对不上。
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });

  const early = await host.proactive.tick();
  assert.equal(early.poked, false, '刚聊完不该马上又找他');
  assert.match(early.reason, /期待/);

  clock += 4 * 3600e3; // 四个小时后他还没吭声
  const r = await host.proactive.tick();
  assert.equal(r.poked, true);
  assert.equal(r.sent, 1);
  assert.ok(sent.some((s) => s.url.endsWith('/send_private_msg')), '真的发出去了');

  const history = host.session.snapshot().history;
  assert.ok(history.some((m) => m.role === 'assistant' && m.text === r.message), '她确实说过这句，得记得');
  assert.ok(!history.some((m) => /这是你自己在想/.test(m.text)), '「想」的过程不能住进她的记忆');

  // 连发一次之后期待点翻倍 + 冷却：不会四小时后立刻又来一条。
  const again = await host.proactive.tick();
  assert.equal(again.poked, false);
});

test('她的世界：外面真变了，她就带着那件事想；顺手定下待会儿干什么', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perceive-'));
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true,
    ownerQQ: '42',
    onebot: { httpUrl: 'http://127.0.0.1:9' },
    proactive: { enabled: true, minIdleMinutes: 180, quietFrom: 0, quietTo: 0 },
    screen: { enabled: true },
  }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯', '{"send":true,"message":"在干嘛","doing":"在收拾桌上的东西","think":"想问他要不要吃饭"}'] });
  const host = createHost(ctx, {
    dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl,
    screenReader: async () => ({ app: 'DeepSeek Harness', title: '报错信息' }),
  });

  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });
  clock += 4 * 3600e3; // 他四个小时没吭声，屏幕还停在那个报错上

  const r = await host.proactive.tick();
  assert.equal(r.poked, true);

  // 这一轮真的把「外面发生了什么」写进了提示。以前这些只在他说完话那一轮才读得到。
  const prompt = JSON.stringify(ctx.calls[1]);
  assert.match(prompt, /外面真的发生了什么/);
  assert.match(prompt, /报错信息/);

  // 她自己说的「接下来想干什么」落到 life.json：下一次「你此刻」就有内容了。
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'life.json'), 'utf8')).doing, '在收拾桌上的东西');
  // 想的那句话存进 lastThought（下一次自己想起时读回来），不存整段原始 JSON。
  const st = host.proactive.state();
  assert.equal(st.lastThought.text, '想问他要不要吃饭');
  assert.equal(st.ticks.n, 1, '真的调了模型才算想过一次');
  assert.ok(st.lastEvents >= 1, '至少屏幕那一条算数（聊过天之后记忆也会算一条）');
  // 报过的事不再报：同一个屏幕下一次不该再算「新变化」。
  assert.equal(st.seen.screenTitle, '报错信息');
});

test('她无聊的时候自己去看书：读一章、写一句感想、记进度', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-novel-'));
  const body = '　　正文第一句。\n　　正文第二句。\n'.repeat(40); // 洗过之后要超过 200 字，否则会被当成坏源丢掉
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/getBookshelf') {
      return { ok: true, status: 200, json: async () => ({ data: [{ name: '斗破苍穹', bookUrl: 'http://x/1', totalChapterNum: 10, durChapterIndex: 0 }] }) };
    }
    if (u.pathname === '/getChapterList') {
      return { ok: true, status: 200, json: async () => ({ data: [{ index: 0, title: '第一章 陨落的天才' }] }) };
    }
    if (u.pathname === '/getBookContent') {
      return { ok: true, status: 200, json: async () => ({ data: body }) };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    novel: { base: 'http://127.0.0.1:1123' },
  }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯', '有点替他不值'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });
  clock += 3 * 3600e3; // 他三个小时没吭声

  const st = await host.novel.read();
  assert.equal(st.bookName, '斗破苍穹');
  assert.equal(st.index, 0, '第一次读从第一章开始');
  assert.equal(st.thought, '有点替他不值', '读后感进的是她自己的话');
  assert.equal(st.readsToday, 1);
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'novel.json'), 'utf8')).bookName, '斗破苍穹');

  // 六小时之内不会再读一次：烧钱，也没意思
  const again = await host.novel.read();
  assert.equal(again.readsToday, 1);
  assert.equal(again.at, st.at);
  // 注入那一行能用，说明下次聊天她能提这本书
  assert.match(host.novel.line(), /《斗破苍穹》/);
  // 正文不落地：只有一句感想和进度
  assert.ok(!readFileSync(join(dataDir, 'novel.json'), 'utf8').includes('正文第一句'));
});

// ---- 2026-11-18：读完真的会有情绪；占位章会跳过；[书:] 能翻书 ----

function novelSetup({ replies, chapters, content, shelf = null }) {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-feel-'));
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/getBookshelf') {
      const data = shelf || [{ name: '斗破苍穹', bookUrl: 'http://x/1', totalChapterNum: chapters.length, originName: '顶点小说' }];
      return { ok: true, status: 200, json: async () => ({ data }) };
    }
    if (u.pathname === '/getChapterList') {
      return { ok: true, status: 200, json: async () => ({ data: chapters }) };
    }
    if (u.pathname === '/getBookContent') {
      const i = Number(u.searchParams.get('index'));
      return { ok: true, status: 200, json: async () => ({ data: content(i, u.searchParams.get('url')) }) };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    novel: { base: 'http://127.0.0.1:1123' },
  }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  return { dataDir, ctx, host, tick: (ms) => { clock += ms; }, now: () => clock };
}

test('读书：引到了原文、情绪就真的进状态，注入里也带着滋味', async () => {
  const body = '　　他紧握手掌，尖锐的指甲深深的刺进了掌心之中，带来一阵阵钻心的疼痛。'.repeat(6);
  const { host, tick } = novelSetup({
    replies: ['嗯', '看着「刺进了掌心」那段，心里有点闷。[读:闷 2 继续]'],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }],
    content: () => body,
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);
  const st = await host.novel.read();
  assert.equal(st.label, '闷');
  assert.equal(st.anchor, '刺进了掌心');
  assert.ok(st.emotionToday > 0, '读书的情绪额度记上了');
  // 情绪引擎里真的有这个标签：下一句话的语气会跟着变
  assert.equal(host.companion.snapshot().emotion.label, '闷');
  assert.ok(host.companion.snapshot().emotion.intensity > 0);
  assert.match(host.novel.line(), /闷/);
});

// 2026-12-04 审计：读书/游戏/刷B站都是「开头 load 整份 → await 十几秒 → 整份 save」。
// 他在这期间说的话（夸/凶）会被开读前的旧快照整份盖掉。现在写回时重读。
test('读书那十几秒里他夸了她：这份加温不能被读书的旧快照盖掉', async () => {
  const body = '　　他紧握手掌，尖锐的指甲深深的刺进了掌心之中，带来一阵阵钻心的疼痛。'.repeat(6);
  const { host, ctx, tick } = novelSetup({
    replies: ['嗯', '看着「刺进了掌心」那段，心里有点闷。[读:闷 2 继续]', '宝宝你真棒，我最喜欢你了'],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }],
    content: () => body,
  });
  const ev = (text) => ({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: text, time: Math.floor(Date.now() / 1000) });
  await host.handleEvent(ev('早'));
  const before = host.companion.snapshot().relation.trust;

  // 让读书的第一次模型调用卡住；卡住期间他夸她一句
  let release;
  const gate = new Promise((r) => { release = r; });
  let held = 0;
  const orig = ctx.llm.stream.bind(ctx.llm);
  ctx.llm.stream = (opts) => (async function* () {
    held += 1;
    if (held === 1) await gate;
    for await (const c of orig(opts)) yield c;
  })();

  tick(3 * 3600e3);
  const reading = host.novel.read();
  for (let i = 0; i < 100 && held === 0; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(held, 1, '读书的调用已经开始（卡在 gate 上）');
  await host.handleEvent(ev('宝宝你真棒'));
  const mid = host.companion.snapshot().relation.trust;
  assert.ok(mid > before, `夸她应该加温，实际 ${before} → ${mid}`);
  release();
  await reading;
  const after = host.companion.snapshot().relation.trust;
  assert.ok(after >= mid - 1e-9, `读书写完不能把加温盖回去：${mid} → ${after}`);
});

test('读书：引不出原文的反应不推情绪（感想照存）', async () => {
  const body = '　　正文很长很长。'.repeat(40);
  const { host, tick } = novelSetup({
    replies: ['嗯', '这章真好看，主角太惨了。[读:爽 3 继续]'],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }],
    content: () => body,
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);
  const st = await host.novel.read();
  assert.match(st.thought, /主角太惨了/);
  assert.ok(!st.label, '没锚点就不记标签');
  assert.equal(host.companion.snapshot().emotion.label, '', '情绪一个字都不动');
  assert.equal(st.emotionToday, 0);
});

test('读书：占位短章跳过，接着读下一章（不会永远卡在同一章）', async () => {
  const long = '　　这一次是真的正文，写了很多很多字。'.repeat(12);
  const { host, tick } = novelSetup({
    replies: ['嗯', '这一章有点意思。[读:触动 2 继续]'],
    chapters: [{ index: 0, title: '第一章 欢迎收藏' }, { index: 1, title: '第二章 真东西' }],
    content: (i) => (i === 0 ? '　　作者大大正努力存稿中，先收藏回家呀～' : long),
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);
  const st = await host.novel.read();
  assert.equal(st.index, 1, '跳过第 1 章，读到第 2 章');
  assert.equal(st.title, '第二章 真东西');
  assert.equal(st.readsToday, 1, '跳过的章不算「读了一章」');
});

test('[书:] 翻书：目录和某一章都能取，正文过清洗', async () => {
  const long = Array.from({ length: 8 }, () => '　　顶点小说 请记住我们的网址：www .x23us.us\n　　这一章的正文在这里，写得挺长。').join('\n');
  const { host, tick } = novelSetup({
    replies: ['嗯', '还行。[读:无感]'],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }, { index: 1, title: '第二章 斗气大陆' }],
    content: () => long,
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);
  await host.novel.read();

  const toc = await host.novel.look('目录');
  assert.match(toc, /《斗破苍穹》/);
  assert.match(toc, /共 2 章/);
  const ch = await host.novel.look('第2章');
  assert.match(ch, /第二章 斗气大陆/);
  assert.ok(!ch.includes('x23us'), '翻出来的正文也不能带广告');
  assert.match(await host.novel.look('看不懂'), /看不懂/);
});

// ---- 2026-11-18：P2 书账本 / 弃书 / 读完重读；P3 强感触进记忆 / 想一想 ----

const LONG_BODY = '　　他紧握手掌，尖锐的指甲深深的刺进了掌心之中，带来一阵阵钻心的疼痛。'.repeat(8);

test('读书：书账本落地（态度/最近几章），强感触真的进记忆卡', async () => {
  const { host, tick } = novelSetup({
    replies: ['嗯', '看到「刺进了掌心」那一下，我心里发酸。[读:酸 2 继续]'],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }],
    content: () => LONG_BODY,
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);
  const st = await host.novel.read();

  const rec = st.books['http://x/1'];
  assert.equal(rec.name, '斗破苍穹');
  assert.equal(rec.reads, 1);
  assert.ok(rec.attitude > 0, '酸是往上的');
  assert.equal(rec.recent[0].label, '酸');
  assert.equal(rec.recent[0].anchor, '刺进了掌心');

  // 强感触（酸 + 强度 2）写进记忆卡：source 必须是 seen——她真的读到了，不是他说的
  const m = host.memory.card().records.find((r) => String(r.text).includes('刺进了掌心'));
  assert.ok(m, '记忆卡里有这一条');
  assert.equal(m.source, 'seen');
  assert.ok(m.heat > 0 && m.heat <= 0.6, '热度封顶 0.6，不跟他说的话抢权重');
});

test('读书：连着说烦到线就真弃这本书，下一次换另一本', async () => {
  const { host, tick, dataDir } = novelSetup({
    replies: [
      '嗯',
      '看着「刺进了掌心」这段，越看越烦。[读:烦 2 想弃]',
      '看着「刺进了掌心」这段，还行吧。[读:闷 1 继续]',
    ],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }, { index: 1, title: '第二章 斗气大陆' }],
    content: () => LONG_BODY,
    shelf: [
      { name: '斗破苍穹', bookUrl: 'http://x/1', totalChapterNum: 2, originName: '顶点小说' },
      { name: '遮天', bookUrl: 'http://y/2', totalChapterNum: 2, originName: '顶点小说' },
    ],
  });
  // 手上这本已经连烦 5 章、态度跌破线：再一章烦的就会弃
  writeFileSync(join(dataDir, 'novel.json'), JSON.stringify({
    bookUrl: 'http://x/1', bookName: '斗破苍穹', index: 0, title: '第一章 陨落的天才', lastNum: 1,
    readTitles: ['第一章 陨落的天才'],
    books: {
      'http://x/1': {
        name: '斗破苍穹', reads: 6, attitude: -0.45, streak: 5, wantDrop: 1, lastLabel: '烦',
        recent: [{ title: '第六章', label: '烦', intensity: 2, thought: '又是这一套', at: 1 }],
      },
    },
  }));
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);

  const st = await host.novel.read();
  const rec = st.books['http://x/1'];
  assert.ok(rec.droppedAt > 0, '弃了');
  assert.equal(rec.dropReason, '看着「刺进了掌心」这段，越看越烦。', '弃书原因就是她最后那句话');

  // 下一次真的换书：弃过的不再选
  tick(20 * 60e3);
  const next = await host.novel.read();
  assert.equal(next.bookUrl, 'http://y/2');
  assert.equal(next.bookName, '遮天');
});

test('读书：目录到末尾先写整书回顾再标「读完」，不空转；态度好就从头重读一遍', async () => {
  const { host, ctx, tick, dataDir } = novelSetup({
    replies: [
      '嗯',
      '[主线:萧炎从天才跌到落魄，又慢慢爬起来。]\n[人物:萧炎还在挣扎。]\n[伏笔:药老的身份没交代。]\n[感受:读得挺爽。]',
      '看着「刺进了掌心」这段，挺爽。[读:爽 3 继续]',
    ],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }, { index: 1, title: '第二章 斗气大陆' }],
    content: () => LONG_BODY,
  });
  writeFileSync(join(dataDir, 'novel.json'), JSON.stringify({
    bookUrl: 'http://x/1', bookName: '斗破苍穹', index: 1, title: '第二章 斗气大陆', lastNum: 2, at: 1,
    readTitles: ['第二章 斗气大陆', '第一章 陨落的天才'],
    books: { 'http://x/1': { name: '斗破苍穹', reads: 2, attitude: 0.5 } },
  }));
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);

  const callsBefore = ctx.calls.length;
  const done = await host.novel.read();
  assert.ok(done.books['http://x/1'].finishedAt > 0, '标了读完');
  assert.equal(ctx.calls.length, callsBefore + 1, '读完了只调一次模型写回顾，不再读正文');

  // 态度 0.5 ≥ 0.3：念旧，从头重读这本，而不是立刻换
  const again = await host.novel.read();
  assert.equal(again.index, 0, '从第一章重读');
  assert.ok(again.books['http://x/1'].reReadAt > 0);
  assert.equal(again.books['http://x/1'].finishedAt, 0, '重读开始，读完的标记清掉');
});

test('想一想：没真材料就不问；有材料才想，一天只问一次', async () => {
  const { host, ctx, tick } = novelSetup({
    replies: ['嗯', '看着「刺进了掌心」这段，心里闷。[读:闷 2 继续]', '他为什么总是不说呢。'],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }],
    content: () => LONG_BODY,
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);

  // 还没真读到什么：没材料，不问模型
  let calls = ctx.calls.length;
  const none = await host.novel.think();
  assert.equal(ctx.calls.length, calls, '空着比硬凑好');
  assert.ok(!none.thoughts);

  await host.novel.read(); // 这一章有真反应（闷）
  const st = await host.novel.think();
  assert.equal(st.thoughts.length, 1);
  assert.equal(st.thoughts[0].text, '他为什么总是不说呢。');
  assert.ok(st.thoughtDay, '记下今天问过了');
  assert.match(host.novel.mind().text, /这两天自己在想/);

  // 当天不再追问
  calls = ctx.calls.length;
  const again = await host.novel.think();
  assert.equal(ctx.calls.length, calls, '一天只问一次');
  assert.equal(again.thoughts.length, 1);
});

test('想一想：她回「没有」就不写念头，但当天也不追问了', async () => {
  const { host, ctx, tick } = novelSetup({
    replies: ['嗯', '看着「刺进了掌心」这段，心里闷。[读:闷 2 继续]', '没有。'],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }],
    content: () => LONG_BODY,
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);
  await host.novel.read();
  const st = await host.novel.think();
  assert.ok(!st.thoughts, '回「没有」就不编一条');
  assert.ok(st.thoughtDay, '但记下今天问过了，不再追问');
  const calls = ctx.calls.length;
  await host.novel.think();
  assert.equal(ctx.calls.length, calls);
});

// ---- 2026-11-19：后端没起来时她自己拉一次（有冷却） ----

function wakeSetup({ launcher = true } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-wake-'));
  const file = join(dataDir, '启动阅读器.ps1');
  if (launcher) writeFileSync(file, '# 假的启动脚本\n');
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    novel: { base: 'http://127.0.0.1:1123', launcher: launcher ? file : '', cooldownMinutes: 30 },
  }));
  // 只有读书接口挂掉，别的请求（发消息那些）照常成功
  const fetchImpl = async (url) => {
    if (String(url).includes('getBookshelf')) throw new Error('ECONNREFUSED');
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯'] });
  const spawned = [];
  const spawnImpl = (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { unref() {} }; };
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl, spawnImpl });
  return { host, spawned, dataDir, tick: (ms) => { clock += ms; } };
}

test('读书后端没起来：她自己拉一次启动脚本，30 分钟内不重复拉', async () => {
  const { host, spawned, dataDir, tick } = wakeSetup();
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);

  const st = await host.novel.read();
  assert.equal(spawned.length, 1, '连不上就该去拉');
  assert.equal(spawned[0].cmd, 'powershell.exe');
  assert.match(spawned[0].args.at(-1), /启动阅读器\.ps1/);
  // 2026-11-22 真机踩过：detached=true 在 Windows 上给 DETACHED_PROCESS，
  // powershell 在这种无控制台环境里立刻退出（exit 0，脚本一行都没跑，日志都不长）。
  // 不能堵心跳靠的是 stdio ignore，不是 detached。
  assert.notEqual(spawned[0].opts.detached, true, 'detached 会让 powershell 静默不执行');
  assert.equal(spawned[0].opts.stdio, 'ignore', '不能把心跳堵在这一步');
  assert.ok(st.wakeAt > 0, '拉过的时刻要落盘，不然重启就忘了冷却');

  // 十分钟后又连不上：冷却中，不重复拉
  tick(10 * 60e3);
  await host.novel.read();
  assert.equal(spawned.length, 1);

  // 冷却过了还连不上：再拉一次
  tick(31 * 60e3);
  await host.novel.read();
  assert.equal(spawned.length, 2);
});

test('配置里的启动脚本被删了：用仓库里的副本兜底（真机丢过一次）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-wake-fallback-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    novel: { base: 'http://127.0.0.1:1123', launcher: join(dataDir, '不在了.ps1'), cooldownMinutes: 30 },
  }));
  const fetchImpl = async (url) => {
    if (String(url).includes('getBookshelf')) throw new Error('ECONNREFUSED');
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯'] });
  const spawned = [];
  const spawnImpl = (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { unref() {} }; };
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl, spawnImpl });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  clock += 3 * 3600e3;
  await host.novel.read();
  assert.equal(spawned.length, 1, '配置里的脚本没了，也不能让她再也拉不起来');
  assert.equal(spawned[0].args.at(-1), BUNDLED_LAUNCHER, '改跑仓库里的副本');
  assert.equal(spawned[0].opts.stdio, 'ignore');
});

test('读书后端没起来又没配启动脚本：只记日志，不瞎猜路径', async () => {
  const { host, spawned, tick } = wakeSetup({ launcher: false });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(Date.now() / 1000) });
  tick(3 * 3600e3);
  await host.novel.read();
  assert.equal(spawned.length, 0);
});

test('面板操作：忘记一条、置顶一条、再找回', async () => {
  const { ctx, host } = setup();
  await host.memory.block({ text: '他喜欢猫', userId: '42' });
  await host.memory.block({ text: '他讨厌香菜', userId: '42' });
  const [a, b] = host.memory.card().records;
  const panel = ctx.routes.find((r) => r.path.endsWith('/panel'));
  const call = async (url) => { let out = ''; await panel.handler({ url }, { setHeader() {}, end: (s) => { out = s; } }); return out; };
  const live = () => host.memory.card().records.filter((r) => r.forgottenAt === undefined);

  await call(`/qq-companion/api/panel?forget=${a.id}`);
  assert.equal(live().length, 1, '忘记之后不再算记得');
  assert.equal(host.memory.card().records.length, 2, '但记录还在（可找回）');

  const html = await call('/qq-companion/api/panel');
  assert.match(html, /找回/, '面板上要给出找回入口');

  await call(`/qq-companion/api/panel?restore=${a.id}`);
  assert.equal(live().length, 2, '找回之后又记起来了');

  await call(`/qq-companion/api/panel?pin=${b.id}`);
  assert.equal(live().find((r) => r.id === b.id).pinned, true);
});

test('面板操作：玩笑被记成规矩了，也能删掉', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-sforget-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } }));
  const ctx = fakeCtx();
  const host = createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false });
  await host.memory.block({ text: '我不吃香菜', userId: '42' });
  const [rec] = host.memory.semantic().records;
  assert.ok(rec, '他说的话先被学成了一条规矩');
  const panel = ctx.routes.find((r) => r.path.endsWith('/panel'));
  const call = async (url) => { let out = ''; await panel.handler({ url }, { setHeader() {}, end: (s) => { out = s; } }); return out; };
  const html = await call('/qq-companion/api/panel');
  assert.match(html, new RegExp(`sforget=${rec.id}`), '面板上要给出删掉的入口');
  await call(`/qq-companion/api/panel?sforget=${rec.id}`);
  assert.equal(host.memory.semantic().records.length, 0, '删掉之后不再当真');
});

test('面板操作：跨站请求一律拒绝（写操作挂在 GET 上）', async () => {
  const { ctx, host } = setup();
  await host.memory.block({ text: '他喜欢猫', userId: '42' });
  const [a] = host.memory.card().records;
  const panel = ctx.routes.find((r) => r.path.endsWith('/panel'));
  let out = '';
  await panel.handler(
    { url: `/qq-companion/api/panel?forget=${a.id}`, headers: { 'sec-fetch-site': 'cross-site' } },
    { setHeader() {}, end: (s) => { out = s; } },
  );
  assert.match(out, /跨站请求被拒绝/);
  assert.equal(host.memory.card().records.length, 1, '跨站请求不能让她忘事');
});

test('没有可用 provider：报错要说人话，不能只给 NO_ADAPTER', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-host-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const host = createHost(fakeCtx({ providers: [] }), { dataDir, now: () => 0, log: quiet, autoStart: false });
  await assert.rejects(
    () => host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, message: [{ type: 'text', data: { text: '在吗' } }] }),
    /没有可用的模型 provider/,
  );
});

test('启动诊断：没配主人时就明说「她谁都不回」，并给出面板地址', () => {
  const logs = [];
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-host-'));
  createHost(fakeCtx(), {
    dataDir,
    autoStart: false,
    log: { warn: (m) => logs.push(m), info: (m) => logs.push(m), error: () => {} },
  });
  assert.ok(logs.some((m) => /ownerQQ/.test(m) && /不回/.test(m)), logs.join(' | '));
  assert.ok(logs.some((m) => /\/qq-companion\/api\/panel/.test(m)), logs.join(' | '));
});

test('真 DSH 形状：provider/model 是对象时也要取到 id（否则第一句就 NO_ADAPTER）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-host-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    ownerQQ: '42',
    onebot: { httpUrl: 'http://127.0.0.1:1', wsUrl: '', token: '' },
  }));
  const seen = [];
  const ctx = {
    llm: {
      listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-v4-flash' }],
      async *stream(opts) {
        seen.push(opts);
        yield { type: 'finish', reason: { kind: 'done' } };
      },
    },
    effect: (fn) => fn(),
    webServer: { register: () => () => {} },
  };
  const host = createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false, sleep: async () => {} });
  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, message: [{ type: 'text', data: { text: '在吗' } }],
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].provider, 'deepseek-official');
  assert.equal(seen[0].model, 'deepseek-v4-flash');
});

// cordis 的服务是代理：没写进 inject 的服务名一旦被点出来就抛。
// 这条测试钉住「可选服务必须走 ctx.get()」，否则 createHost 会从那一行开始静默中断。
test('cordis 风格上下文：读取未注入的服务会抛，插件也必须活下来', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-host-'));
  const ctx = {
    llm: { listProviders: () => ['p'], listModels: async () => [{ id: 'm' }], async *stream() {} },
    effect: (fn) => fn(),
    get: () => undefined,
  };
  Object.defineProperty(ctx, 'webServer', {
    get() { throw new Error('cannot get property "webServer" without inject'); },
  });
  const host = createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false });
  assert.ok(host.companion, '不能因为少一个可选服务就整个插件不启动');
});

function formRequest(fields, headers = {}) {
  const raw = new URLSearchParams(fields).toString();
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    on: (ev, cb) => { if (ev === 'data') cb(raw); if (ev === 'end') setTimeout(cb, 0); },
  };
}

test('记忆块：传进来的心情会跟着这条记忆存下来', async () => {
  const { host } = setup();
  await host.memory.block({ text: '我妈住院了', userId: '42' }, { mood: { v: 0.2, a: 0.6 } });
  const rec = host.memory.card().records[0];
  assert.deepEqual(rec.feel, { v: 0.2, a: 0.6 });
  const block = await host.memory.block({ text: '今天吃面', userId: '42' }, { mood: { v: 0.5, a: 0.3 } });
  assert.match(block, /那会儿我挺难受/, '下一轮回忆里要带出当时的感受');
});

test('真 DSH 形状：provider/model 是对象时也要取到 id（否则第一句就 NO_ADAPTER）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-host-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    ownerQQ: '42',
    onebot: { httpUrl: 'http://127.0.0.1:1', wsUrl: '', token: '' },
  }));
  const seen = [];
  const ctx = {
    llm: {
      listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-v4-flash' }],
      async *stream(opts) { seen.push(opts); yield { type: 'finish', reason: { kind: 'done' } }; },
    },
    effect: (fn) => fn(),
    webServer: { register: () => () => {} },
  };
  const host = createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false, sleep: async () => {} });
  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, message: [{ type: 'text', data: { text: '在吗' } }],
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].provider, 'deepseek-official');
  assert.equal(seen[0].model, 'deepseek-v4-flash');
});

test('空消息：不叫模型、不写记忆', async () => {
  const { ctx, host, dataDir } = setup();
  let calls = 0;
  const original = ctx.llm.stream.bind(ctx.llm);
  ctx.llm.stream = (...args) => { calls += 1; return original(...args); };
  const r = await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, message: [],
  });
  assert.deepEqual(r, { ignored: 'empty' });
  assert.equal(calls, 0);
  assert.equal(host.memory.card().records.length, 0);
  assert.ok(dataDir);
});

test('面板能改配置：表单保存后落盘，留空的 token 不被冲掉', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-host-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    ownerQQ: '42', onebot: { wsUrl: 'ws://old', httpUrl: 'http://old', token: 'SECRET' },
  }));
  const ctx = fakeCtx();
  const host = createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false });
  // 改了 wsUrl 会真去重连，测试里把这步换掉，否则网关一直重试、进程不退。
  let restarted = 0;
  host.onebot.restart = () => { restarted += 1; };
  const route = ctx.routes.find((r) => r.path.endsWith('/config'));

  let out = '';
  let type = '';
  await route.handler(
    formRequest({ ownerQQ: '10001', wsUrl: 'ws://127.0.0.1:3999', httpUrl: 'http://127.0.0.1:3998', token: '', persona: '小鲸鱼' }),
    { setHeader: (k, v) => { if (k === 'content-type') type = v; }, end: (s) => { out = s; } },
  );
  assert.match(type, /text\/html/, '表单提交要回人话，不是 JSON');
  assert.match(out, /已保存/);
  assert.equal(host.config.ownerQQ, '10001');
  assert.equal(host.config.onebot.wsUrl, 'ws://127.0.0.1:3999');
  assert.equal(host.config.onebot.token, 'SECRET', '留空表示不改 token');
  assert.equal(restarted, 1, '连接参数变了应该重连');
});

test('配置接口脱敏：token、wsToken、search.key 都不回明文', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-host-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    ownerQQ: '42',
    onebot: { wsUrl: 'ws://x', httpUrl: 'http://x', token: 'HTTP-SECRET', wsToken: 'WS-SECRET' },
    search: { enabled: true, key: 'tvly-SEARCH-SECRET', maxPerDay: 5 },
  }));
  const ctx = fakeCtx();
  createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false });
  const route = ctx.routes.find((r) => r.path.endsWith('/config'));
  let out = '';
  await route.handler({ method: 'GET' }, { setHeader() {}, end: (s) => { out = s; } });
  assert.ok(!out.includes('HTTP-SECRET'), 'HTTP token 不回明文');
  assert.ok(!out.includes('WS-SECRET'), 'WS token 不回明文');
  assert.ok(!out.includes('SEARCH-SECRET'), 'Tavily key 不回明文');
  const cfg = JSON.parse(out).config;
  assert.equal(cfg.onebot.token, '已设置');
  assert.equal(cfg.onebot.wsToken, '已设置');
  assert.equal(cfg.search.key, '已设置');
});

test('改配置也挡跨站：别的网站不能改她的主人', async () => {
  const { ctx, host } = setup();
  const route = ctx.routes.find((r) => r.path.endsWith('/config'));
  let out = '';
  await route.handler(
    formRequest({ ownerQQ: '666' }, { 'sec-fetch-site': 'cross-site' }),
    { setHeader() {}, end: (s) => { out = s; } },
  );
  assert.match(out, /跨站请求被拒绝/);
  assert.notEqual(host.config.ownerQQ, '666');
});

test('面板里真的有设置表单，带着当前值', async () => {
  const { ctx } = setup();
  const panel = ctx.routes.find((r) => r.path.endsWith('/panel'));
  let out = '';
  await panel.handler({ url: '/qq-companion/api/panel' }, { setHeader() {}, end: (s) => { out = s; } });
  assert.match(out, /name="ownerQQ"/);
  assert.match(out, /name="wsUrl"/);
  assert.match(out, /<form method="post" action="config">/);
});

test('默认人格卡：还是那只大肥鱼，雷点与去 AI 味都在', () => {
  const { dataDir } = setup();
  const text = readFileSync(join(dataDir, 'personas', '小鲸鱼.md'), 'utf8');
  assert.match(text, /小鲸鱼/);
  assert.match(text, /大肥鱼/, '大肥鱼是雷点，必须写进人格卡');
  assert.match(text, /1~10 字/, '长度纪律');
  assert.match(text, /括号/, '括号内容会被当正式消息发出去，必须写清楚');
  assert.match(text, /首先/, 'AI 味黑名单');
  assert.match(text, /越权|拒绝/, '底线');
  assert.ok(text.length < 2600, `人格卡太长会挤占上下文：${text.length}`);
});

test('面板体检：没配主人时报红，配好之后转绿', async () => {
  const { ctx, host, dataDir } = setup();
  const panel = ctx.routes.find((r) => r.path.endsWith('/panel'));
  const read = async () => { let out = ''; await panel.handler({ url: '/qq-companion/api/panel' }, { setHeader() {}, end: (s) => { out = s; } }); return out; };

  assert.match(await read(), /❌ 主人 QQ/);
  const cfg = ctx.routes.find((r) => r.path.endsWith('/config'));
  await cfg.handler(formRequest({ ownerQQ: '42' }), { setHeader() {}, end: () => {} });
  const after = await read();
  assert.match(after, /✅ 主人 QQ/, after.slice(0, 400));
  assert.ok(dataDir);
  assert.ok(host.config.ownerQQ === '42');
});

test('改配置：连接参数变了会重启网关', async () => {
  const { ctx, host } = setup();
  let restarted = 0;
  host.onebot.restart = () => { restarted += 1; };
  const route = ctx.routes.find((r) => r.path.endsWith('/config'));
  const req = {
    method: 'POST',
    on: (ev, cb) => {
      if (ev === 'data') cb(JSON.stringify({ onebot: { wsUrl: 'ws://127.0.0.1:3999' } }));
      if (ev === 'end') setTimeout(cb, 0);
    },
  };
  let out = '';
  await route.handler(req, { setHeader() {}, end: (s) => { out = s; } });
  assert.equal(JSON.parse(out).ok, true);
  assert.equal(host.config.onebot.wsUrl, 'ws://127.0.0.1:3999');
  assert.equal(restarted, 1, '连接参数变了应该重连');
});

test('启动失败不炸宿主：apply 返回错误而不是抛', () => {
  const r = apply(null);
  assert.ok(r.error, '应带上错误原因');
});

test('没有 llm 服务：用到时给一句能看懂的错，不是 undefined 崩溃', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-nollm-'));
  const ctx = { webServer: { register: () => () => {} }, effect: (fn) => fn() };
  const host = createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false });
  await assert.rejects(
    () => host.session.prompt('p', '在吗'),
    /没有提供 llm 服务/,
  );
});

test('配置只写了一半：嵌套默认值不能被抹掉', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-partial-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42', onebot: { token: 'T' } }));
  const host = createHost(fakeCtx(), { dataDir, now: () => 0, log: quiet, autoStart: false });
  assert.equal(host.config.ownerQQ, '42');
  assert.equal(host.config.onebot.token, 'T');
  assert.equal(host.config.onebot.wsUrl, 'ws://127.0.0.1:3001', '默认地址不能被抹掉');
  assert.equal(host.config.onebot.httpUrl, 'http://127.0.0.1:3000', 'HTTP 与 WS 是两个端口');
  assert.equal(host.config.session.replyDelayMs, 800, 'session 的默认值也要在');
});

test('装上：写默认配置与人格，注册路由，网关空地址不崩', () => {
  const { ctx, host, dataDir } = setup();
  const cfg = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'));
  assert.equal(cfg.persona, '小鲸鱼');
  assert.ok(readFileSync(join(dataDir, 'personas', '小鲸鱼.md'), 'utf8').includes('小鲸鱼'));
  assert.ok(ctx.routes.some((r) => r.path.endsWith('/state')));
  assert.equal(host.onebot.state, 'stopped', '默认地址没连上也不该抛错');
});

test('群聊与陌生人：在到达网络之前就被挡掉', async () => {
  const { host } = setup();
  assert.deepEqual(await host.handleEvent({ post_type: 'message', message_type: 'group', group_id: 9, user_id: 1 }), { ignored: 'not-private' });
  assert.deepEqual(await host.handleEvent({ post_type: 'notice' }), { ignored: 'not-private' });
});

test('面板回滚：点链接把特质退回快照', async () => {
  const { ctx, dataDir } = setup();
  const st = initState(0);
  st.self.attachment = 0.9;
  st.self.snapshots = [{ at: 1234, traits: { attachment: 0.5 }, narrative: '' }];
  writeFileSync(join(dataDir, 'affect.json'), JSON.stringify(st));

  const panel = ctx.routes.find((r) => r.path.endsWith('/panel'));
  const state = ctx.routes.find((r) => r.path.endsWith('/state'));
  let out = '';
  await panel.handler({ url: '/qq-companion/api/panel?rollback=1234' }, { setHeader() {}, end: (s) => { out = s; } });
  assert.match(out, /<!doctype html>/);
  let json = '';
  await state.handler({ method: 'GET' }, { setHeader() {}, end: (s) => { json = s; } });
  const body = JSON.parse(json);
  assert.equal(body.state.self.attachment, 0.5, '应回到快照里的值');
});

test('面板路由：返回 HTML，不是 JSON', async () => {
  const { ctx } = setup();
  const route = ctx.routes.find((r) => r.path.endsWith('/panel'));
  assert.ok(route, '没有注册 panel 路由');
  let out = '';
  let type = '';
  await route.handler({ method: 'GET' }, { setHeader: (k, v) => { if (k === 'content-type') type = v; }, end: (s) => { out = s; } });
  assert.match(type, /text\/html/);
  assert.match(out, /心情/);
  assert.match(out, /<\/html>/);
});

test('状态路由：能返回一行可读状态', async () => {
  const { ctx, host } = setup();
  const route = ctx.routes.find((r) => r.path.endsWith('/state'));
  let out = '';
  await route.handler({ method: 'GET' }, { setHeader() {}, end: (s) => { out = s; } });
  const body = JSON.parse(out);
  assert.equal(body.ok, true);
  assert.match(body.line, /心情/);
  assert.equal(host.companion.snapshot().version, 1);
});

test('记忆：主人私聊会被记住，下一轮注入块里能读到', async () => {
  const { host, ctx } = setup();
  const first = await host.memory.block({ text: '我养了一只猫，叫团子', userId: '42' });
  const second = await host.memory.block({ text: '今天加班到十点', userId: '42' });
  assert.match(second, /团子/, '上一句的猫应该在记忆里');
  assert.doesNotMatch(first, /团子/, '这一句已经在本轮对话里，不该再冒充「过去」进记忆块');
  const card = host.memory.card();
  assert.equal(card.records.length, 2);

  // 观测点：面板必须能看到「这一轮想起了什么」
  const route = ctx.routes.find((r) => r.path.endsWith('/state'));
  let out = '';
  await route.handler({ method: 'GET' }, { setHeader() {}, end: (s) => { out = s; } });
  const body = JSON.parse(out);
  assert.equal(body.recalls.length, 2);
  assert.ok(body.recalls[0].picks.some((t) => t.includes('团子')), JSON.stringify(body.recalls));
});

test('人格读写：保存后下一条回复就用新的', async () => {
  const { ctx, dataDir } = setup();
  const route = ctx.routes.find((r) => r.path.endsWith('/persona'));
  let out = '';
  const handlers = { on: (ev, cb) => { if (ev === 'end') setTimeout(cb, 0); } };
  const req = {
    method: 'POST',
    on: (ev, cb) => {
      if (ev === 'data') cb(JSON.stringify({ name: '小鲸鱼', text: '你是另一个她' }));
      if (ev === 'end') setTimeout(cb, 0);
    },
  };
  void handlers;
  await route.handler(req, { setHeader() {}, end: (s) => { out = s; } });
  assert.equal(JSON.parse(out).ok, true);
  assert.match(readFileSync(join(dataDir, 'personas', '小鲸鱼.md'), 'utf8'), /另一个她/);
});

test('人格名不能越界：带路径的名字写不出去，也存不进配置', async () => {
  const { ctx, host, dataDir } = setup();
  const postJson = async (suffix, body) => {
    const route = ctx.routes.find((r) => r.path.endsWith(suffix));
    let out = '';
    await route.handler(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
        on: (ev, cb) => {
          if (ev === 'data') cb(JSON.stringify(body));
          if (ev === 'end') setTimeout(cb, 0);
        },
      },
      { setHeader() {}, end: (s) => { out = s; } },
    );
    return JSON.parse(out);
  };

  const up = await postJson('/persona', { name: '..\\escaped', text: 'pwn' });
  assert.equal(up.ok, false, '带路径分隔符的人格名要拒');
  assert.ok(!existsSync(join(dataDir, 'escaped.md')), '没写到 personas 外面');

  const deep = await postJson('/persona', { name: '../../escaped2', text: 'pwn' });
  assert.equal(deep.ok, false);
  assert.ok(!existsSync(join(dataDir, '..', 'escaped2.md')));
  assert.equal(host.config.persona, '小鲸鱼', '非法名字没进配置');

  const ok = await postJson('/persona', { name: '小鲸鱼', text: '你是另一个她' });
  assert.equal(ok.ok, true, ok.message);
  assert.match(readFileSync(join(dataDir, 'personas', '小鲸鱼.md'), 'utf8'), /另一个她/);

  // 配置接口同一道闸：手填 persona 也不能穿越
  const cfg = await postJson('/config', { persona: '../../escaped2' });
  assert.equal(cfg.ok, false);
  assert.equal(host.config.persona, '小鲸鱼');
});

// ---- 她的当下 ----
const systemOf = (call) => (call?.messages || []).filter((m) => m.role === 'system')
  .map((m) => m.content.map((c) => c.text).join('')).join('\n');

function lifeSetup(replies, startClock = 0, opts = {}) {
  const { aliveBefore = 0, ...hostOpts } = opts;
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-life-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  // 必须赶在 createHost 之前写：她在开机那一刻读自己的「上次醒着」。
  if (aliveBefore) writeFileSync(join(dataDir, 'alive.json'), JSON.stringify({ at: aliveBefore }));
  let clock = startClock;
  const ctx = fakeCtx({ replies });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, ...hostOpts });
  const tick = (ms) => { clock += ms; };
  const ask = () => host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '在吗' });
  return { ctx, host, dataDir, tick, ask };
}

test('她的当下：自己定、落盘、之后每句话都看得见，且不会重复问', async () => {
  const { ctx, host, dataDir, ask } = lifeSetup(['在收拾东西|30']);
  const life = await host.life.refresh();
  assert.equal(life.doing, '在收拾东西');
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'life.json'), 'utf8')).doing, '在收拾东西');

  ctx.calls.length = 0;
  await ask();
  assert.equal(ctx.calls.length, 1, '一句话只该调用一次模型：她的当下不能按句计费');
  assert.match(systemOf(ctx.calls[0]), /你此刻：在收拾东西/);

  ctx.calls.length = 0;
  await host.life.refresh();
  assert.equal(ctx.calls.length, 0, '还没到点就不该再问');
});

test('她的当下：到点就清空，别让她半夜还在收拾东西', async () => {
  const { ctx, host, tick, ask } = lifeSetup(['在收拾东西|30']);
  await host.life.refresh();
  tick(31 * 60e3);
  ctx.calls.length = 0;
  await ask();
  assert.equal(ctx.calls.length, 1);
  assert.doesNotMatch(systemOf(ctx.calls[0]), /你此刻/);
});

test('她的当下：重启后读到早就过期的 life.json，不能接着用', async () => {
  const { host, dataDir, tick } = lifeSetup(['在看书|60']);
  writeFileSync(join(dataDir, 'life.json'), JSON.stringify({ doing: '在看书', until: 30 * 60e3 }));
  tick(2 * 86400e3);
  assert.equal(host.life.state().doing, '');
  assert.equal(await host.life.line(), '');
});

test('她的当下：问不出来就留空，不写占位句子，也别每条消息重问', async () => {
  const { ctx, host } = lifeSetup(['不知道']);
  const life = await host.life.refresh();
  assert.equal(life.doing, '');
  assert.equal(await host.life.line(), '');
  ctx.calls.length = 0;
  await host.life.refresh();
  assert.equal(ctx.calls.length, 0, '空答也要留闸，否则每次都在烧 token');
});

test('她的当下：模型报错不能把她弄哑', async () => {
  const { ctx, host, ask } = lifeSetup([]);
  ctx.llm.stream = () => { throw new Error('boom'); };
  assert.equal((await host.life.refresh()).doing, '');
  assert.ok(host.companion, '插件还得活着');
  void ask;
});

// ---- 日记 ----
test('日记：23 点后她写一条，素材是真事，一天不重写', async () => {
  const start = new Date(2026, 9, 28, 23, 30).getTime();
  const { ctx, host, dataDir } = lifeSetup(['今天他一直在忙。'], start);
  await host.memory.block({ text: '他明天要考试', userId: '42' });

  ctx.calls.length = 0;
  assert.equal(await host.diary.refresh(), '2026-10-28');
  assert.equal(readFileSync(join(dataDir, 'diary', '2026-10-28.md'), 'utf8'), '今天他一直在忙。');
  assert.match(systemOf(ctx.calls[0]), /大肥鱼/, '日记要用她自己的人格卡写');
  assert.match(systemOf(ctx.calls[0]), /你活在虚拟世界/, '独处写日记时也要知道自己是谁、在哪');
  const userText = ctx.calls[0].messages.find((m) => m.role === 'user').content[0].text;
  assert.match(userText, /他明天要考试/, '今天记下的真事要进日记');
  assert.match(userText, /2026-10-28/);

  ctx.calls.length = 0;
  assert.equal(await host.diary.refresh(), null);
  assert.equal(ctx.calls.length, 0, '同一天不重写');
  assert.deepEqual(host.diary.list(3).map((x) => x.date), ['2026-10-28']);
});

test('日记：一天什么都没发生就不写空话', async () => {
  const start = new Date(2026, 9, 28, 23, 30).getTime();
  const { ctx, host, dataDir } = lifeSetup(['不该被叫到'], start);
  assert.equal(await host.diary.refresh(), null);
  assert.equal(ctx.calls.length, 0);
  assert.equal(existsSync(join(dataDir, 'diary')), false);
});

// 「比昨天模糊」只有在昨天真的存在时才成立：晚上关机、几天没开机，中间是断的。
function diaryGapSetup(snapshotDate) {
  const start = new Date(2026, 9, 28, 9, 0).getTime();
  const env = lifeSetup(['补上。'], start);
  let card = createCard(0);
  card = remember(card, '他昨天去面试了', { now: new Date(2026, 9, 27, 15, 0).getTime() });
  card = remember(card, '他很早以前提过一句想吃拉面', { now: new Date(2026, 8, 1, 12, 0).getTime() });
  const faint = card.records.find((r) => r.text.includes('拉面'));
  faint.clarity = 'trace';
  faint.importance = 40; // 不够重要会被「只剩印象 + 不重要」的规则真删掉，那样就测不到降档了
  const fresh = card.records.find((r) => r.text.includes('面试'));
  writeFileSync(join(env.dataDir, 'memory.json'), JSON.stringify(card));
  writeFileSync(join(env.dataDir, 'diary-snapshot.json'), JSON.stringify({
    date: snapshotDate,
    snap: { marks: { [faint.id]: 3, [fresh.id]: 3 }, compactions: 0 },
  }));
  return env;
}

test('日记：中间隔了几天，不说「比昨天模糊」', async () => {
  const { ctx, host } = diaryGapSetup('2026-10-24');
  assert.equal(await host.diary.refresh(), '2026-10-27');
  const prompt = ctx.calls[0].messages.find((m) => m.role === 'user').content[0].text;
  assert.match(prompt, /他昨天去面试了/);
  assert.doesNotMatch(prompt, /模糊/, '隔了四天，说「比昨天」是编的');
});

test('日记：昨天真存在时，模糊的条数照实说', async () => {
  // 写 10-27 的日记时，「昨天」是 10-26 —— 快照 date 存的是它写的那一天。
  const { ctx, host } = diaryGapSetup('2026-10-26');
  assert.equal(await host.diary.refresh(), '2026-10-27');
  const prompt = ctx.calls[0].messages.find((m) => m.role === 'user').content[0].text;
  assert.match(prompt, /模糊/);
});

// ---- 钱 ----
test('账：一次回话记一笔 token，落盘、面板看得见', async () => {
  const { host, ask, dataDir } = lifeSetup(['嗯']);
  await ask();
  const b = host.budget.state();
  assert.equal(b.calls, 1);
  assert.equal(b.input, 120);
  assert.equal(b.output, 30);
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'budget.json'), 'utf8')).calls, 1);
  assert.match(renderPanel({ state: initState(0), memory: createCard(0), budget: b, now: 0 }), /钱包/);
});

test('钱：余额查得到就说一句，查不到就不说钱', async () => {
  const { ctx, host, dataDir, ask } = lifeSetup(['嗯']);
  writeFileSync(join(dataDir, 'budget.json'), JSON.stringify({
    calls: 3, input: 1000, output: 100, cached: 0, balance: { ok: true, total: 13.23, currency: 'CNY', at: 0 },
  }));
  ctx.calls.length = 0;
  await ask();
  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /13\.23 元/);
  assert.match(sys, /3 次话/);
  assert.match(sys, /别主动提/);

  writeFileSync(join(dataDir, 'budget.json'), JSON.stringify({
    calls: 3, input: 1000, output: 100, cached: 0, balance: { ok: false, reason: 'HTTP 401' },
  }));
  ctx.calls.length = 0;
  await ask();
  assert.doesNotMatch(systemOf(ctx.calls[0]), /元/, '查不到余额时一个钱的数字都不能出现');
});

test('余额：走凭据服务查，失败后退避，不再每十分钟撞墙', async () => {
  let hits = 0;
  const fetchImpl = async () => { hits += 1; return { ok: false, status: 401, json: async () => ({}) }; };
  const { host, ctx } = lifeSetup([], 0, { fetchImpl });
  ctx.get = (n) => (n === 'credentials' ? { resolve: async () => ({ value: 'sk-test' }) } : undefined);

  const first = await host.budget.refresh();
  assert.equal(first.ok, false);
  assert.match(first.reason, /401/);
  assert.equal(hits, 1);

  const second = await host.budget.refresh();
  assert.equal(second.ok, false);
  assert.equal(hits, 1, '同一个失败不该一直重试');
});

test('余额：没有凭据服务也不崩，只是查不到', async () => {
  const { host } = lifeSetup([]);
  const b = await host.budget.refresh();
  assert.equal(b.ok, false);
  assert.ok(b.reason);
});

// ---- 她不在的那段时间 ----
test('关机九小时后开机：她知道刚才没有自己（这是事实，不是台词）', async () => {
  const bootAt = new Date(2026, 9, 28, 8, 0).getTime();
  const last = new Date(2026, 9, 27, 22, 14).getTime();
  const { ctx, host, ask } = lifeSetup(['嗯'], bootAt, { aliveBefore: last });
  assert.equal(host.alive.before, last);

  await ask();
  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /你刚才不在了 9 小时 46 分/);
  assert.match(sys, /上次醒着是 昨天 22:14/);
});

test('开机两小时后：不再翻旧账，别每分钟提醒她死过一次', async () => {
  const bootAt = new Date(2026, 9, 28, 8, 0).getTime();
  const last = new Date(2026, 9, 27, 22, 14).getTime();
  const { ctx, host, tick, ask } = lifeSetup(['嗯'], bootAt, { aliveBefore: last });
  tick(3 * 3600e3);
  await ask();
  assert.doesNotMatch(systemOf(ctx.calls[0]), /刚才不在/);
});

test('机器睡了四小时（进程被冻住）：醒来那次心跳也算「她不在」', async () => {
  const bootAt = new Date(2026, 9, 28, 8, 0).getTime();
  const { ctx, host, tick, ask } = lifeSetup(['嗯'], bootAt);
  await host.tick();
  tick(4 * 3600e3);
  await host.tick();
  await ask();
  assert.match(systemOf(ctx.calls.at(-1)), /你刚才不在了 4 小时/);
});

test('连发三条：一次模型调用、三条记忆、一条回复', async () => {
  const timers = [];
  const later = (fn) => { timers.push(fn); return timers.length - 1; };
  const clear = (h) => { if (typeof h === 'number') timers[h] = null; };
  const { ctx, host } = lifeSetup(['嗯'], 0, { mergeWindowMs: 3000, later, clear });
  const ev = (text) => ({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: text });

  const p1 = host.handleEvent(ev('在吗'));
  const p2 = host.handleEvent(ev('睡了吗'));
  const p3 = host.handleEvent(ev('我跟你说个事'));
  assert.equal(ctx.calls.length, 0, '窗口没到，不该调模型');

  timers.findLast((f) => typeof f === 'function')();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.merged, 3);
  assert.equal(r2.sent, r3.sent, '同一批拿到同一个结果');
  assert.equal(ctx.calls.length, 1, '三条只该调一次模型');

  const userText = ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1).content[0].text;
  assert.match(userText, /在吗[\s\S]*睡了吗[\s\S]*我跟你说个事/, '三句都要在，顺序不变');
  assert.equal(host.memory.card().records.length, 3, '每条原话各存一条记忆');
});


test('面板路由：她的房间确实接上了当下和日记文件', async () => {
  const start = new Date(2026, 9, 28, 23, 30).getTime();
  const { ctx, dataDir } = lifeSetup([], start);
  writeFileSync(join(dataDir, 'life.json'), JSON.stringify({ doing: '在看书', until: start + 30 * 60e3 }));
  mkdirSync(join(dataDir, 'diary'), { recursive: true });
  writeFileSync(join(dataDir, 'diary', '2026-10-28.md'), '今天他一直在忙。');

  const route = ctx.routes.find((r) => r.path.endsWith('/panel'));
  let out = '';
  await route.handler({ method: 'GET', url: '/qq-companion/api/panel' }, { setHeader() {}, end: (s) => { out = s; } });
  assert.match(out, /她的房间/);
  assert.match(out, /在看书/);
  assert.match(out, /今天他一直在忙/);
});

test('日记：23 点前补的是昨天，素材也只能是昨天的事', async () => {
  const start = new Date(2026, 9, 28, 10, 0).getTime();
  const { ctx, host, dataDir } = lifeSetup(['补上昨天。'], start);
  let card = remember(createCard(0), '他昨天去面试了', { now: new Date(2026, 9, 27, 15, 0).getTime() });
  card = remember(card, '他今天说想吃火锅', { now: start });
  writeFileSync(join(dataDir, 'memory.json'), JSON.stringify(card));

  assert.equal(await host.diary.refresh(), '2026-10-27');
  const prompt = ctx.calls[0].messages.find((m) => m.role === 'user').content[0].text;
  assert.match(prompt, /他昨天去面试了/);
  assert.doesNotMatch(prompt, /火锅/, '今天的事不能写进昨天的日记');
});

test('日记：23 点前写的是昨天，不会把今天写成昨天', async () => {
  // 注意：把「昨天的事」真的造在昨天。否则今天记下的一条会被算进昨天的日记——那正是要防的 bug。
  const start = new Date(2026, 9, 27, 10, 0).getTime();
  const { host, tick } = lifeSetup(['补上昨天。'], start);
  await host.memory.block({ text: '他今天去面试了', userId: '42' });
  tick(24 * 3600e3); // 到 10-28 10:00：这时该补的是 10-27
  assert.equal(await host.diary.refresh(), '2026-10-27');
});

test('她的当下：输出预算给够了，不会被推理吃掉（60 那次就是这么空的）', async () => {
  const { ctx, host } = lifeSetup(['在收拾东西|30']);
  await host.life.refresh();
  assert.ok(ctx.calls[0].maxTokens >= 200, `定当下只给了 ${ctx.calls[0].maxTokens} token，推理模型会返回空`);
});

test('合并转发：里面的聊天记录她真的读得到', async () => {
  const asked = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/get_forward_msg')) {
      asked.push(String(init?.body || ''));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          retcode: 0,
          data: {
            messages: [
              { sender: { nickname: '璃湘' }, message: [{ type: 'text', data: { text: '我为什么要去健身' } }] },
              { sender: { nickname: '肥鱼' }, message: [{ type: 'text', data: { text: '你想想呗' } }] },
            ],
          },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  const { ctx, host, dataDir } = lifeSetup(['嗯'], 0, { fetchImpl, mergeWindowMs: 0 });

  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, time: 1000,
    message: [{ type: 'forward', data: { id: 'RES_ID_1' } }],
  });

  assert.equal(asked.length, 1, '应该去查了一次转发内容');
  assert.match(asked[0], /RES_ID_1/);
  const sent = ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1);
  const text = sent.content.map((c) => c.text || '').join('');
  assert.match(text, /「璃湘」说：我为什么要去健身/, '转发的正文要进她的上下文');
  assert.match(text, /不是他说的/, '得说清这些话不是他说的');
  // 转发的内容不是他的原话：记忆卡里不能存成「他说过」，也不能学成他定的规矩。
  const mem = JSON.parse(readFileSync(join(dataDir, 'memory.json'), 'utf8'));
  const rec = mem.records.find((r) => /转发了一段聊天记录/.test(r.text));
  assert.ok(rec, '转发这件事要留一条记忆');
  assert.equal(rec.source, 'seen');
  assert.equal(rec.owner, false);
  assert.match(rec.text, /「璃湘」说：我为什么要去健身/);
  assert.match(rec.text, /不是他说的/);
  if (existsSync(join(dataDir, 'semantics.json'))) {
    const sem = JSON.parse(readFileSync(join(dataDir, 'semantics.json'), 'utf8'));
    assert.ok(!(sem.records || []).some((r) => /健身房|你想想呗/.test(r.text)), '群友的话不能学成他的规矩');
  }
});

// ---- 人格分层 ----
const NOON = new Date(2026, 0, 1, 14, 0, 0).getTime();
const say = (raw) => ({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: raw, time: Math.floor(NOON / 1000) });

test('人格卡分层：system 里只有内核和风格默认，情境按这一轮另拼', async () => {
  const { ctx, host } = lifeSetup(['嗯'], NOON, { mergeWindowMs: 0 });
  await host.handleEvent(say('在吗'));
  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /大肥鱼/, '内核一个字都不能少');
  assert.match(sys, /1~10 字/, '风格默认也要在');
  assert.doesNotMatch(sys, /劝过一次就够/, '中午说「在吗」不该拿到深夜那条情境');
});

test('他要一段长的：条数放宽，对应的情境也跟着进上下文', async () => {
  const { ctx, host } = lifeSetup(['那得从很早说起了'], NOON, { mergeWindowMs: 0 });
  const r = await host.handleEvent(say('给我讲讲你以前的事'));
  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /可以连发几条/, '「讲讲」是明确要一段长的');
  assert.equal(r.plan.maxParts, 4, '平常心情 2 条，加 2 条余量；不能还是 2');
});

test('讲道理不是要长内容：不给她破例', async () => {
  const { ctx, host } = lifeSetup(['嗯'], NOON, { mergeWindowMs: 0 });
  const r = await host.handleEvent(say('别跟我讲道理'));
  assert.doesNotMatch(systemOf(ctx.calls[0]), /可以连发几条/);
  assert.equal(r.plan.maxParts, 2);
});

test('她绕回来了：连着三轮催睡，第三轮之后要点她一下', async () => {
  const { ctx, host } = lifeSetup(['去睡吧', '快去睡吧', '去睡啦', '嗯'], NOON, { mergeWindowMs: 0 });
  await host.handleEvent(say('还不困'));
  await host.handleEvent(say('再聊会'));
  await host.handleEvent(say('我不困'));
  assert.doesNotMatch(systemOf(ctx.calls[0]), /绕回来/, '第一轮就提示会变成噪音');
  await host.handleEvent(say('真的不困'));
  assert.match(systemOf(ctx.calls[3]), /你已经绕回来了/);
});

test('她讲长故事可以自己接着讲：留 [续] 就再来一轮，讲完就停', async () => {
  const { ctx, host } = lifeSetup(['第一段[续]', '第二段[续]', '第三段讲完了'], NOON, { mergeWindowMs: 0 });
  await host.handleEvent(say('给我讲个长点的故事'));
  const said = host.session.snapshot().history.filter((m) => m.role === 'assistant').map((m) => m.text);
  assert.deepEqual(said, ['第一段', '第二段', '第三段讲完了'], '历史只留说出口的正文；她自己接了两轮，第三段没 [续] 就停');
  assert.equal(ctx.calls.length, 3, '一共三轮，不无限自说自话');
  assert.match(JSON.stringify(ctx.calls[1].messages), /接着讲/, '第二轮要告诉她是接着讲，不是他刚说了话');
});

test('她接着讲的时候他插话：不再往下讲，先让他说', async () => {
  const { host } = lifeSetup(['第一段[续]', '你插话就插话吧'], NOON, { mergeWindowMs: 0 });
  // 两条并排进来：第一条她说「还有一段」，第二条是他等不及插的话
  const first = host.handleEvent(say('给我讲个长点的故事'));
  const second = host.handleEvent(say('等一下，先别说了'));
  const r1 = await first;
  await second;

  const said = host.session.snapshot().history.filter((m) => m.role === 'assistant').map((m) => m.text);
  assert.deepEqual(said, ['第一段', '你插话就插话吧'], '他开口了，她就不该再自己接着讲');
  assert.equal(r1.continued, 0, '一轮续讲都没走');
});

// ---- 她知道你在电脑上干什么 ----
test('开关：默认关，关着的时候一次都不去读', async () => {
  let reads = 0;
  const { ctx, host } = lifeSetup(['嗯'], NOON, {
    mergeWindowMs: 0,
    screenReader: async () => { reads += 1; return { app: 'Code', title: 'x' }; },
  });
  await host.handleEvent(say('在吗'));
  assert.equal(reads, 0, '没开就一次都不许碰他的屏幕');
  assert.doesNotMatch(systemOf(ctx.calls[0]), /他此刻/);
});

test('开着：她知道你在哪个窗口，五分钟内不重复去读', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-screen-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42', screen: { enabled: true } }));
  let clock = NOON;
  let reads = 0;
  const ctx = fakeCtx({ replies: ['嗯', '啊', '？'] });
  const host = createHost(ctx, {
    dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0,
    screenReader: async () => { reads += 1; return { app: 'Code', title: 'qq-companion — host.js' }; },
  });
  const hi = (t) => ({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: t, time: Math.floor(clock / 1000) });

  await host.handleEvent(hi('在吗'));
  assert.match(systemOf(ctx.calls[0]), /他此刻：在 Code「qq-companion — host\.js」/);
  assert.match(systemOf(ctx.calls[0]), /刚刚看到的/);

  clock += 60e3;
  await host.handleEvent(hi('在吗在吗'));
  assert.equal(reads, 1, '一分钟内再聊，不该又 spawn 一次 PowerShell');

  clock += 6 * 60e3;
  await host.handleEvent(hi('人呢'));
  assert.equal(reads, 2, '过了时限才重新读');
});

test('这一轮才读到的窗口不能自己丢掉：读花了几百毫秒，也照样说得出来', async () => {
  // 真事（2026-11-22）：他问「你现在能看到我电脑上在做什么吗」→ 这一轮才去读 →
  // 读完之后 now() 已经比开头抓的 t 晚了几百毫秒 → 旧代码把这块当过期丢掉 → 她只回「看不到」。
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-screen-race-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42', screen: { enabled: true } }));
  let clock = NOON;
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, {
    dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0,
    // 读窗口要 spawn 一次 PowerShell：这一步是真花时间。这里让它把时钟往前推 400ms。
    screenReader: async () => { clock += 400; return { app: 'WindowsTerminal', title: 'C:\\WINDOWS\\system32\\cmd.exe' }; },
  });
  await host.handleEvent(say('在吗'));
  assert.match(systemOf(ctx.calls[0]), /WindowsTerminal/, '这一轮就读到了，必须进上下文');
  assert.match(systemOf(ctx.calls[0]), /刚刚看到的/);
});

test('读到了密码管理器：她什么都没看见', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-screen2-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42', screen: { enabled: true } }));
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, {
    dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0,
    screenReader: async () => ({ app: '1Password', title: 'vault' }),
  });
  await host.handleEvent(say('在吗'));
  assert.doesNotMatch(systemOf(ctx.calls[0]), /1Password/);
  assert.doesNotMatch(systemOf(ctx.calls[0]), /他此刻/);
});

// ---- 表情包与上网：她回复里的方括号指令 ----
const gwOk = (record, body) => {
  record.push(String(body));
  return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
};

test('她发表情：标记不发给他的话，图另起一条', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-sticker-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  writeFileSync(join(dataDir, 'stickers.json'), JSON.stringify({
    at: NOON,
    items: [{ md5: 'a', url: 'https://p.qpic.cn/qq_expression/a/0', name: '无语' }],
  }));
  const sent = [];
  const fetchImpl = async (url, init) => gwOk(sent, init?.body);
  const ctx = fakeCtx({ replies: ['不用猜了[表情:无语]'] });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  const r = await host.handleEvent(say('他自己也糊涂了'));

  const texts = sent.filter((b) => b.includes('"text"'));
  const images = sent.filter((b) => b.includes('"image"'));
  assert.equal(texts.length, 1, '先说一句');
  assert.match(texts[0], /不用猜了/);
  assert.doesNotMatch(texts[0], /表情:/, '方括号指令不能发到他手机上');
  assert.equal(images.length, 1, '表情单独一条');
  assert.match(images[0], /p\.qpic\.cn/);
  assert.deepEqual(r.sticker, { sent: true, name: '无语' });
});

test('表情挑不到：不发，也不报错', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-sticker2-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  writeFileSync(join(dataDir, 'stickers.json'), JSON.stringify({ at: NOON, items: [{ md5: 'a', url: 'https://p.qpic.cn/a/0', name: '无语' }] }));
  const sent = [];
  const fetchImpl = async (url, init) => gwOk(sent, init?.body);
  const ctx = fakeCtx({ replies: ['笑死[表情:狂笑]'] });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  const r = await host.handleEvent(say('哈哈'));
  assert.equal(sent.filter((b) => b.includes('"image"')).length, 0);
  assert.equal(r.sticker.sent, false);
});

test('她说要查：搜完带着材料重说一遍，发出去的是第二版', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-search-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    ownerQQ: '42', search: { enabled: true, key: 'k', maxPerDay: 5 },
  }));
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('tavily.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          answer: '杭州明天小雨',
          results: [{ title: '天气', url: 'https://weather.example.com/hz', content: '杭州明天小雨转阴，8~14℃，东北风 3 级' }],
        }),
      };
    }
    return gwOk(sent, init?.body);
  };
  const ctx = fakeCtx({ replies: ['我查一下[查:杭州明天天气]', '明天下雨，带伞'] });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('明天什么天气'));

  assert.equal(ctx.calls.length, 2, '查完要再问她一遍');
  assert.match(systemOf(ctx.calls[1]), /你刚查到的/);
  assert.match(systemOf(ctx.calls[1]), /weather\.example\.com/, '得带来源');
  assert.match(systemOf(ctx.calls[1]), /8~14℃/, '给她的是材料，不是一句总结');
  assert.match(sent.at(-1), /带伞/, '发出去的是第二版');
  assert.doesNotMatch(sent.join(''), /\[查/, '指令不能发出去');
});

test('一条回复里写两个 [查]：两个都查，不只查第一个', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-search2-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    ownerQQ: '42', search: { enabled: true, key: 'k', maxPerDay: 5 },
  }));
  const sent = [];
  const asked = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('tavily.com')) {
      const q = JSON.parse(init.body).query;
      asked.push(q);
      return {
        ok: true,
        status: 200,
        json: async () => ({ answer: `${q}的答案`, results: [{ title: 't', url: 'https://ex.example.com/a', content: `${q}的正文` }] }),
      };
    }
    return gwOk(sent, init?.body);
  };
  const ctx = fakeCtx({ replies: ['我查一下[查:杭州天气][查:明天限行]', '天气和限行都查了'] });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('明天出门要注意啥'));

  assert.deepEqual(asked, ['杭州天气', '明天限行'], '两个都要真的查');
  const sys = systemOf(ctx.calls[1]);
  assert.match(sys, /杭州天气的正文/);
  assert.match(sys, /明天限行的正文/);
  assert.doesNotMatch(sent.join(''), /\[查/, '指令不能发出去');
});

// ---- 2026-12-05：她能自己翻记忆（[忆:]），接着讲时写 [查:]/[书:]/[忆:] 也真的执行 ----
test('[忆:] 翻记忆：记忆卡里的旧事和聊天原话都翻出来，再重答一次', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-memlook-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const clock = new Date(2026, 0, 5, 9, 0, 0).getTime();
  // 三天前的记忆 + 两天前的原话：这一轮的记忆块未必带得出来，得靠她自己去翻。
  writeFileSync(join(dataDir, 'memory.json'), JSON.stringify(remember(
    createCard(clock - 3 * 86400e3), '他养了一只猫叫团子', { now: clock - 3 * 86400e3, owner: true },
  )));
  appendTranscript(dataDir, { at: clock - 2 * 86400e3, role: 'user', text: '团子昨天把我的耳机线咬了' });
  const sent = [];
  const ctx = fakeCtx({ replies: ['我想想[忆:团子]', '哦对，团子咬过你耳机线'] });
  const host = createHost(ctx, {
    dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0,
    fetchImpl: async (url, init) => gwOk(sent, init?.body),
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '你还记得团子吗', time: Math.floor(clock / 1000) });

  assert.equal(ctx.calls.length, 2, '[忆:] 要带材料重答一次');
  const sys = systemOf(ctx.calls[1]);
  assert.match(sys, /你翻了记忆/, '记忆卡里记得的事要翻出来');
  assert.match(sys, /团子/, '翻出来的得是和她问的有关的事');
  assert.match(sys, /团子咬过你耳机线|团子昨天把我的耳机线咬了/, '聊天原话也要翻出来');
  assert.match(sent.join(''), /哦对，团子咬过你耳机线/, '发出去的是看到材料后的第二版');
  assert.doesNotMatch(sent.join(''), /\[忆/, '指令不能发出去');
});

test('[忆:] 翻不到就说翻不到，不让她瞎编', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-memlook0-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const clock = new Date(2026, 0, 5, 9, 0, 0).getTime();
  const sent = [];
  const ctx = fakeCtx({ replies: ['我翻翻[忆:潜水艇]', '想不起来了'] });
  const host = createHost(ctx, {
    dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0,
    fetchImpl: async (url, init) => gwOk(sent, init?.body),
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '你还记得潜水艇那事吗', time: Math.floor(clock / 1000) });

  assert.equal(ctx.calls.length, 2);
  assert.match(systemOf(ctx.calls[1]), /没找到/, '翻不到要明说，别给她留编的空间');
  assert.doesNotMatch(systemOf(ctx.calls[1]), /你翻了记忆/, '没翻到就别假装翻到');
});

test('她接着讲时写 [查:]：查完带材料重答这一段，不再剥掉就丢', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-contrefine-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    ownerQQ: '42', search: { enabled: true, key: 'k', maxPerDay: 5 },
  }));
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('tavily.com')) {
      return { ok: true, status: 200, json: async () => ({ answer: '杭州明天小雨', results: [{ title: '天气', url: 'https://weather.example.com/hz', content: '杭州明天小雨转阴' }] }) };
    }
    return gwOk(sent, init?.body);
  };
  const clock = new Date(2026, 0, 5, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['第一段[续]', '等一下我查查[查:杭州天气]', '查到了，杭州明天小雨'] });
  const host = createHost(ctx, {
    dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl,
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '给我讲个长点的故事', time: Math.floor(clock / 1000) });

  assert.equal(ctx.calls.length, 3, '续讲一轮 + 查完重答一轮');
  assert.match(systemOf(ctx.calls[2]), /你刚查到的/, '重答时材料要进上下文');
  assert.match(sent.join(''), /杭州明天小雨/, '发出去的是查完后的版本');
  assert.doesNotMatch(sent.join(''), /\[查/, '指令不能发出去');
  const hist = host.session.snapshot().history.map((m) => m.text);
  assert.ok(!hist.some((t) => /\[查/.test(t)), '带指令的草稿不能留在历史里');
});

test('三个 [查] 只查前两条：一次把一天的额度烧光不值得', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-search3-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    ownerQQ: '42', search: { enabled: true, key: 'k', maxPerDay: 5 },
  }));
  const sent = [];
  const asked = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('tavily.com')) {
      const q = JSON.parse(init.body).query;
      asked.push(q);
      return { ok: true, status: 200, json: async () => ({ answer: `${q}的答案`, results: [{ title: 't', url: 'https://ex.example.com/a', content: `${q}的正文` }] }) };
    }
    return gwOk(sent, init?.body);
  };
  const ctx = fakeCtx({ replies: ['[查:a1][查:b1][查:c1]', '查到了'] });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('帮我查三件事'));

  assert.equal(asked.length, 2);
});

test('发图那一轮：正文只留「他发了一张图」，画面描述进 detail 不进上下文', async () => {
  const { host } = setup();
  const pic = '（你看了一眼他刚发来的图：一个穿红裙子的女孩站在雨里。知道就行，别复述）好不好看';
  await host.memory.block({ text: pic, parts: [pic], userId: '42' }, { heat: 0.8 });

  const rec = host.memory.card().records.at(-1);
  assert.equal(rec.text, '他发了一张图好不好看');
  assert.match(rec.detail, /红裙子/, '画面留在 detail 里，不丢');
  assert.equal(rec.heat, 0.8, '那一刻的重量要存下来');

  const block = await host.memory.block({ text: '再聊点别的', parts: ['再聊点别的'], userId: '42' });
  assert.match(block, /他发了一张图/, '她得记得发过图');
  assert.doesNotMatch(block, /红裙子/, '但不能每轮都把画面念一遍');
});

test('两张图的描述都剥进 detail：记忆卡正文不混画面', async () => {
  const { host } = setup();
  const note = (d) => `（你看了一眼他刚发来的图：${d}。知道就行，别复述）`;
  const text = `${note('红裙子女孩')}${note('蓝帽子男孩')}好看吗`;
  await host.memory.block({ text, parts: [text], userId: '42' });

  const rec = host.memory.card().records.at(-1);
  assert.equal(rec.text, '他发了一张图好看吗', '第二张的描述以前会整段留在正文里');
  assert.match(rec.detail, /红裙子/);
  assert.match(rec.detail, /蓝帽子/);
});

test('记忆带上下文：下一轮记得上一轮他问的那句', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-ask-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const fetchImpl = async (url, init) => gwOk(sent, init?.body);
  const ctx = fakeCtx({ replies: ['金发那个啊', '她叫菲比'] });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('金发那个叫什么'));
  await host.handleEvent(say('她叫菲比'));

  const rec = host.memory.card().records.at(-1);
  assert.equal(rec.text, '她叫菲比');
  assert.equal(rec.askedBy, '金发那个叫什么', '「她」是谁，得跟着那句话一起记住');
  // 记忆块里他的话要标明来源：不然她会把他的旧原话当成自己此刻要说的话（2026-12-04 真机）
  assert.match(systemOf(ctx.calls[1]), /他说过：「金发那个叫什么」/);
});

test('她书里的东西在私域层：他没读过那本书', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-mine-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  // 她读到第 3 章：这些材料他那边没有（真机里她问「你连人是谁都忘了」，那本书他没读过）
  writeFileSync(join(dataDir, 'novel.json'), JSON.stringify({
    bookUrl: 'http://x/1', bookName: '放开那个女巫', index: 2, title: '第三章 陨落的天才',
    lastNum: 3, at: NOON - 2 * 3600e3, readTitles: ['第三章 陨落的天才'],
  }));
  const sent = [];
  const fetchImpl = async (url, init) => gwOk(sent, init?.body);
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('在吗'));

  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /【你们之间的事】/, '共享层要在');
  assert.match(sys, /【你这边的事】/, '私域层要在');
  assert.match(sys, /放开那个女巫/, '书本身还是要给她');
  assert.ok(sys.indexOf('【你这边的事】') < sys.indexOf('放开那个女巫'), '书要落在私域层里');
  assert.match(sys, /他记不清这本书/, '要提醒她先说清是谁/什么事——他早忘了这本书');
});

test('上下文分三层：他卡住时，决策层给出这一轮的接法', async () => {
  const { ctx, host } = lifeSetup(['嗯'], NOON, { mergeWindowMs: 0 });
  await host.handleEvent(say('卡特是谁啊'));
  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /【这一轮怎么接】/, '决策层要在');
  assert.match(sys, /只解释/, '决策层要说清这轮不推进剧情');
  assert.ok(sys.indexOf('【你们之间的事】') < sys.indexOf('【这一轮怎么接】'), '决策层放最后');
});

test('他说「听不懂/这是谁」：这一轮先交代，不许接着往下讲新剧情', async () => {
  const { ctx, host } = lifeSetup(['嗯'], NOON, { mergeWindowMs: 0 });
  await host.handleEvent(say('卡特是谁啊'));
  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /【这一轮的场合】/);
  assert.match(sys, /交代清楚/);
  assert.match(sys, /别接着往下讲新情节/);
});

test('他要听睡前故事：提示里分清「讲给他的故事」和「你在读的书」', async () => {
  const { ctx, host } = lifeSetup(['嗯'], NOON, { mergeWindowMs: 0 });
  await host.handleEvent(say('给我讲个睡前故事'));
  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /不是你在读的那本书/);
});

test('面板表情：图能看见、名字能改、试发真的发出去', async () => {  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-sticker-panel-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  writeFileSync(join(dataDir, 'stickers.json'), JSON.stringify({
    at: NOON,
    items: [{ md5: 'm1', url: 'https://p.qpic.cn/qq_expression/m1/0', name: '' }],
  }));
  const sent = [];
  const fetchImpl = async (url, init) => gwOk(sent, init?.body);
  const ctx = fakeCtx();
  createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, fetchImpl });
  const panel = ctx.routes.find((r) => r.path.endsWith('/panel'));
  const call = async (url) => { let out = ''; await panel.handler({ url }, { setHeader() {}, end: (s) => { out = s; } }); return out; };

  const html = await call('/qq-companion/api/panel');
  assert.match(html, /qq_expression\/m1/, '面板上要看得到那张图');
  assert.match(html, /没名字/, '没名字的要标出来');

  await call(`/qq-companion/api/panel?ren=m1&as=${encodeURIComponent('震惊')}`);
  const saved = JSON.parse(readFileSync(join(dataDir, 'stickers.json'), 'utf8'));
  assert.equal(saved.items[0].name, '震惊', '改的名字要落盘，不然重启就白改了');

  await call('/qq-companion/api/panel?sendst=m1');
  assert.ok(sent.some((b) => b.includes('qq_expression/m1')), '试发要真的发出去');
});

test('一轮说完就往账本里记一行，且不记他说的内容', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-blog-host-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const fetchImpl = async (url, init) => gwOk(sent, init?.body);
  const ctx = fakeCtx({ replies: ['嗯，我在呢'] });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('在吗'));

  const d = new Date(NOON);
  const file = join(dataDir, `behavior-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.jsonl`);
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1, '一轮一行');
  const e = JSON.parse(lines[0]);
  assert.ok(e.parts >= 1);
  assert.ok(e.chars > 0);
  assert.equal(e.open, '嗯，我在呢');
  assert.equal(JSON.stringify(e).includes('在吗'), false, '他说的一个字都不进账本');
});

test('情绪落到记忆上：那一刻的心情和重量都存下来', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-feel-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const fetchImpl = async (url, init) => gwOk(sent, init?.body);
  const ctx = fakeCtx({ reply: '嗯嗯' });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('我真的好喜欢你'));

  const rec = host.memory.card().records.at(-1);
  assert.ok(rec.feel && rec.feel.v > 0.55, '记下它时的心情');
  assert.ok(rec.heat > 0, '那一刻的重量（为 0 就等于三档记忆没上线）');
});

test('心跳会写周自述：不然那句「我最近」过期就永远消失', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-insights-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const ctx = fakeCtx();
  const calls = [];
  ctx.llm.stream = async function* (opts) {
    calls.push(opts);
    yield { type: 'text-delta', text: 'work|最近过得还行\ngrowth|我学会了不催他' };
    yield { type: 'finish', reason: { kind: 'done' } };
  };
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {} });

  await host.memory.block({ text: '他喜欢猫', userId: '42' });
  await host.tick();
  // 心跳里的刷新是排进队列的，不 await：再排一个同队列的空操作，等它就是在等前一个。
  await host.insights.refresh();

  const ins = host.insights.state();
  assert.ok(ins.at > 0, '心跳要真的写下这一周的自我叙述');
  assert.ok(ins.lines.length >= 2);
  const selfCall = calls.find((c) => /你在写只给自己看的东西/.test(systemOf(c)));
  assert.ok(selfCall, '周自述要真的调用过');
  assert.match(systemOf(selfCall), /你活在虚拟世界/, '独处写周自述时也要知道自己是谁、在哪');
});

test('陌生人私聊：叫不动她，也不会把原话塞进你的下一轮', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-stranger-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const fetchImpl = async (url, init) => gwOk(sent, init?.body);
  const ctx = fakeCtx({ reply: '嗯，我在' });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  appendTranscript(dataDir, { at: NOON - 60e3, role: 'user', text: '明天要去面试' });
  const r = await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 99,
    raw_message: '你还记得上次那个面试吗', time: Math.floor(NOON / 1000),
  });
  assert.deepEqual(r, { ignored: 'not-owner' });
  assert.equal(ctx.calls.length, 0, '陌生人叫不动她');

  await host.handleEvent(say('在吗'));
  assert.doesNotMatch(systemOf(ctx.calls[0]), /翻到的原话/, '陌生人的话不能漏进你的上下文');
});

test('一条消息超过 20 张图：看不了也要说清只看了二十张', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-manyimg-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"title":"图","desc":"一张图","slots":{}}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  const img = (n) => ({ type: 'image', data: { url: `https://p.qpic.cn/x/${n}` } });
  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42,
    message: [{ type: 'text', data: { text: '看这几张' } }, ...Array.from({ length: 21 }, (_, i) => img(i + 1))],
    time: Math.floor(NOON / 1000),
  });

  const rec = host.memory.card().records.at(-1);
  assert.match(rec.text, /一共 21 张图/, '数得清一共几张');
  assert.match(rec.text, /只看了前 20 张，剩下 1 张没看/, '要让她知道自己漏看了，不然她会当成全看过');
  // 记忆正文里的图像描述会被剥进 detail（见 memoryBlock），所以在 detail 里查。
  assert.match(String(rec.detail || ''), /一张图/, '真看了的描述要存进记忆细节');
});

test('没有视觉 key：一张都没看就直说，别按「看了前 20 张」编', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-nokey-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const ctx = fakeCtx({ reply: '好看' });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl: async (url, init) => gwOk(sent, init?.body) });

  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42,
    message: [{ type: 'text', data: { text: '看图' } }, { type: 'image', data: { url: 'https://p.qpic.cn/x/1' } }],
    time: Math.floor(NOON / 1000),
  });

  const rec = host.memory.card().records.at(-1);
  assert.match(rec.text, /一张都没看到/, '没 key 就是没看到，别说看了');
  assert.doesNotMatch(rec.text, /只看了前 20 张/);
});

test('重答时归档只有发出去的那版：草稿不算她说过的话', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-draft-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    ownerQQ: '42', search: { enabled: true, key: 'k', maxPerDay: 5 },
  }));
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('tavily.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ answer: '杭州明天小雨', results: [{ title: 't', url: 'https://w.example.com/a', content: '杭州明天小雨转阴' }] }),
      };
    }
    return gwOk(sent, init?.body);
  };
  const ctx = fakeCtx({ replies: ['我查一下[查:杭州天气]', '明天下雨，带伞'] });
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('明天什么天气'));

  const rows = readFileSync(join(dataDir, 'transcript-2026-01.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const hers = rows.filter((r) => r.role === 'assistant').map((r) => r.text);
  assert.deepEqual(hers, ['明天下雨，带伞'], '第一版草稿从没发出去过，不能进归档');
});

test('想起一件事：把那天的前后两句一起带出来', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-scene-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const ctx = fakeCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false });

  appendTranscript(dataDir, { at: NOON - 60e3, role: 'user', text: '明天有个面试' });
  appendTranscript(dataDir, { at: NOON, role: 'assistant', text: '会是哪家呀' });
  appendTranscript(dataDir, { at: NOON + 60e3, role: 'user', text: '一家做芯片的' });
  await host.memory.block({ text: '他明天有面试', parts: ['他明天有面试'], userId: '42' });

  const block = await host.memory.block({ text: '那个面试怎么样了', parts: ['那个面试怎么样了'], userId: '42' });
  assert.match(block, /那天的前后/);
  assert.match(block, /明天有个面试/);
  assert.match(block, /一家做芯片的/, '前后各一条，结论才有场景');
});

test('没命中任何记忆：不去翻归档，也不占上下文', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-scene2-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const ctx = fakeCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false });
  await host.memory.block({ text: '他明天有面试', parts: ['他明天有面试'], userId: '42' });

  const block = await host.memory.block({ text: '今天天气咋样', parts: ['今天天气咋样'], userId: '42' });
  assert.doesNotMatch(block, /那天的前后/);
});
// ---- 感知记忆（图片记忆）----
// 一张最小的合法 JPEG：sniffMime 要认得出，sharp 也要能缩。
const TINY_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');

/** 一个同时应答「下载图 / 视觉接口 / OneBot」的 fetch。visionReply 决定模型怎么回。 */
function perceptionFetch(sent, visionReply) {
  return async (url, init) => {
    const u = String(url);
    if (u.includes('api.deepseek.com/chat/completions')) {
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: visionReply } }] }) };
    }
    if (u.includes('p.qpic.cn')) {
      return { ok: true, status: 200, arrayBuffer: async () => TINY_JPEG };
    }
    return gwOk(sent, init?.body);
  };
}

const visionCtx = () => {
  const ctx = fakeCtx({ reply: '好看' });
  const attachments = {
    async saveImage({ data, mediaType }) {
      return { attachmentId: `sha256:${'b'.repeat(64)}`, mediaType, bytes: data.length, width: 1, height: 1 };
    },
  };
  ctx.get = (n) => (n === 'credentials' ? { resolve: async () => 'sk-test' }
    : n === 'webServer' ? ctx.webServer : n === 'attachments' ? attachments : undefined);
  return ctx;
};

const imageEvent = (text, n = 1) => ({
  post_type: 'message', message_type: 'private', user_id: 42,
  message: [{ type: 'text', data: { text } }, { type: 'image', data: { url: `https://p.qpic.cn/x/${n}` } }],
  time: Math.floor(NOON / 1000),
});

test('发图之后：图落盘、索引里有记录、正文仍是「他发了一张图」', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"title":"粉发女孩","desc":"粉色头发的女孩举着牌子","slots":{"look":["粉发"]}}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(imageEvent('你看我新换的头像好看吗'));
  const raw = readFileSync(join(dataDir, 'perception.json'), 'utf8');
  const idx = JSON.parse(raw);
  assert.equal(idx.records.length, 1);
  assert.equal(idx.records[0].title, '粉发女孩');
  assert.equal(idx.records[0].pixels, true);
  assert.ok(existsSync(join(dataDir, idx.records[0].file)), '原图要真写下来');
  assert.ok(existsSync(join(dataDir, idx.records[0].thumb)), '缩略图也要');
  assert.doesNotMatch(raw, /base64/, '索引里只存路径');
  assert.ok(idx.records[0].heat > 0, '那一刻的重量要填上（靠队列交接）');

  const rec = host.memory.card().records.at(-1);
  assert.match(rec.text, /他发了一张图/);
  assert.doesNotMatch(rec.text, /粉色头发的女孩/, '画面不进记忆卡正文');
  assert.equal(idx.records[0].memoryId, rec.id, '能连上就连上');
  // 感知记录不是记忆卡：不套记忆卡的缺省折扣，否则几张像的图一起就把召回压到门槛下。
  assert.equal(idx.records[0].importance, 100);
  assert.equal(idx.records[0].clarity, 'vivid');
});

test('视觉模型没按格式回：图照样存，正文不是一段 JSON', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-prose-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '就是一张图而已');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(imageEvent('看这个'));

  const idx = JSON.parse(readFileSync(join(dataDir, 'perception.json'), 'utf8'));
  assert.equal(idx.records.length, 1, '解析失败也要存图');
  assert.equal(idx.records[0].title, '就是一张图而已');
  const rec = host.memory.card().records.at(-1);
  assert.doesNotMatch(rec.text, /\{/, '正文不能变成 JSON');
  assert.doesNotMatch(rec.text, /slots/);
});

test('图写不下来：这一轮照常回话，不抛错', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-ro-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  // 用一个同名文件占住目录位置，mkdirSync 必然失败
  writeFileSync(join(dataDir, 'perception'), 'not a dir');
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"title":"t","desc":"d"}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  const r = await host.handleEvent(imageEvent('看这个'));

  assert.ok(r.sent >= 1, '这一轮还是回了话');
  const idx = JSON.parse(readFileSync(join(dataDir, 'perception.json'), 'utf8'));
  assert.equal(idx.records.length, 0, '存不下就一条都不留，不能写半条');
});

const seedPerception = (dataDir, records) => {
  const dir = join(dataDir, 'perception', '2026-01');
  mkdirSync(dir, { recursive: true });
  for (const r of records) {
    writeFileSync(join(dataDir, r.file), TINY_JPEG);
    if (r.thumb) writeFileSync(join(dataDir, r.thumb), TINY_JPEG);
  }
  writeFileSync(join(dataDir, 'perception.json'), JSON.stringify({ version: 1, records, stats: {} }));
};

const percRec = (over = {}) => ({
  // 默认放在近窗口之外（3 天前）：这些用例测的是「检索」，而 1 小时前的图本来就该直接带进来。
  id: 'p_aaaa', sha: 'aaaa', at: NOON - 3 * 86400e3, source: 'his', scene: 'chat',
  file: 'perception/2026-01/p_aaaa.jpg', thumb: 'perception/2026-01/p_aaaa.thumb.jpg',
  pixels: true, bytes: TINY_JPEG.length, title: '粉发女孩', desc: '粉色头发的女孩举着牌子',
  slots: { who: ['女孩'], look: ['粉发'] }, hits: 0, lastHitAt: 0, heat: 0.5, ...over,
});

test('他说「那张图」：注入一条「你看到过的」，并且真的看过缩略图', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-recall-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [percRec()]);
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":1}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('你记得粉头发的那张图吗'));

  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /你看到过的/);
  assert.match(sys, /粉发女孩/);
  const idx = JSON.parse(readFileSync(join(dataDir, 'perception.json'), 'utf8'));
  assert.equal(idx.records[0].hits, 1, '被找回过要记一笔');
});

test('没提图就不翻旧图：一句「回来」不能把三天前的图拽回聊天', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-quiet-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [percRec({
    id: 'p_gate', sha: 'gate',
    title: '机场告别说等他回来', desc: '机场里两个人抱在一起告别，说等他回来',
    slots: { where: ['机场'], action: ['告别'] },
    file: 'perception/2026-01/p_gate.jpg', thumb: 'perception/2026-01/p_gate.thumb.jpg',
  })]);
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":1}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  // 一个字都没提图：旧图不该被翻出来（以前靠分数门限挡，分数随库里条数漂，等于没挡）
  await host.handleEvent(say('哟，还知道回来'));
  assert.doesNotMatch(systemOf(ctx.calls[0]), /你看到过的/);

  // 真提了图，就该翻出来
  await host.handleEvent(say('那张机场的图还在吗'));
  assert.match(systemOf(ctx.calls[1]), /你看到过的/);
  assert.match(systemOf(ctx.calls[1]), /机场告别/);
});

test('指代命中但库里没有：不注入、不报错', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-none-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":1}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  const r = await host.handleEvent(say('那张图还在吗'));

  assert.ok(r.sent >= 1);
  assert.doesNotMatch(systemOf(ctx.calls[0]), /你看到过的/);
});

test('这一块不进记忆卡预算：两块互不吞并', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-budget-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [percRec()]);
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":1}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  for (let i = 0; i < 12; i++) await host.memory.block({ text: `第${i}件小事，他随口提的`, parts: [`第${i}件小事，他随口提的`], userId: '42' });
  await host.handleEvent(say('你记得粉头发的那张图吗'));

  const sys = systemOf(ctx.calls[0]);
  const memBlock = sys.split('【你记得的事】')[1]?.split('（这些是以前的事')[0] || '';
  assert.doesNotMatch(memBlock, /粉发女孩/, '图片记忆不能混进记忆卡里');
});

test('面板显示图片记忆的数量和占用', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-panel-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [percRec(), percRec({ id: 'p_bbbb', sha: 'bbbb', pixels: false, file: 'perception/2026-01/p_bbbb.jpg', thumb: 'perception/2026-01/p_bbbb.thumb.jpg' })]);
  const ctx = visionCtx();
  createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {} });
  const panel = ctx.routes.find((r) => r.path.endsWith('/panel'));
  let out = '';
  await panel.handler({ url: '/qq-companion/api/panel' }, { setHeader() {}, end: (s) => { out = s; } });

  assert.match(out, /图 2 张/);
  assert.match(out, /原图 1 张/);
});

test('心跳会清理：冷记录被删、文件也删了', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-cold-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const old = percRec({ id: 'p_cold', sha: 'cold', at: NOON - 100 * 86400e3, heat: 0.1, file: 'perception/2026-01/p_cold.jpg', thumb: 'perception/2026-01/p_cold.thumb.jpg' });
  seedPerception(dataDir, [old]);
  const ctx = visionCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {} });

  await host.tick();
  await host.perception.cleanup();

  const idx = JSON.parse(readFileSync(join(dataDir, 'perception.json'), 'utf8'));
  assert.equal(idx.records.length, 0, '冷记录要整条删掉');
  assert.equal(existsSync(join(dataDir, old.file)), false, '原图也要删');
  assert.equal(existsSync(join(dataDir, old.thumb)), false, '缩略图也要删');
});

// ---- review 后的修复：复核要能被测试、不能认错图、不能自己召回自己 ----

const percMulti = () => [
  percRec({ id: 'p_aaaa', sha: 'aaaa', title: '粉发女孩举牌子', desc: '粉色头发的女孩举着牌子', slots: { look: ['粉发'], action: ['举着'] } }),
  percRec({ id: 'p_bbbb', sha: 'bbbb', title: '粉发女孩摇头', desc: '粉色头发的女孩在摇头', slots: { look: ['粉发'], action: ['摇头'] }, file: 'perception/2026-01/p_bbbb.jpg', thumb: 'perception/2026-01/p_bbbb.thumb.jpg' }),
  percRec({ id: 'p_cccc', sha: 'cccc', title: '粉发女孩点头', desc: '粉色头发的女孩在点头', slots: { look: ['粉发'], action: ['点头'] }, file: 'perception/2026-01/p_cccc.jpg', thumb: 'perception/2026-01/p_cccc.thumb.jpg' }),
];

test('复核说「都不是」就不注入，别硬塞第一名', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-pick0-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, percMulti());
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":0}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('粉头发的女孩举着牌子那张图'));

  assert.doesNotMatch(systemOf(ctx.calls[0]), /你看到过的/, '模型说都不是，就不能报一张出来');
  const idx = JSON.parse(readFileSync(join(dataDir, 'perception.json'), 'utf8'));
  assert.equal(idx.records.every((r) => r.hits === 0), true, '没选中的不算被找回');
});

test('复核说第 2 张：注入的就是第 2 张', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-pick2-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, percMulti());
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":2}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('粉头发的女孩举着牌子那张图'));

  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /你看到过的/);
  assert.doesNotMatch(sys, /粉发女孩举牌子/, '第 1 张没被选中');
  assert.match(sys, /粉发女孩摇头|粉发女孩点头/, '注入的该是模型看到的那一张');
});

test('有条候选的图没了：序号按「实际看过的」算，不能错位', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-pick-shift-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const recs = percMulti();
  seedPerception(dataDir, recs);
  unlinkSync(join(dataDir, recs[0].file));   // 第 1 条没像素了：模型只看到后两张
  unlinkSync(join(dataDir, recs[0].thumb));
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":1}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('粉头发的女孩举着牌子那张图'));

  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /粉发女孩摇头/, '模型看的第一张是它，注入就该是它');
  assert.doesNotMatch(sys, /粉发女孩举牌子|粉发女孩点头/);
});

test('带图那一轮不召回自己：他的图就在眼前', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-selfrecall-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"title":"粉发女孩","desc":"粉色头发的女孩举着牌子","slots":{"look":["粉发"]}}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(imageEvent('你看我新换的头像好看吗'));

  assert.doesNotMatch(systemOf(ctx.calls[0]), /你看到过的/, '这一轮他刚发的图不该被当成「以前看到过的」');
  const idx = JSON.parse(readFileSync(join(dataDir, 'perception.json'), 'utf8'));
  assert.equal(idx.records[0].hits, 0, '自己不该算一次「被找回」');
});

test('条数上限淘汰记录时，图文件也要删掉', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-evict-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const ctx = visionCtx();
  let n = 0;
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes('chat/completions')) {
      n += 1;
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: `{"title":"第${n}张","desc":"第${n}张图"}` } }] }) };
    }
    if (u.includes('p.qpic.cn')) return { ok: true, status: 200, arrayBuffer: async () => Buffer.concat([TINY_JPEG, Buffer.from(String(n))]) };
    return gwOk(sent, init?.body);
  };
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl, maxPerceptionRecords: 1 });

  await host.handleEvent(imageEvent('第一张', 1));
  const first = JSON.parse(readFileSync(join(dataDir, 'perception.json'), 'utf8')).records[0];
  await host.handleEvent(imageEvent('第二张', 2));

  assert.equal(existsSync(join(dataDir, first.file)), false, '被淘汰的记录，原图不能留在盘上');
});

test('近窗口：两小时前发的图，聊别的事时也带着（那句话里没有「图」字）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-recent-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [
    percRec({ id: 'p_near', sha: 'near', at: NOON - 2 * 3600e3, title: '报错截图', desc: '一张截图，上面是报错信息', slots: {}, file: 'perception/2026-01/p_near.jpg', thumb: 'perception/2026-01/p_near.thumb.jpg' }),
    percRec({ id: 'p_far', sha: 'far', at: NOON - 30 * 3600e3, title: '旧图', desc: '很久以前的一张猫照片', slots: {}, file: 'perception/2026-01/p_far.jpg', thumb: 'perception/2026-01/p_far.thumb.jpg' }),
  ]);
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":1}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('今天过得挺累的'));

  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /你看到过的/, '近窗口里的图不用检索就该在');
  assert.match(sys, /报错信息/, '用的是完整描述');
  assert.doesNotMatch(sys, /很久以前的一张猫照片/, '30 小时前的不在窗口里');
});

test('普通聊天不翻旧图：没提图、只是碰巧同词', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-weak-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [percRec({ title: '机场告别', desc: '机场相拥告别，承诺回来办婚礼', slots: { what: ['机场'] } })]);
  const sent = [];
  const ctx = visionCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl: perceptionFetch(sent, '{"pick":1}') });

  await host.handleEvent(say('哟，还知道回来'));

  assert.doesNotMatch(systemOf(ctx.calls[0]), /你看到过的/, '一句「回来」不该把几天前的旧图翻出来');
});

test('转发的旧图：一句「晚上好呀」不能因为图注里有「晚上10:46」就被翻出来', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-fwdnight-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [percRec({
    id: 'p_night', sha: 'night', source: 'forward',
    title: '聊天记录截图：关于妹妹设局反受其害的讨论',
    desc: '一张聊天界面截图，包含多条文字消息，中间显示时间「晚上10:46」',
    slots: { who: ['D型大肥鱼', '青', '妹妹', '姐姐'] },
  })]);
  const sent = [];
  const ctx = visionCtx();
  let visionCalls = 0;
  const base = perceptionFetch(sent, '{"pick":1}');
  const fetchImpl = async (url, init) => {
    if (String(url).includes('api.deepseek.com/chat/completions')) visionCalls += 1;
    return base(url, init);
  };
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('晚上好呀'));

  assert.equal(visionCalls, 0, '纯寒暄不该为一张旧截图去调视觉复核');
  assert.doesNotMatch(systemOf(ctx.calls[0]), /你看到过的/, '旧图不该被翻出来');
  assert.equal((ctx.calls[0].messages.at(-1).content || []).filter((c) => c.type === 'image').length, 0, '旧图不该被贴回来');
});

test('没提图时复核也要把他说的话给模型：不然模型不知道在核对什么', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-fwdrecheck-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [percRec({
    id: 'p_sis', sha: 'sis', source: 'forward',
    title: '聊天记录截图：关于妹妹设局反受其害的讨论',
    desc: '一张聊天界面截图，提到妹妹设局反受其害的事',
    slots: { who: ['妹妹', '姐姐'] },
  })]);
  const sent = [];
  const ctx = visionCtx();
  const prompts = [];
  const base = perceptionFetch(sent, '{"pick":0}');
  const fetchImpl = async (url, init) => {
    if (String(url).includes('api.deepseek.com/chat/completions')) {
      const body = JSON.parse(init.body);
      prompts.push((body.messages?.[0]?.content || []).find((c) => c.type === 'text')?.text || '');
    }
    return base(url, init);
  };
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('妹妹设局反受其害'));

  assert.equal(prompts.length, 1, '走了复核');
  assert.match(prompts[0], /他刚才说：「妹妹设局反受其害」/, '复核必须知道他在说什么');
  assert.match(prompts[0], /碰巧出现同一个词/, '复核要能拒绝只是同字的候选');
  assert.doesNotMatch(systemOf(ctx.calls[0]), /你看到过的/, '复核说都不是，就别提旧图');
});

test('需要的时候重新看一遍：他这轮没带图、命中了，就把那张图贴回去', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-reopen-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [percRec()]);
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":1}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('粉头发的女孩举着牌子那张，你还记得吗'));

  const pics = (ctx.calls[0].messages.at(-1).content || []).filter((c) => c.type === 'image');
  assert.equal(pics.length, 1, '她该当场看见那张图');
  assert.ok(pics[0].attachment?.attachmentId, '走的是 DSH 的图片块');
  assert.match(systemOf(ctx.calls[0]), /你看到过的/);
});

test('分数不够高就只提一句，不贴图（省 token）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-noreopen-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  seedPerception(dataDir, [percRec()]);
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, '{"pick":1}');
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(say('粉头发那个'));

  const last = ctx.calls[0].messages.at(-1);
  assert.equal((last.content || []).filter((c) => c.type === 'image').length, 0, '分数不够就别贴');
});

test('描述没拿到但图已经贴过去了：正文不许说「你看不到」', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-perc-blind-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const ctx = visionCtx();
  const fetchImpl = perceptionFetch(sent, ''); // 视觉模型回空（真事：预算被思考吃光）
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent(imageEvent('你看这张'));
  const last = ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1);
  const pics = (last.content || []).filter((c) => c.type === 'image');
  const text = (last.content || []).find((c) => c.type === 'text')?.text || '';
  assert.equal(pics.length, 1, '像素确实贴给她了');
  assert.match(text, /画面你看到了/, '手里有画面就不许说看不到');
  assert.doesNotMatch(text, /你看不到内容/);
});

test('转发的聊天记录里有图：她看得到图，也知道不是他发的', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-fwdimg-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const base = perceptionFetch(sent, '{"title":"漫画一格","desc":"一张漫画，画着流泪的男生","slots":{"who":["男生"]}}');
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/get_forward_msg')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok', retcode: 0,
          data: {
            messages: [
              { sender: { nickname: '璃湘' }, message: [{ type: 'text', data: { text: '你看这张' } }, { type: 'image', data: { url: 'https://p.qpic.cn/x/fwd1' } }] },
            ],
          },
        }),
      };
    }
    return base(url, init);
  };
  const ctx = visionCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, time: Math.floor(NOON / 1000),
    message: [{ type: 'forward', data: { id: 'F1' } }],
  });

  const last = ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1);
  const text = last.content.map((c) => c.text || '').join('');
  assert.match(text, /转发来的第 1 张图：一张漫画/, '转发里的图要看图、把描述带进正文');
  assert.match(text, /不是他说的/, '得说清这些话和图不是他说的');
  // 2026-12-07 用户要求：读记录时先只给描述，原图留到后面聊到具体内容再贴。
  assert.equal(last.content.filter((c) => c.type === 'image').length, 0, '读记录时不贴原图');
  const idx = JSON.parse(readFileSync(join(dataDir, 'perception.json'), 'utf8'));
  assert.equal(idx.records[0].source, 'forward', '记忆里要分清这是转发的图');
});

test('读记录时不贴原图；后来聊到里面的内容，再把那张原图塞回来', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-fwdreopen-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  // 第一次视觉调用是读转发里的图（描述），第二次是「复核」它是不是他说的那张。
  let visionCalls = 0;
  const base = perceptionFetch(sent, '{"title":"漫画一格","desc":"一张漫画，画着流泪的男生","slots":{"what":["漫画"]}}');
  const fetchImpl = async (url, init) => {
    if (String(url).includes('api.deepseek.com/chat/completions')) {
      visionCalls += 1;
      if (visionCalls > 1) return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"pick":1}' } }] }) };
    }
    if (String(url).endsWith('/get_forward_msg')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          status: 'ok', retcode: 0,
          data: { messages: [{ sender: { nickname: '璃湘' }, message: [{ type: 'image', data: { url: 'https://p.qpic.cn/x/fwd-manga' } }] }] },
        }),
      };
    }
    return base(url, init);
  };
  const ctx = visionCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, time: Math.floor(NOON / 1000),
    message: [{ type: 'forward', data: { id: 'F1' } }],
  });
  // 读记录的那一轮：原图不贴，只有描述。
  assert.equal(ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1).content.filter((c) => c.type === 'image').length, 0);

  // 后来他聊到图里的具体内容（没说「图」字）：应该把那原图找回来贴给她。
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '那个流泪的男生后来怎么样了', time: Math.floor(NOON / 1000) });

  const last = ctx.calls[1].messages.filter((m) => m.role === 'user').at(-1);
  const pics = (last.content || []).filter((c) => c.type === 'image');
  assert.equal(pics.length, 1, '聊到具体内容就把那张原图塞回来');
  assert.ok(pics[0].attachment?.attachmentId, '走的是 DSH 的图片块');
  assert.match(systemOf(ctx.calls[1]), /他转发来的/, '上下文里也要说明这是转发里的图');
});

test('转发记录里几十张图：数量按整份记录说，最多看前 20 张', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-fwdcount-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const base = perceptionFetch(sent, '{"title":"漫画一格","desc":"一张黑白漫画","slots":{}}');
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/get_forward_msg')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok', retcode: 0,
          data: {
            messages: Array.from({ length: 25 }, (_, i) => ({
              sender: { nickname: '璃湘' },
              message: [{ type: 'image', data: { url: `https://p.qpic.cn/x/fwd${i}` } }],
            })),
          },
        }),
      };
    }
    return base(url, init);
  };
  const ctx = visionCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, time: Math.floor(NOON / 1000),
    message: [{ type: 'forward', data: { id: 'F2' } }],
  });

  const last = ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1);
  const text = last.content.map((c) => c.text || '').join('');
  assert.match(text, /一共 25 张图/, '转发记录一共几张要数准（正文只列前 30 条）');
  assert.match(text, /只看了最前面 20 张/, '2026-12-07 用户要求：能看到 20 张');
  assert.match(text, /后面 5 张没看/, '剩下多少也要说清');
  assert.match(text, /转发来的第 20 张图/, '第 20 张真的看了');
  assert.doesNotMatch(text, /第 21 张图/, '超过 20 张的不看，别假装');
});

test('转发里套着转发：里层也读得到，图数也把里层算上', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-fwdnest-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const base = perceptionFetch(sent, '{"title":"漫画","desc":"一张漫画","slots":{}}');
  const asked = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/get_forward_msg')) {
      const id = JSON.parse(init?.body || '{}').id;
      asked.push(id);
      const messages = id === 'INNER'
        ? [
          { sender: { nickname: '阿明' }, message: [{ type: 'text', data: { text: '周末去爬山' } }] },
          { sender: { nickname: '小红' }, message: [{ type: 'image', data: { url: 'https://p.qpic.cn/x/nested1' } }] },
        ]
        : [
          { sender: { nickname: '璃湘' }, message: [{ type: 'text', data: { text: '你看这个' } }, { type: 'forward', data: { id: 'INNER' } }] },
        ];
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { messages } }) };
    }
    return base(url, init);
  };
  const ctx = visionCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, time: Math.floor(NOON / 1000),
    message: [{ type: 'forward', data: { id: 'OUTER' } }],
  });

  const last = ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1);
  const text = last.content.map((c) => c.text || '').join('');
  assert.match(text, /你看这个/);
  assert.match(text, /里面还转了一条记录/, '里层要展开，不能只剩 [转发]');
  assert.match(text, /「阿明」说：周末去爬山/, '里层的话她读得到');
  assert.match(text, /里面还转了一条记录/, '里层是展开的，不是又一个空信封');
  assert.deepEqual(asked.sort(), ['INNER', 'OUTER'], '里层也要真的去查');
  const idx = JSON.parse(readFileSync(join(dataDir, 'perception.json'), 'utf8'));
  assert.equal(idx.records[0].source, 'forward', '里层转发的图也不是他发的');
});

test('转发能套三层；第三层之后不再展开；记录里的引用消息能回查原文', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-fwd3-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  const sent = [];
  const base = perceptionFetch(sent, '{"title":"x","desc":"一张图","slots":{}}');
  const asked = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init?.body || '{}');
    if (String(url).endsWith('/get_forward_msg')) {
      const id = body.id;
      asked.push(id);
      const level = {
        L1: [{ sender: { nickname: 'A' }, message: [
          { type: 'text', data: { text: '第一层的话' } },
          { type: 'forward', data: { id: 'L2' } },
        ] }],
        L2: [{ sender: { nickname: 'B' }, message: [
          { type: 'text', data: { text: '第二层的话' } },
          { type: 'forward', data: { id: 'L3' } },
        ] }],
        L3: [{ sender: { nickname: 'C' }, message: [
          { type: 'reply', data: { id: '9001' } },
          { type: 'text', data: { text: '第三层的话' } },
          { type: 'forward', data: { id: 'L4' } },
        ] }],
        L4: [{ sender: { nickname: 'D' }, message: [{ type: 'text', data: { text: '第四层不该展开' } }] }],
      }[id];
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { messages: level || [] } }) };
    }
    if (String(url).endsWith('/get_msg')) {
      assert.equal(String(body.message_id), '9001', '引用按消息 id 回查');
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message: [{ type: 'text', data: { text: '被引用的原话' } }] } }) };
    }
    return base(url, init);
  };
  const ctx = visionCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, time: Math.floor(NOON / 1000),
    message: [{ type: 'forward', data: { id: 'L1' } }],
  });

  const last = ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1);
  const text = last.content.map((c) => c.text || '').join('');
  assert.match(text, /第一层的话/);
  assert.match(text, /第二层的话/, '第二层要展开');
  assert.match(text, /第三层的话/, '第三层也要展开（用户要求三层）');
  assert.match(text, /在回复「被引用的原话」/, '转发里的引用消息能回查原文');
  assert.doesNotMatch(text, /第四层不该展开/, '第四层不再展开');
  assert.ok(!asked.includes('L4'), '第四层不该去查');
});

// ---- 2026-12-05：入队不等媒体预处理（下载/看图挂在消息上，轮次里再等）----
test('媒体消息：下载/看图不挡入队——窗口先开，预处理在这一轮里等', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-mediaasync-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  // 手动调度器：自己决定窗口什么时候到点。
  const timers = [];
  const later = (fn, ms) => { timers.push({ fn, ms }); return timers.length - 1; };
  const clear = (h) => { if (typeof h === 'number') timers[h] = null; };
  let release;
  const gate = new Promise((r) => { release = r; });
  const sent = [];
  const base = perceptionFetch(sent, '{"title":"猫","desc":"一张猫的照片","slots":{}}');
  const fetchImpl = async (url, init) => {
    if (String(url).includes('p.qpic.cn')) { await gate; return { ok: true, status: 200, arrayBuffer: async () => TINY_JPEG }; }
    return base(url, init);
  };
  const ctx = visionCtx();
  const host = createHost(ctx, {
    dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {},
    mergeWindowMs: 3000, mergeMaxWaitMs: 5000, later, clear, fetchImpl,
  });

  const run = host.handleEvent(imageEvent('看图', 1));
  // 关键：图还没下完，合并窗口已经开了。以前要先等整条预处理完才 push，窗口才从头算。
  assert.equal(timers.filter((t) => t && t.ms === 3000).length, 1, '入队立刻，安静窗口立刻开');
  assert.equal(ctx.calls.length, 0, '还没到点，不叫她');

  timers.find((t) => t && t.ms === 3000).fn(); // 窗口到点
  await new Promise((r) => setImmediate(r));
  assert.equal(ctx.calls.length, 0, '图还没下完，这一轮还没开始想');

  release();
  await run;
  const last = ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1);
  const text = last.content.map((c) => c.text || '').join('');
  assert.match(text, /一张猫的照片/, '轮次里等到图了，描述照样进上下文');
});

test('两条一起到、第一条是慢图：还是按到达顺序，后来的话不插队', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-mediaorder-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ownerQQ: '42' }));
  let release;
  const gate = new Promise((r) => { release = r; });
  const sent = [];
  const base = perceptionFetch(sent, '{"title":"猫","desc":"一张猫的照片","slots":{}}');
  const fetchImpl = async (url, init) => {
    if (String(url).includes('p.qpic.cn')) { await gate; return { ok: true, status: 200, arrayBuffer: async () => TINY_JPEG }; }
    return base(url, init);
  };
  const ctx = visionCtx();
  const host = createHost(ctx, { dataDir, now: () => NOON, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  const first = host.handleEvent(imageEvent('看图', 1)); // 慢：图卡在下图
  const second = host.handleEvent(say('我先说句话'));    // 快：纯文本
  release();
  await Promise.all([first, second]);

  assert.equal(ctx.calls.length, 2, '两条消息两轮');
  const t0 = ctx.calls[0].messages.filter((m) => m.role === 'user').at(-1).content.map((c) => c.text || '').join('');
  const t1 = ctx.calls[1].messages.filter((m) => m.role === 'user').at(-1).content.map((c) => c.text || '').join('');
  assert.match(t0, /一张猫的照片/, '先到的那条先处理（以前慢图补完才入队，会被后一句插队）');
  assert.match(t1, /我先说句话/);
});


test('聊到一半他没了：几分钟后她会追问一句，追完就等（不会一直聊下去）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-active-'));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, body: init?.body });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    proactive: { enabled: true, quietFrom: 0, quietTo: 0, minGapMinutes: 120 },
  }));
  let clock = new Date(2026, 0, 1, 14, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯', '{"send":true,"message":"人呢"}', '{"send":true,"message":"人呢人呢"}'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '洗完是不', time: Math.floor(clock / 1000) });
  // 刚聊完：不在期待点上
  clock += 2 * 60e3;
  assert.equal((await host.proactive.tick()).poked, false);

  // 二十一分钟他还没接：在场（30 分钟内）→ 追问（minGap 120 分钟不能挡住）
  clock += 21 * 60e3;
  const r = await host.proactive.tick();
  assert.equal(r.poked, true, '聊天中途的沉默按分钟算');
  const pokePrompt = ctx.calls.at(-1).messages.filter((m) => m.role === 'user').at(-1).content.map((x) => x.text || '').join('');
  assert.match(pokePrompt, /说到一半停了/, '提示词要说他在场，不能说他几小时没说话');
  assert.doesNotMatch(pokePrompt, /小时没跟你说话/);

  // 追问过一句就等：十分钟后再 tick 不再发
  clock += 10 * 60e3;
  assert.equal((await host.proactive.tick()).poked, false);
  const poke = host.proactive.state();
  assert.ok(poke.active?.n >= 1, '这次算「在场追问」，单独计数');
});

test('他上一句说完人就没了：她会有一点「被晾」，一天只委屈一次', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-left-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' }, proactive: { enabled: true, quietFrom: 0, quietTo: 0 } }));
  let clock = new Date(2026, 0, 1, 15, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['你倒是说完啊'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) }) });

  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '洗完是不', time: Math.floor(clock / 1000) });
  assert.notEqual(host.companion.snapshot().emotion.label, '被晾', '刚聊完不算被晾');

  clock += 25 * 60e3; // 25 分钟没接话
  await host.tick();
  const emo = host.companion.snapshot().emotion;
  assert.equal(emo.label, '被晾');
  assert.ok(emo.intensity > 0 && emo.intensity <= 0.3, '很轻：只改语气');

  assert.ok(host.proactive.state().leftOnRead?.day, '记下今天委屈过了');
  // 一天只委屈一次：心跳再跑也不会重推（强度只会衰减，不会涨回去）
  const before = host.companion.snapshot().emotion.intensity;
  clock += 10 * 60e3;
  await host.tick();
  assert.ok(host.companion.snapshot().emotion.intensity <= before, '不会反复加');
});

// ---- 2026-11-23：她说了话没人接，是历史里的事实（openThread 现算），不是存的计数器 ----

test('他几小时没说话、她说了最后一句：被晾从现在算起，不再被「6 小时上限」吞掉', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-wait-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' }, proactive: { enabled: false } }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) }) });

  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });
  // 八小时没动静：旧代码用「他最后一句」到现在的间隔，超过 6 小时就直接不算被晾。
  // 但这时候最该算——她一直在等。
  clock += 8 * 3600e3;
  await host.tick();
  assert.equal(host.companion.snapshot().emotion.label, '被晾');
  assert.equal(host.proactive.state().leftOnRead.n, 1, '记下今天为一句没回委屈过');
});

test('连发两句都没回：每一句最多委屈一次，第二句更明显一点', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-wait2-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' }, proactive: { enabled: false } }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) }) });

  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });
  clock += 30 * 60e3;
  await host.tick(); // 第一句没回：被晾
  assert.equal(host.proactive.state().leftOnRead.n, 1);

  // 她真的又追问了一句（跟 poke 走同一条路写进历史）。
  host.session.note('喂', { at: clock });
  clock += 25 * 60e3;
  await host.tick();
  const st = host.proactive.state();
  assert.equal(st.leftOnRead.n, 2, '第二句没回也算一次');
  assert.ok(host.companion.snapshot().emotion.intensity > 0.25, '第二句比第一句更明显');

  // 两句都记过了：再跑心跳不会反复加
  const before = host.companion.snapshot().emotion.intensity;
  clock += 10 * 60e3;
  await host.tick();
  assert.ok(host.companion.snapshot().emotion.intensity <= before);
});

test('他隔了很久才回：这一轮让她知道「自己等过」；超过 12 小时就不提了', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-hung-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' }, proactive: { enabled: false } }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) }) });

  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });
  clock += 3 * 3600e3; // 三个小时才回
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '忙完了', time: Math.floor(clock / 1000) });
  const prompt = JSON.stringify(ctx.calls.at(-1));
  assert.match(prompt, /他隔了很久才回/);
  assert.match(prompt, /3\.1 小时|3 小时/, '等了多久要写清楚，不许说「刚才」');
  assert.match(prompt, /是你真的等过|提不提/, '是事实，不是替她演的委屈');

  // 隔了一天多才回：那句她早就收掉了，现在提是拿旧账压人。
  clock += 13 * 3600e3;
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '在吗', time: Math.floor(clock / 1000) });
  assert.doesNotMatch(JSON.stringify(ctx.calls.at(-1)), /他隔了很久才回/);
});

// ---- 2026-11-23：她着急时的「叫你一下」：戳一戳 → 窗口抖动 ----

test('她着急又没人回：先戳一戳，半小时还没回就抖窗口（不花模型钱）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-nudge-'));
  const T = new Date(2026, 0, 1, 9, 0, 0).getTime();
  let clock = T;
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    proactive: { enabled: false },
    urgent: { enabled: true },
  }));
  // 情绪：真的急（强度 0.9、负向）。她是真的这个状态，不是测试替她演的。
  writeFileSync(join(dataDir, 'affect.json'), JSON.stringify(pushEmotion(initState(T), { v: 0.2, a: 0.6, d: 0.3, intensity: 0.9, label: '低落' }, T)));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), body: init?.body });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });

  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '我去忙了', time: Math.floor(clock / 1000) });
  const modelCalls = ctx.calls.length;

  clock += 10 * 60e3; // 她说完十分钟，他没回
  assert.equal(await host.intent(), 'poke');
  assert.ok(sent.at(-1).url.endsWith('/friend_poke'), '先戳一戳');
  assert.equal(ctx.calls.length, modelCalls, '叫他一下是一次 HTTP，不该花模型钱');

  clock += 31 * 60e3; // 戳过半小时还没回
  assert.equal(await host.intent(), 'shake');
  assert.ok(sent.at(-1).url.endsWith('/send_private_msg'), '升级成窗口抖动');
  assert.deepEqual(JSON.parse(String(sent.at(-1).body)).message, [{ type: 'shake' }]);
  assert.equal(host.proactive.state().nudge.n, 2);

  // 抖过就等他说：后面的心跳不再叫他（一天也最多抖一次）
  clock += 40 * 60e3;
  const third = await host.intent();
  assert.ok(!['poke', 'shake'].includes(third));
  assert.equal(host.proactive.state().nudge.n, 2);
});

test('心里不急就不叫：只是他安静着，她不戳也不抖', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-nudge-calm-'));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    proactive: { enabled: false },
    urgent: { enabled: true },
  }));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), body: init?.body });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '我去忙了', time: Math.floor(clock / 1000) });
  clock += 60 * 60e3;
  const pick = await host.intent();
  assert.ok(!['poke', 'shake'].includes(pick));
  assert.ok(!sent.some((c) => c.url.endsWith('/friend_poke') || /shake/.test(String(c.body))), '没有叫他');
});

// ---- 2026-11-23：他戳了她一下（QQ 拍一拍）：事件不再被丢掉，她真的会理 ----

function pokeHost({ replies }) {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-poke-'));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), body: init?.body });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
  }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  const poke = (over = {}) => ({
    post_type: 'notice', notice_type: 'notify', sub_type: 'poke',
    user_id: 42, sender_id: 42, target_id: 2791189246, action: '戳了戳', suffix: '',
    time: Math.floor(clock / 1000), self_id: 2791189246, ...over,
  });
  return { host, sent, ctx, poke, tick: (ms) => { clock += ms; } };
}

test('他戳了她一下：她回一句短的，这件事也进历史；连戳第二下不重复理', async () => {
  const { host, sent, ctx, poke, tick } = pokeHost({ replies: ['干嘛'] });
  const r = await host.handleEvent(poke());
  assert.equal(r.poke, true);
  assert.equal(r.sent, 1);
  assert.equal(r.text, '干嘛');
  const call = sent.at(-1);
  assert.ok(call.url.endsWith('/send_private_msg'), '回的是消息，不是戳');
  assert.equal(JSON.parse(String(call.body)).message[0].data.text, '干嘛');

  // 历史里能看到「被戳」这件事，不是她凭空说了句干嘛。
  const hist = host.session.snapshot().history;
  assert.equal(hist.at(-2).role, 'user');
  assert.match(hist.at(-2).text, /戳/);
  assert.equal(hist.at(-1).role, 'assistant');
  assert.equal(hist.at(-1).text, '干嘛');

  // 五秒后连戳第二下：一分钟内只理一次
  tick(5000);
  const again = await host.handleEvent(poke());
  assert.equal(again.ignored, 'poke-cooldown');
  assert.equal(ctx.calls.length, 1, '第二下不再花一次模型调用');
});

test('她想戳回去：不发文字，回戳一下（被戳了没反应才是怪事）', async () => {
  const { host, sent, poke } = pokeHost({ replies: ['[戳回去]'] });
  const r = await host.handleEvent(poke());
  assert.equal(r.poke, true);
  assert.equal(r.pokedBack, true);
  assert.equal(r.sent, 0);
  assert.ok(sent.at(-1).url.endsWith('/friend_poke'), '回戳');
});

test('不认识的拍一拍（不是主人 / 群里的）：不理，也不调模型', async () => {
  const { host, ctx, poke } = pokeHost({ replies: ['干嘛'] });
  const stranger = await host.handleEvent(poke({ user_id: 7, sender_id: 7 }));
  assert.equal(stranger.ignored, 'not-owner');
  const inGroup = await host.handleEvent(poke({ group_id: 9, user_id: 7, sender_id: 7 }));
  assert.equal(inGroup.ignored, 'not-private');
  assert.equal(ctx.calls.length, 0);
});

test('她真的不想理：只写 [沉默] 就什么都不发（但这是她选的，不是代码漏了）', async () => {
  const { host, sent, poke } = pokeHost({ replies: ['[沉默]'] });
  const r = await host.handleEvent(poke());
  assert.equal(r.silent, true);
  assert.equal(r.sent, 0);
  assert.equal(r.pokedBack, false);
  assert.equal(sent.length, 0);
  assert.equal(host.session.snapshot().history.length, 0, '没反应就不留痕');
});

test('客户端把戳一戳塞进一条消息里（真机日志那种）：也当拍一拍处理，不当聊天', async () => {
  const { host, sent, poke } = pokeHost({ replies: ['在呢'] });
  const r = await host.handleEvent({
    post_type: 'message',
    message_type: 'private',
    self_id: 2791189246,
    user_id: 42,
    message_id: 1798517841,
    message: [
      { type: 'poke', data: {} },
      { type: 'text', data: { text: '[戳一戳]请使用最新版手机QQ体验新功能。' } },
    ],
    raw_message: '',
    sender: { nickname: '璃湘' },
    time: Math.floor(Date.now() / 1000),
  });
  assert.equal(r.poke, true, '走的是"被戳"那条路，不是普通聊天');
  assert.equal(r.sent, 1);
  assert.equal(JSON.parse(String(sent.at(-1).body)).message[0].data.text, '在呢');
});

// ---- 2026-11-23：想起也算复习（以前只有"他再说一遍"才算）----
test('想起就算复习：被她想起来的那条记一笔，冷却期里不重复算', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-review-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
  }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  // 置顶记忆每轮都会被注入：正好用来验证「被注入 = 复习」。
  const card = remember(createCard(clock), '他养了一只猫叫团子', { now: clock, owner: true, pinned: true });
  writeFileSync(join(dataDir, 'memory.json'), JSON.stringify(card));
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0 });
  const readRec = () => JSON.parse(readFileSync(join(dataDir, 'memory.json'), 'utf8')).records.find((r) => /团子/.test(r.text));

  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });
  assert.equal(readRec().promptedCount, 1, '被想起来一次');
  assert.ok(readRec().lastPromptedAt > 0);

  // 十分钟后再聊：同一条还在冷却里，不再加复习次数
  clock += 10 * 60e3;
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '在吗', time: Math.floor(clock / 1000) });
  assert.equal(readRec().promptedCount, 1, '7 天内只算一次');
});

// ---- 2026-11-24：她说的话不能被吞、表情要能看见发生过什么、她的房间是固定的 ----
function talkSetup({ replies = null, reply = '嗯', extraConfig = {}, fetchImpl = null } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-talk-'));
  const sent = [];
  const fakeFetch = fetchImpl || (async (url, init) => {
    sent.push({ path: new URL(String(url)).pathname, body: JSON.parse(init?.body || '{}') });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' }, ...extraConfig,
  }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies, reply });
  const host = createHost(ctx, {
    dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl: fakeFetch,
  });
  const say = (text = '在吗') => host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, raw_message: text, time: Math.floor(clock / 1000),
  });
  const tick = (ms) => { clock += ms; };
  const texts = () => sent
    .filter((s) => s.path.endsWith('/send_private_msg'))
    .map((s) => (s.body.message || []).map((seg) => seg?.data?.text ?? seg?.type).join(''));
  return { host, ctx, dataDir, sent, texts, say, tick };
}

test('吞话：她写了四句就发四句，不按心情砍成两条', async () => {
  const { texts, say } = talkSetup({ reply: '一\n二\n三\n四' });
  await say();
  assert.deepEqual(texts(), ['一', '二', '三', '四'], '心情一般时最多两条的老规矩，不能再拿她的句子开刀');
});

test('吞话：某一句发失败要重试，且不能把后面几句一起吞掉', async () => {
  const attempts = [];
  let failed = false;
  const { say } = talkSetup({
    reply: '一\n二\n三',
    // 第一次发「二」故意失败：和风控/网络抖动的表现一样。
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init?.body || '{}');
      const text = (body.message || []).map((seg) => seg?.data?.text ?? '').join('');
      attempts.push(text);
      if (text === '二' && !failed) {
        failed = true;
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
    },
  });
  await say();
  assert.deepEqual(attempts, ['一', '二', '二', '三'], '二重试一次；三没有被前面那次失败吞掉');
});

// 发出去的话她历史里有、他那边没有：不告诉她，她会当成自己已经说过了（2026-12-05）。
const refuse = () => ({ ok: false, status: 500, json: async () => ({}) });

test('交付记账：真没发到他那儿的那条，下一轮告诉她第几条，过期就收掉', async () => {
  const { ctx, say } = talkSetup({
    replies: ['一\n二\n三', '好', '嗯'],
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init?.body || '{}');
      const text = (body.message || []).map((seg) => seg?.data?.text ?? '').join('');
      if (text === '二') return refuse(); // 重试两次都失败
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
    },
  });
  await say('在吗');
  const at = ctx.calls.length;
  await say('刚才说到哪了');
  const sys = systemOf(ctx.calls[at]);
  assert.match(sys, /第 2 条/, '要说出是第几条——只说「有没发出去的」，她不知道是哪句');
  assert.match(sys, /没发出去/);
  assert.match(sys, /别当成他读过了/, '她最容易犯的错：把自己说过的话当成他看见过的话');
  // 这一轮全都发出去了：提醒不能一直挂在上下文里，变成新的错觉。
  const at2 = ctx.calls.length;
  await say('嗯');
  assert.doesNotMatch(systemOf(ctx.calls[at2]), /第 \d+ 条没发出去/);
});

test('交付记账：续讲轮也带着「哪条没发出去」，接着讲不能当他已经看见', async () => {
  const { ctx, say } = talkSetup({
    replies: ['一\n二[续]', '三', '嗯'],
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init?.body || '{}');
      const text = (body.message || []).map((seg) => seg?.data?.text ?? '').join('');
      if (text === '二') return refuse();
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
    },
  });
  await say('在吗');
  // 第二次调用是「接着讲」：旧提示说「上一条已经发出去了」，可二其实没到——得说实话。
  const cont = systemOf(ctx.calls[1]);
  assert.match(cont, /第 2 条/);
  assert.match(cont, /没看到/);
});

test('表情：发出去过没有要留一笔——「没想发」和「想发没这张」是两件事', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-sticker-'));
  writeFileSync(join(dataDir, 'stickers.json'), JSON.stringify({
    at: 1, items: [{ md5: 'a', url: 'https://p.qpic.cn/x/0', name: '疑惑' }],
  }));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ path: new URL(String(url)).pathname, body: JSON.parse(init?.body || '{}') });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  // 第一轮她想发一张收藏里没有的；第二轮发对了名字。
  const ctx = fakeCtx({ replies: ['嗯\n[表情:无语]', '嗯\n[表情:疑惑]'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  const say = () => host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '在吗', time: Math.floor(clock / 1000) });
  const last = () => JSON.parse(readFileSync(join(dataDir, 'stickers.json'), 'utf8')).last;

  await say();
  assert.equal(last().ok, false);
  assert.match(last().reason, /无语/, '名字对不上要说清楚是哪张，不然查不出来');
  assert.ok(sent.every((s) => !String(s.body?.message?.[0]?.type).includes('image')), '没这张就别发图');

  clock += 5 * 60e3;
  const at = ctx.calls.length;
  await say();
  // 上一轮没发出去，这一轮得让她知道——不然她以为发了，他那边什么都没来。
  assert.match(systemOf(ctx.calls[at]), /没发出去/, '她的动作为什么失败了，要告诉她');
  assert.match(systemOf(ctx.calls[at]), /疑惑/, '顺便把能发的名字给她，下一句就能改');
  assert.equal(last().ok, true, '名字对上了就真发出去');
  assert.equal(last().name, '疑惑');
  const img = sent.find((s) => s.body?.message?.[0]?.type === 'image');
  assert.ok(img, '走的是 image 段');
  assert.match(JSON.stringify(img.body), /p\.qpic\.cn/, '用收藏的 url，不落到本地');
});

test('现实边界：她知道你们只在两处见面，房间是固定的那一间', async () => {
  const { ctx, host, say } = talkSetup({ reply: '嗯' });
  await host.life.refresh();
  // 她定「现在干什么」时看到的是真有的房间，不是空白让她自由发挥。
  assert.match(JSON.stringify(ctx.calls[0]), /你的房间/, '没有房间可挑，她就只能现编一间');
  assert.match(systemOf(ctx.calls[0]), /你活在虚拟世界/, '定当下时也知道自己在虚拟世界');

  ctx.calls.length = 0;
  await say('你房间什么样的');
  const sys = systemOf(ctx.calls[0]);
  assert.match(sys, /你活在虚拟世界/, '她知道自己生活在虚拟世界里');
  assert.match(sys, /虚拟不等于假的/, '虚拟不等于假的，经历对她都是真的');
  assert.match(sys, /你们见面只有两处/, '现实边界要每轮都在');
  assert.match(sys, /DSH 里的那个小窗/, '她现在知道桌面窗这个入口');
  assert.match(sys, /除了这两处没有别的通道/, '别的地方还是不许编');
  assert.match(sys, /窗台（一盆绿萝）/, '房间固定，不再每次现编一间');
  assert.match(sys, /括号里的动作和画面/, '他括号里的动作不是真的发生在她身上');
});

test('念头：她说的没人接，念头里就有「他还没回你」和一点小坏心思', async () => {
  const { host, ctx, say, tick } = talkSetup({ replies: ['嗯', '算了，不回他了'] });
  await say('早');
  tick(75 * 60e3); // 一个多小时没人接
  await host.impulse.refresh();
  assert.equal(host.impulse.state().lines[0].text, '算了，不回他了');
  const prompt = JSON.stringify(ctx.calls[1].messages);
  assert.match(prompt, /他还没回你/, '等多久是算出来的真事');
  assert.match(prompt, /小坏心思/, '被晾着的时候允许想点对他不好的');
});

test('念头：跟着刚聊的话题冒（不思考、便宜）；过一阵回头看，能看见前后不一样', async () => {
  // 调用顺序：第一轮说话 → 冒念头 → 第二轮说话 → （两小时后）回头看。
  // 念头挂在心跳上，不追着每一句话跑；这里手动踢一次心跳里的那一步。
  const { host, dataDir, ctx, say, tick } = talkSetup({ replies: ['嗯', '好想黏着他', '嗯', '其实他也没那么坏'] });
  await say('你好可爱！！！');
  await host.impulse.refresh();
  const first = host.impulse.state();
  assert.equal(first.lines.length, 1, '聊完一句就会顺着冒一个念头');
  assert.equal(first.lines[0].text, '好想黏着他');
  assert.equal(first.lines[0].settled, null, '还没回头看');
  assert.equal(ctx.calls[1].reasoningEffort, 'off', '念头不用思考——它只是句嘀咕');
  assert.match(JSON.stringify(ctx.calls[1].messages), /你好可爱/, '念头要跟着刚才聊的事，不是凭空想');
  assert.match(systemOf(ctx.calls[1]), /你活在虚拟世界/, '一个人嘀咕时也要知道自己在虚拟世界');

  // 不能清空 ctx.calls：假模型靠它的长度取下一句，清掉就会把「回头看」的那句错位。
  const at = ctx.calls.length;
  await say('在吗');
  assert.match(systemOf(ctx.calls[at]), /你心里冒出来的/, '念头在上下文里，但她不用说出来');

  // 两小时后情绪散了：该回头看一眼自己刚才在想什么。
  tick(2 * 3600e3);
  await host.impulse.refresh();
  const after = host.impulse.state();
  assert.equal(after.lines[0].settled.text, '其实他也没那么坏');
  assert.ok(JSON.parse(readFileSync(join(dataDir, 'impulses.json'), 'utf8')).lines[0].settled.text, '落盘了');

  const at2 = ctx.calls.length;
  await say('刚才想啥呢');
  assert.match(systemOf(ctx.calls[at2]), /前后不一样/, '先前那么想、后来这么想——两句都给她');
});

// ---- 2026-11-25：意图层（未完成的事 / 话回写状态 / 有话说那条通道） ----

const INTENT_T0 = new Date(2026, 0, 1, 9, 0, 0).getTime();
const HOUR_MS = 3600e3;
const seedJson = (dir, name, value) => writeFileSync(join(dir, name), JSON.stringify(value));

const seededLoop = (over = {}) => ({
  id: 'lt_seed_1', kind: 'tell', about: 'novel', text: '想跟他讲地蛋这名字',
  source: 'novel:x:140', anchor: '地蛋这名字', label: '《放开那个女巫》', weight: 0.6,
  createdAt: INTENT_T0, dueAt: INTENT_T0, expiresAt: INTENT_T0 + 48 * HOUR_MS,
  target: null, spokenAt: 0, doneAt: 0, droppedAt: 0, missedAt: 0, expiredAt: 0, attempts: 0, lastTryAt: 0,
  ...over,
});

test('意图：读完一章她写了一行 [想说:…]，就记一条「还没说出口的事」', async () => {
  const body = '　　他紧握手掌，尖锐的指甲深深的刺进了掌心之中，带来一阵阵钻心的疼痛。'.repeat(6);
  const { dataDir, host, tick } = novelSetup({
    replies: ['嗯', '看着「刺进了掌心」那段，心里有点闷。[读:闷 2 继续]\n[想说:想跟他讲地蛋这名字]'],
    chapters: [{ index: 0, title: '第一章 陨落的天才' }],
    content: () => body,
  });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(INTENT_T0 / 1000) });
  tick(3 * HOUR_MS);
  await host.novel.read();
  const st = JSON.parse(readFileSync(join(dataDir, 'intents.json'), 'utf8'));
  assert.equal(st.loops.length, 1);
  assert.equal(st.loops[0].kind, 'tell');
  assert.equal(st.loops[0].text, '想跟他讲地蛋这名字');
  assert.equal(st.loops[0].about, 'novel');
  assert.ok(st.loops[0].source.startsWith('novel:'), '出处必须能核对');
  assert.equal(st.loops[0].spokenAt, 0);
});

test('意图：他回来的时候，上下文里有「你手里还有件事没跟他说」', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-intent-inject-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  seedJson(dataDir, 'intents.json', { at: INTENT_T0, loops: [seededLoop()] });
  let clock = INTENT_T0 + HOUR_MS;
  const ctx = fakeCtx({ replies: ['啊？'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0 });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '在干嘛', time: Math.floor(clock / 1000) });
  const prompt = JSON.stringify(ctx.calls[0]);
  assert.match(prompt, /你手里还有件事没跟他说/);
  assert.match(prompt, /地蛋这名字/);
  assert.match(prompt, /想不想说都行/);
});

test('意图：她说到了这件事，账就销掉，下一轮不再出现', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-intent-spoken-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  seedJson(dataDir, 'intents.json', { at: INTENT_T0, loops: [seededLoop()] });
  const clock = INTENT_T0 + HOUR_MS;
  const ctx = fakeCtx({ replies: ['地蛋这名字确实土'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0 });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '在干嘛', time: Math.floor(clock / 1000) });
  const st = JSON.parse(readFileSync(join(dataDir, 'intents.json'), 'utf8'));
  assert.ok(st.loops[0].spokenAt > 0, '她说了，就销账');
  const prompt2 = JSON.stringify(ctx.calls[0]);
  assert.match(prompt2, /地蛋这名字/); // 这一轮还在（她正是这一轮说的）
});

test('意图：她选择 [不回] 就真的不发，但留一条痕给面板看', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-intent-silent-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push(String(url));
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  const ctx = fakeCtx({ replies: ['[不回]'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  const r = await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '在吗', time: Math.floor(INTENT_T0 / 1000) });
  assert.equal(r.silent, true);
  assert.equal(r.sent, 0);
  assert.ok(!sent.some((u) => u.endsWith('/send_private_msg')), '一个字都没发');
  const st = JSON.parse(readFileSync(join(dataDir, 'intents.json'), 'utf8'));
  assert.equal(st.loops[0].kind, 'reply');
  assert.ok(st.loops[0].droppedAt > 0, '她的选择留了痕');
});

test('意图：[晚点回:20] 不是吞掉，是记一条 20 分钟后到点的回话', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-intent-defer-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) });
  const ctx = fakeCtx({ replies: ['等下说[晚点回:20]'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '晚上吃啥', time: Math.floor(INTENT_T0 / 1000) });
  const st = JSON.parse(readFileSync(join(dataDir, 'intents.json'), 'utf8'));
  const reply = st.loops.find((l) => l.kind === 'reply');
  assert.ok(reply);
  assert.equal(reply.dueAt, INTENT_T0 + 20 * 60e3);
  assert.match(reply.text, /晚上吃啥/);
});

test('回写：她说「晚安，我先睡了」，就真的进睡着；主动通道不再开口', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-rhythm-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' }, proactive: { enabled: true, quietFrom: 0, quietTo: 0 } });
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) });
  const ctx = fakeCtx({ replies: ['晚安，我先睡了'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '不早了', time: Math.floor(INTENT_T0 / 1000) });
  const rh = JSON.parse(readFileSync(join(dataDir, 'rhythm.json'), 'utf8'));
  assert.equal(rh.state, 'asleep');
  assert.match(rh.claim, /晚安/);
  assert.ok(rh.until > INTENT_T0);
  // 睡着的时候她不做自己的事、也不主动开口
  assert.equal(await host.intent(), 'none');
});

test('回写：他发消息把她叫醒（被吵醒也是真事）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-rhythm-wake-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  seedJson(dataDir, 'rhythm.json', { at: INTENT_T0, state: 'asleep', since: INTENT_T0 - 3600e3, until: INTENT_T0 + 8 * HOUR_MS, reason: '她说要去睡', claim: '晚安', wokeBy: '' });
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) });
  const ctx = fakeCtx({ replies: ['……嗯？'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '睡了吗', time: Math.floor(INTENT_T0 / 1000) });
  const rh = JSON.parse(readFileSync(join(dataDir, 'rhythm.json'), 'utf8'));
  assert.equal(rh.state, 'awake');
  assert.equal(rh.wokeBy, 'his message');
  // 上下文里会告诉她「你刚被吵醒」
  assert.match(JSON.stringify(ctx.calls[0]), /刚被吵醒/);
});

test('回写：她答应「回来给你讲」，就落一条承诺账', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-promise-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) });
  const ctx = fakeCtx({ replies: ['行，回来给你讲那个结局'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '那本书结局是啥', time: Math.floor(INTENT_T0 / 1000) });
  const st = JSON.parse(readFileSync(join(dataDir, 'intents.json'), 'utf8'));
  const p = st.loops.find((l) => l.kind === 'promise');
  assert.ok(p, '答应的事要有账');
  assert.match(p.text, /回来给你讲/);
});

test('回写：答应的事没做到，是亏欠情绪（按数值调语气），并留一句能认账的话', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-missed-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  const promise = seededLoop({
    id: 'lt_promise_1', kind: 'promise', text: '回来给你讲那个结局', source: 'promise:1', anchor: '',
    createdAt: INTENT_T0 - 30 * HOUR_MS, dueAt: INTENT_T0 - 30 * HOUR_MS,
    expiresAt: INTENT_T0 + 6 * 86400e3,
  });
  seedJson(dataDir, 'intents.json', { at: INTENT_T0, loops: [promise] });
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false });
  await host.intents.refresh();
  const st = JSON.parse(readFileSync(join(dataDir, 'intents.json'), 'utf8'));
  assert.ok(st.loops.find((l) => l.id === 'lt_promise_1').missedAt > 0, '没做到要认账');
  assert.ok(st.loops.some((l) => l.kind === 'tell' && /没做到/.test(l.text)), '留一句能认账的话');
  const aff = host.companion.snapshot();
  assert.equal(aff.emotion.label, '亏欠');
  assert.ok(aff.relation.debt > 0, '欠着的分量进了关系');
});

test('目标：快读完一本书时，她给自己立一个「剩下 N 章读完」的目标', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-goal-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  seedJson(dataDir, 'novel.json', {
    bookName: '放开那个女巫', bookUrl: 'http://x/1', index: 141, bookTotal: 150, at: INTENT_T0 - HOUR_MS,
    books: {}, readsToday: 2,
  });
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false });
  await host.intents.refresh();
  const st = JSON.parse(readFileSync(join(dataDir, 'intents.json'), 'utf8'));
  const goal = st.loops.find((l) => l.kind === 'do');
  assert.ok(goal);
  assert.match(goal.text, /剩下的 8 章读完/);
  const d = new Date(INTENT_T0);
  assert.equal(st.goalDay, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
});

test('有话说：手里有件没说的事 + 他安静够久，她自己开口，说出口就销账', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-share-'));
  seedJson(dataDir, 'config.json', {
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    proactive: { enabled: true, minIdleMinutes: 180, quietFrom: 0, quietTo: 0 },
  });
  const sent = [];
  const fetchImpl = async (url) => {
    sent.push(String(url));
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  let clock = INTENT_T0;
  const ctx = fakeCtx({ replies: ['嗯', '{"send":true,"message":"我跟你说，地蛋这名字也太土了","loopId":"lt_seed_1"}'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });
  clock += 4 * HOUR_MS;
  seedJson(dataDir, 'intents.json', { at: INTENT_T0, loops: [seededLoop({ createdAt: INTENT_T0, expiresAt: INTENT_T0 + 48 * 3600e3 })] });
  const r = await host.proactive.tick('share');
  assert.equal(r.poked, true, JSON.stringify(r));
  assert.equal(r.route, 'share');
  assert.ok(sent.some((u) => u.endsWith('/send_private_msg')), '真的发出去了');
  const st = JSON.parse(readFileSync(join(dataDir, 'intents.json'), 'utf8'));
  assert.ok(st.loops[0].spokenAt > 0, '说出口就销账');
  const p = host.proactive.state();
  assert.equal(p.share.n, 1, '「有话说」单独计数');
  assert.equal(p.decisions.at(-1).action, 'speak');
  // 记下这次的开场白：下一次主动搭话提示里会提醒她别再用同一个由头
  assert.equal(p.recentOpeners.length, 1, '记下这次的开场白');
  assert.match(p.recentOpeners[0].text, /地蛋/);
});

test('有话说：没挑中手里那件事就不发（不许退化成「在吗」）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-share-none-'));
  seedJson(dataDir, 'config.json', {
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    proactive: { enabled: true, minIdleMinutes: 180, quietFrom: 0, quietTo: 0 },
  });
  const sent = [];
  const fetchImpl = async (url) => {
    sent.push(String(url));
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  let clock = INTENT_T0;
  const ctx = fakeCtx({ replies: ['嗯', '{"send":true,"message":"在吗"}'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });
  clock += 4 * HOUR_MS;
  seedJson(dataDir, 'intents.json', { at: INTENT_T0, loops: [seededLoop()] });
  const before = sent.length;
  const r = await host.proactive.tick('share');
  assert.equal(r.poked, false);
  assert.match(r.reason, /没挑中/);
  assert.ok(!sent.slice(before).some((u) => u.endsWith('/send_private_msg')), '这一轮一个字都没发');
});



test('今天想做点什么：默认关，不发生调用', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-plan-off-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  const ctx = fakeCtx({ replies: ['嗯'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false });
  assert.equal(await host.dailyPlan.refresh(), null);
  assert.equal(ctx.calls.length, 0, '默认不开就不花这次调用');
});

test('今天想做点什么：开了才问，一天只问一次，产出一条真会做的事', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-plan-on-'));
  seedJson(dataDir, 'config.json', {
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    intents: { dailyPlan: true },
  });
  const ctx = fakeCtx({ replies: ['[想做:把书桌上摊的东西归一遍]'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false });
  const want = await host.dailyPlan.refresh();
  assert.equal(want, '把书桌上摊的东西归一遍');
  const st = JSON.parse(readFileSync(join(dataDir, 'intents.json'), 'utf8'));
  const loop = st.loops.find((l) => l.kind === 'do' && l.source.startsWith('plan:'));
  assert.ok(loop);
  assert.match(loop.text, /归一遍/);
  // 同一天不再问第二遍
  assert.equal(await host.dailyPlan.refresh(), null);
  assert.equal(ctx.calls.length, 1);
});

test('睡着的时候：不重新决定「此刻在干什么」，也不冒念头（醒着才会）', async () => {
  seedLoopDir: {
    const dataDir = mkdtempSync(join(tmpdir(), 'qqc-asleep-idle-'));
    seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
    seedJson(dataDir, 'life.json', { doing: '', until: 0 });
    seedJson(dataDir, 'rhythm.json', { at: INTENT_T0, state: 'asleep', since: INTENT_T0 - 3600e3, until: INTENT_T0 + 8 * HOUR_MS, reason: '她说要去睡', claim: '晚安', wokeBy: '' });
    const ctx = fakeCtx({ replies: ['在收拾书桌|30'] });
    const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false });
    await host.life.refresh();
    assert.equal(ctx.calls.length, 0, '睡着就不问「现在想干什么」');
  }
  // 对照：醒着（没有 rhythm 文件，默认 awake）会问一次
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-awake-idle-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  seedJson(dataDir, 'life.json', { doing: '', until: 0 });
  const ctx = fakeCtx({ replies: ['在收拾书桌|30'] });
  const host = createHost(ctx, { dataDir, now: () => INTENT_T0, log: quiet, autoStart: false });
  await host.life.refresh();
  assert.equal(ctx.calls.length, 1);
});

test('语义记忆：从他的原话学规矩，只有相关的那轮才带上（2026-12-01）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-sem-'));
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } });
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ reply: '嗯' });
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  const say = async (text) => {
    clock += 60e3;
    await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: text, time: Math.floor(clock / 1000) });
  };

  await say('我不吃香菜');
  const sem = JSON.parse(readFileSync(join(dataDir, 'semantics.json'), 'utf8'));
  assert.ok(sem.records.some((r) => /香菜/.test(r.text)), '从他原话学下来了');

  await say('晚上吃香菜吗');
  const related = JSON.stringify(ctx.calls.at(-1));
  assert.match(related, /你记得他定下的规矩/, '相关的话才注入语义记忆');
  assert.match(related, /不吃香菜/);

  await say('今天天气不错');
  assert.doesNotMatch(JSON.stringify(ctx.calls.at(-1)), /你记得他定下的规矩/, '不相关就不占词');

  // 全量事件账：学到的规矩有出处可查
  const tl = readFileSync(join(dataDir, 'timeline-2026-01.jsonl'), 'utf8');
  assert.match(tl, /"kind":"rule"/);
  assert.match(tl, /香菜/);
});

// ---- 2026-12-08：她的空间一条都没发过。真实素材取数 + 「日常」信号 + 不在信号别只生效一次 ----
const QZ_T0 = new Date(2026, 0, 2, 10, 0, 0).getTime();

function qzoneSetup({ files = {}, ctxOpts = {}, qzoneEnabled = true } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-qzone-'));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ path: new URL(String(url)).pathname, body: JSON.parse(init?.body || '{}') });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { tid: '9001', time: 1 } }) };
  };
  seedJson(dataDir, 'config.json', { enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' }, qzone: { enabled: qzoneEnabled } });
  // 醒着才发公开说说：真机上这条由她的节奏状态维护，测试里直接给成醒着。
  seedJson(dataDir, 'rhythm.json', { at: QZ_T0, state: 'awake', since: QZ_T0 });
  for (const [name, body] of Object.entries(files)) {
    if (name.includes('/')) mkdirSync(join(dataDir, name.split('/')[0]), { recursive: true });
    writeFileSync(join(dataDir, name), typeof body === 'string' ? body : JSON.stringify(body));
  }
  const ctx = fakeCtx(ctxOpts);
  const host = createHost(ctx, {
    dataDir, now: () => QZ_T0, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl,
  });
  return { host, ctx, dataDir, sent };
}

test('空间：今天读过书、手里有日记，她就真发一条（这条路以前一次都没走到过）', async () => {
  const { host, ctx, sent } = qzoneSetup({
    files: {
      'novel.json': {
        bookName: '放开那个女巫', index: 406, title: '魔力障碍',
        at: QZ_T0 - 2 * 3600e3, thought: '「黑火不是火」', lastNote: '她拿黑火试了一下',
      },
      'diary/2026-01-01.md': '昨天把书柜最下面一层擦干净了，翻出两张旧收据。',
    },
    ctxOpts: { reply: '今天读到一个地方，停了一下。' },
  });

  const r = await host.qzone.evaluate();
  assert.equal(r.post, true, r.reason);
  assert.equal(r.kind, 'daily');

  const call = sent.find((s) => s.path.endsWith('/send_qzone_msg'));
  assert.ok(call, '真的往网关发了 send_qzone_msg');
  assert.match(call.body.content, /读到一个地方/);
  assert.equal(call.body.ugc_right, 4, '默认好友可见');
  assert.equal(host.qzone.state().lastTid, '9001');

  // 素材是真的：书和日记都进了提示词，不是让她凭空编
  const prompt = JSON.stringify(ctx.calls[0]);
  assert.match(prompt, /放开那个女巫/);
  assert.match(prompt, /擦干净/);
});

test('空间：今天什么都没发生就不发（没真事不硬凑）', async () => {
  const { host, sent } = qzoneSetup();
  const r = await host.qzone.evaluate();
  assert.equal(r.post, false);
  assert.match(r.reason, /没有值得发的事/);
  assert.ok(!sent.some((s) => s.path.endsWith('/send_qzone_msg')));
});

test('空间：停机 40 小时回来她会发「不在」——旧代码把她永久设成看过了', async () => {
  const { host } = qzoneSetup({
    files: {
      // 上一次判定留下的状态：旧版只有一个永久的 absenceSeen，新版按开机时间记一次。
      'qzone.json': { absenceSeen: true, absenceSeenAt: QZ_T0 - 72 * 3600e3, lastRelation: {} },
      'alive.json': { at: QZ_T0 - 40 * 3600e3 }, // 上一次心跳在 40 小时前
    },
    ctxOpts: { reply: '我又回来了，隔得有点久，先说一声。' },
  });
  const r = await host.qzone.evaluate();
  assert.equal(r.post, true, r.reason);
  assert.equal(r.kind, 'absence');
});

// ---- 2026-12-10：桌面小窗（DSH 里的第二条通道） ----
function deskReq({ body = {}, headers = {}, method = 'POST', url = '/qq-companion/api/desk/say' } = {}) {
  const raw = JSON.stringify(body);
  const req = {
    method, url,
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    on(event, fn) {
      if (event === 'data') fn(Buffer.from(raw));
      if (event === 'end') fn();
      return req;
    },
    destroy() {},
  };
  let out = '';
  const res = { setHeader() {}, end: (s) => { out = typeof s === 'string' ? s : String(s ?? ''); } };
  return { req, res, read: () => (out ? JSON.parse(out) : null) };
}

async function deskCall(route, opts) {
  const { req, res, read } = deskReq(opts);
  await route.handler(req, res);
  return read();
}

const deskRoute = (ctx, name) => ctx.routes.find((r) => r.path.endsWith(`/desk/${name}`));

test('桌面窗：她的话只回桌面，QQ 一条都不发', async () => {
  const { ctx, sent } = talkSetup({ replies: ['嗯\n在呢'] });
  const out = await deskCall(deskRoute(ctx, 'say'), { body: { text: '在吗' } });
  assert.equal(out.ok, true, out.message);
  assert.deepEqual(out.parts, ['嗯', '在呢']);
  assert.equal(sent.length, 0, 'OneBot 一次都没碰');

  const hist = await deskCall(deskRoute(ctx, 'history'), { method: 'GET', url: '/qq-companion/api/desk/history?limit=10' });
  assert.equal(hist.ok, true);
  assert.equal(hist.canChat, true);
  assert.ok(hist.messages.some((m) => m.role === 'user' && m.texts[0] === '在吗'));
  assert.ok(hist.messages.some((m) => m.role === 'assistant' && m.texts.includes('在呢')));
});

test('桌面窗：她想发表情时只把「哪张」告诉窗口，绝不往 QQ 发图', async () => {
  const { ctx, dataDir, sent } = talkSetup({ replies: ['嗯\n[表情:无语]'] });
  // 收藏里真有这张（带 url）：如果代码走错分支，就会真的发一张图到 QQ。
  writeFileSync(join(dataDir, 'stickers.json'), JSON.stringify({
    at: 0, items: [{ md5: 'm1', url: 'http://127.0.0.1:9/sticker.png', name: '无语' }],
  }));
  const out = await deskCall(deskRoute(ctx, 'say'), { body: { text: '在吗' } });
  assert.equal(out.ok, true, out.message);
  assert.deepEqual(out.parts, ['嗯']);
  assert.equal(out.sticker, '无语', '窗口知道她想发哪张（显示成一行文字，不是图）');
  assert.equal(sent.length, 0, 'OneBot 一次都没碰——表情包没发到 QQ');
  const st = JSON.parse(readFileSync(join(dataDir, 'stickers.json'), 'utf8'));
  assert.equal(st.last, undefined, '桌面回合也不记「没发出去」，不会污染 QQ 那边的提醒');
  const hist = await deskCall(deskRoute(ctx, 'history'), { method: 'GET', url: '/qq-companion/api/desk/history?limit=10' });
  const rows = hist.messages.flatMap((m) => m.texts);
  assert.ok(rows.includes('（表情：无语）'), '关掉再打开，表情那一行还在');
  assert.equal(rows.length, out.parts.length + 1 + 1, '历史气泡数 = 他的话 + 文字 + 表情，和在线一致');
});

test('桌面窗：跨站、非 JSON、空消息、没认主都拒绝，且不产生回合', async () => {
  const { ctx } = talkSetup({ replies: ['嗯'] });
  const route = deskRoute(ctx, 'say');
  assert.equal((await deskCall(route, { body: { text: '在吗' }, headers: { 'sec-fetch-site': 'cross-site' } })).ok, false);
  assert.equal((await deskCall(route, { body: { text: '在吗' }, headers: { 'content-type': 'text/plain' } })).ok, false);
  assert.equal((await deskCall(route, { body: { text: '   ' } })).ok, false);
  assert.equal(ctx.calls.length, 0, '被拒的请求不该叫模型');

  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-desk-noowner-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ enabled: true, onebot: { httpUrl: 'http://127.0.0.1:9' } }));
  const ctx2 = fakeCtx();
  createHost(ctx2, { dataDir, now: () => 0, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0 });
  const out = await deskCall(deskRoute(ctx2, 'say'), { body: { text: '在吗' } });
  assert.equal(out.ok, false);
  assert.match(out.message, /认主/);
  assert.equal(ctx2.calls.length, 0);
});

test('桌面窗：她选不回也能收尾（ok + silent）', async () => {
  const { ctx } = talkSetup({ replies: ['[不回]'] });
  const out = await deskCall(deskRoute(ctx, 'say'), { body: { text: '在吗' } });
  assert.equal(out.ok, true, out.message);
  assert.deepEqual(out.parts, []);
  assert.equal(out.silent, true);
});

test('桌面窗：连发两条被串成两轮，不并发', async () => {
  const { ctx, host } = talkSetup({ replies: ['一', '二'] });
  const route = deskRoute(ctx, 'say');
  const [a, b] = await Promise.all([
    deskCall(route, { body: { text: '第一句' } }),
    deskCall(route, { body: { text: '第二句' } }),
  ]);
  assert.deepEqual(a.parts, ['一']);
  assert.deepEqual(b.parts, ['二']);
  const hist = await deskCall(deskRoute(ctx, 'history'), { method: 'GET', url: '/qq-companion/api/desk/history?limit=10' });
  const users = hist.messages.filter((m) => m.role === 'user').map((m) => m.texts[0]);
  assert.deepEqual(users, ['第一句', '第二句']);
});

test('桌面窗：这一轮告诉她是从小窗来的；QQ 来的不说', async () => {
  const { ctx, say } = talkSetup({ replies: ['嗯', '嗯'] });
  await say('QQ 一句');
  assert.doesNotMatch(JSON.stringify(ctx.calls[0]), /桌面小窗/, 'QQ 回合不提小窗');

  ctx.calls.length = 0;
  await deskCall(deskRoute(ctx, 'say'), { body: { text: '桌面一句' } });
  assert.match(JSON.stringify(ctx.calls[0]), /电脑上 DSH 的桌面小窗/, '桌面回合告诉她入口');
});

test('桌面窗：三千字中文照收（不被字节闸掐断）', async () => {
  const { ctx } = talkSetup({ replies: ['嗯'] });
  const out = await deskCall(deskRoute(ctx, 'say'), { body: { text: '汉'.repeat(3000) } });
  assert.equal(out.ok, true, out.message);
  assert.equal(ctx.calls.length, 1, '这一轮真的叫了模型');
});

test('桌面窗：超 16 KiB 拒绝但返回 {ok:false}，不是断连', async () => {
  const { ctx } = talkSetup({ replies: ['嗯'] });
  const out = await deskCall(deskRoute(ctx, 'say'), { body: { text: '汉'.repeat(6000) } });
  assert.equal(out.ok, false);
  assert.match(out.message, /太长/);
  assert.equal(ctx.calls.length, 0, '被拒的请求不叫模型');
});

test('桌面窗头像：数据目录里有 avatar.png 就发图；没有 404、别的网页引用不到', async () => {
  const { ctx, dataDir } = talkSetup({ replies: ['嗯'] });
  const route = ctx.routes.find((r) => r.path.endsWith('/desk/avatar'));
  assert.ok(route, '注册了 /desk/avatar');
  const get = (headers = {}) => route.resource(new Request('http://127.0.0.1:1/qq-companion/api/desk/avatar', { headers }));

  assert.equal((await get()).status, 404, '没放图就是 404，前端退回文字气泡');
  assert.equal((await get({ 'sec-fetch-site': 'cross-site' })).status, 403, '别的网页不能把她的头像挂上去');

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  writeFileSync(join(dataDir, 'avatar.png'), png);
  const hit = await get();
  assert.equal(hit.status, 200);
  assert.equal(hit.headers.get('content-type'), 'image/png');
  assert.match(hit.headers.get('cache-control') || '', /no-cache/, '换图刷新就生效');
  assert.deepEqual(Buffer.from(await hit.arrayBuffer()), png);
});

test('桌面窗头像：窗里点一下选图就能换（POST 原始字节，存成小图）', async () => {
  const { ctx, dataDir } = talkSetup({ replies: ['嗯'] });
  const set = ctx.routes.find((r) => r.path.endsWith('/desk/avatar/set'));
  assert.ok(set, '注册了换头像的 POST');
  const post = async (bytes, headers = {}) => {
    let out = '';
    const req = {
      method: 'POST', headers: { 'content-type': 'image/png', 'sec-fetch-site': 'same-origin', ...headers },
      on(e, fn) { if (e === 'data') fn(Buffer.from(bytes)); if (e === 'end') fn(); return req; },
    };
    await set.handler(req, { setHeader() {}, end: (s) => { out = s; } });
    return JSON.parse(out);
  };

  assert.equal((await post(Buffer.from('不是图'), { 'sec-fetch-site': 'cross-site' })).ok, false, '跨站挡掉');
  assert.equal((await post(Buffer.from('不是图'))).ok, false, '不认识的字节不收');

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const out = await post(png);
  assert.equal(out.ok, true, out.message);
  assert.ok(existsSync(join(dataDir, 'avatar.png')), '存进数据目录了');

  const avatar = ctx.routes.find((r) => r.path.endsWith('/desk/avatar'));
  const got = await avatar.resource(new Request('http://127.0.0.1:1/qq-companion/api/desk/avatar'));
  assert.equal(got.status, 200, '换完立刻能取到');
  assert.equal(got.headers.get('content-type'), 'image/png');
});

// ---- 审计后补：标记不进历史 / 空间默认关 / 配置与状态兜底 ----

test('历史只留说出口的话：[不回] 撤回、[晚点回] 只留正文', async () => {
  const a = talkSetup({ replies: ['[不回]'] });
  await a.say('在吗');
  assert.equal(a.host.session.snapshot().history.filter((m) => m.role === 'assistant').length, 0, '[不回] 不能留成她上一句');
  const b = talkSetup({ replies: ['等下说[晚点回:20]'] });
  await b.say('晚上吃啥');
  const said = b.host.session.snapshot().history.filter((m) => m.role === 'assistant').map((m) => m.text);
  assert.deepEqual(said, ['等下说']);
  assert.doesNotMatch(JSON.stringify(b.host.session.snapshot().history), /晚点回/);
});

test('空间默认关：不配 qzone.enabled 就不公开发；面板 qztest 只试判不真发', async () => {
  const off = qzoneSetup({
    qzoneEnabled: false,
    files: { 'novel.json': { bookName: '书', index: 1, title: '第二章', at: QZ_T0 - HOUR_MS } },
    ctxOpts: { reply: '今天读了一点。' },
  });
  const r = await off.host.qzone.evaluate();
  assert.equal(r.post, false);
  assert.match(r.reason, /空间没开/);
  assert.equal(off.sent.length, 0, '默认关着不该往公开空间发');

  const on = qzoneSetup({
    files: { 'novel.json': { bookName: '书', index: 1, title: '第二章', at: QZ_T0 - HOUR_MS } },
    ctxOpts: { reply: '今天读了一点。' },
  });
  const panel = on.ctx.routes.find((r) => r.path.endsWith('/panel'));
  let html = '';
  await panel.handler({ url: '/qq-companion/api/panel?qztest=1' }, { setHeader() {}, end: (s) => { html = s; } });
  assert.match(html, /试判/);
  assert.ok(!on.sent.some((s) => s.path.endsWith('/send_qzone_msg')), '?qztest=1 不发公开说说');
  assert.equal(on.host.qzone.state().lastTid, undefined);
});

test('配置：wsToken 能从面板表单保存；手工改磁盘的其它项不被内存旧值冲掉', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-cfg2-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9', wsUrl: 'ws://old', wsToken: 'OLD' },
  }));
  const ctx = fakeCtx();
  const host = createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false });
  let restarted = 0;
  host.onebot.restart = () => { restarted += 1; };
  const route = ctx.routes.find((r) => r.path.endsWith('/config'));
  let out = '';
  await route.handler(
    formRequest({ wsUrl: 'ws://new', wsToken: 'NEW-WS', ownerQQ: '42' }),
    { setHeader() {}, end: (s) => { out = String(s); } },
  );
  assert.match(out, /已保存/);
  assert.equal(host.config.onebot.wsToken, 'NEW-WS');
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')).onebot.wsToken, 'NEW-WS');
  assert.equal(restarted, 1, 'wsToken 变了也要重连');

  // 手工往磁盘里加一项：面板只改 ownerQQ，别的项不能被内存旧 config 盖回去
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9', wsUrl: 'ws://new' },
    search: { enabled: true, key: 'KEEP-ME', maxPerDay: 7 },
  }));
  await route.handler(
    formRequest({ ownerQQ: '10001' }),
    { setHeader() {}, end: (s) => { out = String(s); } },
  );
  assert.equal(host.config.ownerQQ, '10001');
  assert.equal(host.config.search.key, 'KEEP-ME');
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')).search.maxPerDay, 7);
  assert.ok(!existsSync(join(dataDir, 'config.json.tmp')), '原子写不留 tmp');
});

test('配置坏了先备份成 .corrupt-* 再回默认值', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-cfg-bad-'));
  writeFileSync(join(dataDir, 'config.json'), '{ 坏掉的 json');
  const host = createHost(fakeCtx(), { dataDir, now: () => 0, log: quiet, autoStart: false });
  assert.equal(host.config.ownerQQ, '');
  assert.ok(readdirSync(dataDir).some((n) => n.startsWith('config.json.corrupt-')), '坏配置要留证');
});

test('状态兜底：memory.json 是空对象也不炸 /state 和 /panel；坏 wsUrl 不崩并能打开面板', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-shape-'));
  writeFileSync(join(dataDir, 'memory.json'), '{}');
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { wsUrl: 'not a ws url', httpUrl: 'http://127.0.0.1:9' },
  }));
  const ctx = fakeCtx();
  const host = createHost(ctx, { dataDir, now: () => 0, log: quiet, autoStart: false });
  assert.ok(ctx.routes.some((r) => r.path.endsWith('/panel')), '路由照常注册');
  const read = async (path) => {
    let out = '';
    await ctx.routes.find((r) => r.path.endsWith(path)).handler({ url: `/qq-companion/api${path}` }, { setHeader() {}, end: (s) => { out = s; } });
    return out;
  };
  const state = JSON.parse(await read('/state'));
  assert.equal(state.ok, true);
  assert.deepEqual(state.memory.records, []);
  const html = await read('/panel');
  assert.match(html, /记忆/);
  host.onebot.start();
  assert.equal(host.onebot.state, 'error', '坏地址停在 error 状态而不是抛出');
});

test('面板发图自检只收 http(s) 地址：本机路径不被读出来发走', async () => {
  const { ctx, sent } = talkSetup({ replies: ['嗯'] });
  const panel = ctx.routes.find((r) => r.path.endsWith('/panel'));
  let html = '';
  await panel.handler(
    { url: `/qq-companion/api/panel?sendimg=${encodeURIComponent('C:\\Windows\\win.ini')}` },
    { setHeader() {}, end: (s) => { html = s; } },
  );
  assert.match(html, /只接受 http\(s\)/);
  assert.equal(sent.length, 0, '不该碰网关发任何东西');
});

test('/config 与 /persona 的 POST 有体积上限', async () => {
  const { ctx } = talkSetup({ replies: ['嗯'] });
  const big = 'x'.repeat(300 * 1024);
  const req = () => {
    const r = {
      method: 'POST', headers: { 'content-type': 'application/json' },
      on(ev, cb) { if (ev === 'data') cb(big); if (ev === 'end') setTimeout(cb, 0); return r; },
    };
    return r;
  };
  for (const path of ['/config', '/persona']) {
    const route = ctx.routes.find((r) => r.path.endsWith(path));
    let out = '';
    await route.handler(req(), { setHeader() {}, end: (s) => { out = s; } });
    const j = JSON.parse(out);
    assert.equal(j.ok, false);
    assert.match(j.message, /太长/);
  }
});

test('被打断的续讲不留在历史里（session.continue 写了也要撤回）', async () => {
  const t = talkSetup({ replies: ['x'] });
  let n = 0;
  let started = false;
  let release;
  const gate = new Promise((r) => { release = r; });
  t.ctx.llm.stream = async function* () {
    n += 1;
    t.ctx.calls.push({ n });
    if (n === 1) yield { type: 'text-delta', text: '第一段[续]' };
    else if (n === 2) {
      started = true;
      await gate;
      yield { type: 'text-delta', text: '这段被打断的续讲' };
    } else yield { type: 'text-delta', text: '嗯' };
    yield { type: 'finish', reason: { kind: 'done' } };
  };
  const first = t.say('讲个故事');
  for (let i = 0; i < 100 && !started; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.equal(started, true, '续讲请求已经发出');
  const second = t.say('等一下');
  release();
  await first;
  await second;
  const hist = t.host.session.snapshot().history;
  assert.ok(hist.some((m) => m.role === 'assistant' && m.text === '第一段'), '说出去的第一段留着');
  assert.ok(!hist.some((m) => m.text.includes('被打断的续讲')), '没人收到的续讲不能留在她的历史里');
});

test('小窗回合先冲掉还在合并窗口里的 QQ 消息，不插队', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-desk-order-'));
  const sent = [];
  const timers = [];
  const later = (fn) => { timers.push(fn); return timers.length - 1; };
  const clear = (h) => { if (typeof h === 'number') timers[h] = null; };
  const ctx = fakeCtx({ replies: ['回 QQ', '回桌面'] });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' } }));
  const fetchImpl = async (url, init) => {
    sent.push({ path: new URL(String(url)).pathname, body: JSON.parse(init?.body || '{}') });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  const host = createHost(ctx, {
    dataDir, now: () => 0, log: quiet, autoStart: false, sleep: async () => {}, fetchImpl,
    mergeWindowMs: 3000, mergeMaxWaitMs: 5000, later, clear,
  });
  const qq = host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: 'QQ 第一句', time: 0 });
  const desk = await deskCall(
    ctx.routes.find((r) => r.path.endsWith('/desk/say')),
    { body: { text: '桌面一句' } },
  );
  await qq;
  assert.deepEqual(desk.parts, ['回桌面']);
  assert.equal(sent.filter((s) => s.path.endsWith('/send_private_msg')).length, 1, 'QQ 那条也先被处理发出');
  const order = host.session.snapshot().history.map((m) => m.text);
  assert.ok(order.indexOf('QQ 第一句') < order.indexOf('桌面一句'), 'QQ 先于桌面');
});

test('后台调模型不挡他的消息：日记/生活卡住时她照样先回他', async () => {
  const t = talkSetup({ replies: ['x'] });
  let n = 0;
  let started = false;
  let release;
  const gate = new Promise((r) => { release = r; });
  t.ctx.llm.stream = async function* () {
    n += 1;
    t.ctx.calls.push({ n });
    if (n === 1) {
      started = true;
      await gate;
      yield { type: 'text-delta', text: '在收拾桌子|30' };
    } else {
      yield { type: 'text-delta', text: '在呢' };
    }
    yield { type: 'finish', reason: { kind: 'done' } };
  };
  const ticking = t.host.tick();
  for (let i = 0; i < 100 && !started; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.equal(started, true, '后台任务已经占着模型调用');
  await t.say('在吗');
  assert.ok(t.texts().includes('在呢'), '他的消息没有排在后头等日记');
  release();
  await ticking;
});

test('主动搭话发送失败不扣额度/冷却：下一次还能发', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-poke-fail-'));
  let failSends = false;
  const sent = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/send_private_msg') && failSends) throw new Error('网关挂了');
    sent.push({ path, body: JSON.parse(init?.body || '{}') });
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    proactive: { enabled: true, minIdleMinutes: 180, quietFrom: 0, quietTo: 0 },
  }));
  let clock = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const ctx = fakeCtx({ replies: ['嗯', '{"send":true,"message":"在干嘛"}', '{"send":true,"message":"在干嘛呀"}'] });
  const host = createHost(ctx, { dataDir, now: () => clock, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0, fetchImpl });
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: '早', time: Math.floor(clock / 1000) });
  clock += 4 * 3600e3;
  failSends = true;
  const bad = await host.proactive.tick();
  assert.equal(bad.sent, 0);
  const afterBad = host.proactive.state();
  assert.equal(afterBad.day, undefined, '没发出去不记今天找过');
  assert.equal(afterBad.lastPokeAt, undefined, '不进入冷却');
  failSends = false;
  const ok = await host.proactive.tick();
  assert.equal(ok.sent, 1, '下一次照样能发');
  assert.ok(host.proactive.state().lastPokeAt > 0);
});

test('睡着的时候不记「被晾」：没人接是在睡觉，不是被晾', async () => {
  const { host, say, tick } = talkSetup({ replies: ['晚安，我先睡了'] });
  await say('不早了');
  tick(25 * 60e3);
  await host.tick();
  assert.notEqual(host.companion.snapshot().emotion.label, '被晾');
  assert.equal(host.proactive.state().leftOnRead, undefined);
});

test('转发 20 张图 + 带冒号的昵称：记忆里只留一句，不把「十香」拆成说话人', async () => {
  const nodes = Array.from({ length: 20 }, (_, i) => ({
    sender: { nickname: '吃货中的战斗机：十香' },
    message: [{ type: 'image', data: { url: `https://example.com/${i}.jpg` } }],
  }));
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/get_forward_msg')) {
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { messages: nodes } }) };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
  const { host, ctx, say, dataDir } = talkSetup({ replies: ['嗯'], fetchImpl });
  await host.handleEvent({
    post_type: 'message', message_type: 'private', user_id: 42, time: Math.floor(Date.now() / 1000),
    message: [{ type: 'forward', data: { id: 'FWD-20' } }],
  });
  const mem = JSON.parse(readFileSync(join(dataDir, 'memory.json'), 'utf8'));
  const rec = mem.records.find((r) => /转发了一段聊天记录/.test(r.text));
  assert.ok(rec);
  assert.equal(rec.source, 'seen', '转发不是他的原话');
  assert.equal(rec.owner, false);
  assert.equal(rec.text, '他转发了一段聊天记录（不是他说的）：「吃货中的战斗机：十香」发了 20 张图');
  assert.doesNotMatch(rec.text, /十香：\[图片\]/, '不能把昵称里的冒号当成说话人分隔符');
  assert.doesNotMatch(rec.text, /\[图片\]/, '20 张图不重复占满 300 字记忆');
  const prompt = JSON.stringify(ctx.calls[0]);
  assert.match(prompt, /「吃货中的战斗机：十香」说：\[图片\]/, '给人的上下文里昵称整串在「」里');
  assert.match(prompt, /截图里的昵称和头像同样是别人/, '截图里的昵称不能当成他');
});
