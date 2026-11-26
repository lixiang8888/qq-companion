// 她读书的剧情记忆：聊天按关键词翻出真原文、[书:找] 主动翻、旧章回填。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendChapter, recentChapters } from '../src/novel-archive.js';
import { createHost } from '../src/host.js';

const quiet = { warn() {}, info() {}, error() {} };
const T = new Date(2026, 0, 1, 12, 0, 0).getTime();
const BOOK = { bookUrl: 'http://x/1', name: '放开那个女巫' };

function fakeCtx() {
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
        if (/记下这一章/.test(all)) text = '[本章:罗兰用转轮步枪吓住了使者团，留下一句威胁。]';
        else if (/【正文】/.test(all)) text = '「罗兰」这名字一出，屋里都安静了。[读:触动 2 继续]';
        else if (/这一回合做什么/.test(all)) text = '[等]';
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

const CHAPTERS = [
  { index: 0, title: '第一章 王都商人 上', text: '罗兰走进王都的大厅，商人们正在低声交谈。' },
  { index: 1, title: '第二章 使者团', text: '罗兰把转轮步枪拍在桌上，使者团的人一下安静了。' },
  { index: 2, title: '第三章 雷霆', text: '“她父亲的名字是雷霆。”这句话让商人们炸了锅。' },
];

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'qqc-novel-plot-'));
}

function seedNovel(dataDir, { index = 2, withArchive = true } = {}) {
  writeFileSync(join(dataDir, 'novel.json'), JSON.stringify({
    bookUrl: BOOK.bookUrl, bookName: BOOK.name, index, title: '第三章 雷霆',
    thought: '这名字一出，商人都炸了锅。', at: T, lastNote: '',
    books: { [BOOK.bookUrl]: { name: BOOK.name, reads: 3, attitude: 0.5 } },
  }));
  if (withArchive) {
    for (const ch of CHAPTERS) {
      appendChapter(dataDir, { ...BOOK, ...ch, num: ch.index + 1, at: T + ch.index, digest: ch.index === 1 ? '罗兰用转轮步枪吓住了使者团。' : '' });
    }
  }
}

function fakeFetch(calls = []) {
  return async (url) => {
    calls.push(String(url));
    const path = new URL(url).pathname;
    if (path === '/getBookshelf') {
      return { ok: true, status: 200, json: async () => ({ data: [{ name: BOOK.name, bookUrl: BOOK.bookUrl, totalChapterNum: 3, durChapterIndex: 2, originName: '玄幻阁' }] }) };
    }
    if (path === '/getChapterList') {
      return { ok: true, status: 200, json: async () => ({ data: CHAPTERS.map((c) => ({ index: c.index, title: c.title })) }) };
    }
    if (path === '/getBookContent') {
      const body = '　　罗兰走进王都的大厅，商人们正在低声交谈。'.repeat(12);
      return { ok: true, status: 200, json: async () => ({ data: body }) };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
}

function setup({ withArchive = true, index = 2 } = {}) {
  const dataDir = tmpDir();
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    novel: { base: 'http://legado.local', launcher: '' },
  }));
  seedNovel(dataDir, { index, withArchive });
  const ctx = fakeCtx();
  const host = createHost(ctx, {
    dataDir,
    now: () => T,
    log: quiet,
    autoStart: false,
    sleep: async () => {},
    fetchImpl: fakeFetch(),
  });
  return { dataDir, host, ctx };
}

async function say(host, text) {
  await host.handleEvent({ post_type: 'message', message_type: 'private', user_id: 42, raw_message: text, time: Math.floor(T / 1000) });
}

test('聊天提到书里的人物：上下文里自动翻出真原文片段', async () => {
  const { host, ctx } = setup();
  await say(host, '你还记得罗兰吗');
  const systems = ctx.calls.map((c) => (c.messages || []).filter((m) => m.role === 'system')
    .map((m) => (m.content || []).map((x) => x.text || '').join(''))
    .join('\n'));
  assert.ok(systems.some((s) => /你读过的书里真写了的/.test(s)), '应该注入读过书的原文块');
  assert.ok(systems.some((s) => /罗兰/.test(s) && /原文/.test(s)), '块里要有原文');
});

test('聊别的事情：不乱塞小说内容', async () => {
  const { host, ctx } = setup();
  const before = ctx.calls.length;
  await say(host, '今天中午吃什么');
  const systems = ctx.calls.slice(before).map((c) => (c.messages || []).filter((m) => m.role === 'system')
    .map((m) => (m.content || []).map((x) => x.text || '').join(''))
    .join('\n'));
  assert.ok(!systems.some((s) => /你读过的书里真写了的/.test(s)));
});

test('[书:找 关键词]：她自己翻读过的东西；找不到就直说', async () => {
  const { host } = setup();
  const hit = await host.novel.look('找 罗兰和步枪');
  assert.match(hit, /你翻/);
  assert.match(hit, /罗兰/);
  assert.match(hit, /原文/);

  const miss = await host.novel.look('找 不存在的人');
  assert.match(miss, /没找到|记不清/);
});

test('回填旧章：从读书后端拉最近 N 章，存正文+剧情笔记；当前章的笔记也补上', async () => {
  const { host, dataDir } = setup({ withArchive: false, index: 2 });
  const r = await host.novel.fill(2);
  assert.equal(r.ok, true);
  assert.equal(r.added, 2, '回填最后两章');
  const list = recentChapters(dataDir, BOOK.bookUrl, 10);
  assert.equal(list.length, 2);
  assert.equal(list[0].index, 1);
  assert.equal(list[1].index, 2);
  assert.match(list[1].digest, /罗兰/);
  assert.ok(list[1].text.includes('罗兰'), '正文也存了');
  // 当前正在读的是第 3 章（index 2），补上 lastNote 才能聊这一章
  const st = JSON.parse(await (await import('node:fs/promises')).readFile(join(dataDir, 'novel.json'), 'utf8'));
  assert.match(st.lastNote, /罗兰/);
});

test('回填按阅读位置取，不拉整本书末尾（真实书一千多章、阅读在中间）', async () => {
  const { host, dataDir } = setup({ withArchive: false, index: 1 });
  const r = await host.novel.fill(2);
  assert.equal(r.ok, true);
  const list = recentChapters(dataDir, BOOK.bookUrl, 10);
  assert.deepEqual(list.map((c) => c.index), [0, 1], '只回填读到过的位置之前');
});
