// 她读书的剧情记忆：聊天按关键词翻出真原文、[书:找] 主动翻、旧章回填。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendChapter, loadLore, recentChapters, recordChapter } from '../src/novel-archive.js';
import { createHost } from '../src/host.js';

const quiet = { warn() {}, info() {}, error() {} };
// 让她的回话提到书：测「她刚聊完书、他接着追问」这条路径。
let bookReply = false;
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
        if (/整书回顾/.test(all) && /你刚读完/.test(all)) {
          text = '[主线:罗兰借雷霆的名头在王都做生意。]\n[人物:罗兰成了王都商人；安娜仍被审判。]\n[伏笔:女巫下落没交代。]\n[感受:这段看得挺爽。]';
        } else if (/看完一章小说/.test(all)) {
          text = '[大事件:王都商人]\n[本章:罗兰用雷霆的名字试探商人，商人当场炸锅。]\n[情节:商人开始忌惮雷霆。]\n[人物:罗兰|王子/穿越者|精于算计|这章主动设套]\n[事件进展:罗兰开始借雷霆的名头在王都做生意。]\n「她父亲的名字是雷霆」这名字一出我也有点爽。[读:触动 2 继续]';
        } else if (/读完这一章|记下这一章|这本书到目前为止/.test(all)) {
          text = '[大事件:王都商人]\n[本章:罗兰用转轮步枪吓住了使者团，留下一句威胁。]\n[情节:使者团被压住。]\n[人物:罗兰|王子|精于算计|这次带枪见客]';
        } else if (/【正文】/.test(all)) {
          text = '「罗兰」这名字一出，屋里都安静了。[读:触动 2 继续]';
        } else if (/这一回合做什么/.test(all)) text = '[等]';
        else if (bookReply && /放开那个女巫/.test(all)) text = '刚看了章书，她还记得那段。';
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

function fakeFetch(calls = [], chapters = CHAPTERS) {
  return async (url) => {
    calls.push(String(url));
    const path = new URL(url).pathname;
    if (path === '/getBookshelf') {
      return { ok: true, status: 200, json: async () => ({ data: [{ name: BOOK.name, bookUrl: BOOK.bookUrl, totalChapterNum: chapters.length, durChapterIndex: 2, originName: '玄幻阁' }] }) };
    }
    if (path === '/getChapterList') {
      return { ok: true, status: 200, json: async () => ({ data: chapters.map((c) => ({ index: c.index, title: c.title })) }) };
    }
    if (path === '/getBookContent') {
      const body = '　　「她父亲的名字是雷霆。」罗兰走进王都的大厅，商人们正在低声交谈。'.repeat(12);
      return { ok: true, status: 200, json: async () => ({ data: body }) };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
  };
}

function setup({ withArchive = true, index = 2, chapters = CHAPTERS, seed = true } = {}) {
  const dataDir = tmpDir();
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true, ownerQQ: '42', onebot: { httpUrl: 'http://127.0.0.1:9' },
    novel: { base: 'http://legado.local', launcher: '' },
  }));
  if (seed) seedNovel(dataDir, { index, withArchive });
  const ctx = fakeCtx();
  let clock = T;
  const host = createHost(ctx, {
    dataDir,
    now: () => clock,
    log: quiet,
    autoStart: false,
    sleep: async () => {},
    fetchImpl: fakeFetch([], chapters),
  });
  return { dataDir, host, ctx, tick: (ms) => { clock += ms; } };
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

test('她刚聊完书、他追问「具体讲讲」：把她自己记的那章真情节递过去', async () => {
  const { dataDir, host, ctx } = setup();
  bookReply = true;
  try {
    await say(host, '在吗');
    const st = JSON.parse(readFileSync(join(dataDir, 'novel.json'), 'utf8'));
    st.lastNote = '罗兰把转轮步枪拍在桌上，使者团当场安静。';
    writeFileSync(join(dataDir, 'novel.json'), JSON.stringify(st));
    const before = ctx.calls.length;
    await say(host, '宝宝可以具体讲讲吗 我有点忘记了');
    const systems = ctx.calls.slice(before).map((c) => (c.messages || []).filter((m) => m.role === 'system')
      .map((m) => (m.content || []).map((x) => x.text || '').join(''))
      .join('\n')).join('\n');
    assert.match(systems, /你正在读的这本的剧情/, '追问剧情时要把她自己记的那章递过去');
    assert.match(systems, /这章真发生的：罗兰把转轮步枪拍在桌上/, '内容要是真笔记，不是书评口气');
  } finally {
    bookReply = false;
  }
});

test('聊剧情：直接要书名也能拿到真情节', async () => {
  const { dataDir, host, ctx } = setup();
  recordChapter(dataDir, {
    ...BOOK, index: 2, title: '第三章 雷霆', at: T + 2,
    digest: '罗兰用转轮步枪吓住了使者团。', plot: '使者团被压住。',
    event: { name: '王都商人' }, arcSummary: '罗兰借雷霆的名头在王都做生意。',
  });
  const st = JSON.parse(readFileSync(join(dataDir, 'novel.json'), 'utf8'));
  st.lastNote = '罗兰把转轮步枪拍在桌上，使者团当场安静。';
  writeFileSync(join(dataDir, 'novel.json'), JSON.stringify(st));
  const before = ctx.calls.length;
  await say(host, '跟我聊聊《放开那个女巫》的剧情');
  const systems = ctx.calls.slice(before).map((c) => (c.messages || []).filter((m) => m.role === 'system')
    .map((m) => (m.content || []).map((x) => x.text || '').join(''))
    .join('\n')).join('\n');
  assert.match(systems, /这章真发生的：罗兰把转轮步枪拍在桌上/);
  assert.match(systems, /当前大事件「王都商人」/, '大事件也给她，剧情才接得上');
});

test('闲聊里的「可以/具体」不再误翻正文', async () => {
  const { host, ctx } = setup();
  const before = ctx.calls.length;
  await say(host, '宝宝可以具体讲讲吗');
  const systems = ctx.calls.slice(before).map((c) => (c.messages || []).filter((m) => m.role === 'system')
    .map((m) => (m.content || []).map((x) => x.text || '').join(''))
    .join('\n')).join('\n');
  assert.doesNotMatch(systems, /你读过的书里真写了的/);
  assert.doesNotMatch(systems, /你正在读的这本的剧情/);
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
  const lore = loadLore(dataDir, BOOK.bookUrl);
  assert.equal(lore.currentArc?.name, '王都商人', '回填也会自动划出大事件');
  assert.ok(lore.characters['罗兰'], '回填也更新人物表');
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

test('真正读一章 + 读完整本：结构化报告进档案，回顾写完就删正文', async () => {
  const { host, dataDir, tick } = setup({ seed: false, chapters: [CHAPTERS[0]] });
  await say(host, '在吗');
  tick(40 * 60e3);
  await host.novel.read();

  const list = recentChapters(dataDir, BOOK.bookUrl, 5);
  assert.equal(list.length, 1);
  assert.equal(list[0].digest, '罗兰用雷霆的名字试探商人，商人当场炸锅。');
  assert.equal(list[0].event, '王都商人');
  assert.match(list[0].plot, /忌惮/);
  assert.equal(list[0].characters[0].name, '罗兰');
  assert.equal(list[0].feel.label, '触动', '这一章的感触和剧情存在一起');
  const lore = loadLore(dataDir, BOOK.bookUrl);
  assert.equal(lore.currentArc.name, '王都商人');
  assert.match(lore.currentArc.summary, /王都做生意/);
  assert.equal(lore.characters['罗兰'].traits, '精于算计');
  assert.match(host.novel.state().lastNote, /雷霆/);

  // 再读一次：目录走到末尾 → 写整书回顾 → 原始章节清空，回顾/人物表还在
  tick(40 * 60e3);
  await host.novel.read();
  assert.equal(recentChapters(dataDir, BOOK.bookUrl, 5).length, 0, '读完原始章节档案已经删掉');
  const after = loadLore(dataDir, BOOK.bookUrl);
  assert.ok(after.finished);
  assert.match(after.finished.review.main, /罗兰/);
  assert.match(after.finished.review.threads, /没交代/);
  assert.ok(host.novel.state().books[BOOK.bookUrl].finishedAt);
});
