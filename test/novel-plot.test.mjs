// 读一章要同时留下「感想」和「这一章发生了什么」：聊天能深入聊剧情的原材料。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chapterNotePrompt, noteRead, novelLine, parseBookLookup, parseChapterNote,
} from '../src/novel.js';

const H = 3600e3;
const NOON = new Date(2026, 0, 1, 12, 0, 0).getTime();
const BOOK = { bookUrl: 'http://x/1', name: '放开那个女巫' };

test('解析本章笔记：[本章:…] 剥出来，感想/[读:] 原样留给后面的解析', () => {
  const reply = '「她父亲的名字是雷霆」这名字一出商人都炸了。[本章:罗兰在王都遇到商人，用雷霆的名字试探对方，最后留下一个钩子。]\n[读:触动 2 继续]';
  const out = parseChapterNote(reply);
  assert.match(out.note, /罗兰在王都/);
  assert.doesNotMatch(out.rest, /\[本章/);
  assert.match(out.rest, /\[读:触动 2 继续\]/);
  assert.match(out.rest, /雷霆/);
});

test('解析本章笔记：没写就是空，不硬编；被 token 截断的残片也剥掉', () => {
  assert.equal(parseChapterNote('难看死了。[读:烦 2]').note, '');
  assert.doesNotMatch(parseChapterNote('好看。[本章:罗兰刚进王都').rest, /\[本章/);
});

test('进度里存最近一章的笔记：没跳过才覆盖，跳过保留上一次', () => {
  const s = noteRead({}, {
    now: NOON, book: BOOK, index: 2, title: '第三章', thought: '有点替他不值',
    note: '罗兰用转轮步枪吓住使者团。',
  });
  assert.equal(s.lastNote, '罗兰用转轮步枪吓住使者团。');
  const skipped = noteRead(s, { now: NOON + 1, book: BOOK, index: 3, title: '第四章', skipped: true, note: '不该覆盖' });
  assert.equal(skipped.lastNote, '罗兰用转轮步枪吓住使者团。');
  const next = noteRead(skipped, { now: NOON + 2, book: BOOK, index: 4, title: '第五章', note: '安娜被女巫审判抓走。' });
  assert.equal(next.lastNote, '安娜被女巫审判抓走。');
});

test('注入那一行带上这一章发生了什么，她不用只凭一句感想聊', () => {
  const s = noteRead({}, {
    now: NOON, book: BOOK, index: 2, title: '第三章', thought: '有点替他不值',
    note: '罗兰用转轮步枪吓住使者团。',
  });
  const line = novelLine(s, NOON + 2 * H);
  assert.match(line, /《放开那个女巫》/);
  assert.match(line, /这一章：罗兰用转轮步枪吓住使者团/);
  assert.match(line, /有点替他不值/);
});

test('[书:找 关键词]：在读过的东西里翻', () => {
  assert.deepEqual(parseBookLookup('找 罗兰'), { kind: 'search', keyword: '罗兰' });
  assert.deepEqual(parseBookLookup('搜:雷霆'), { kind: 'search', keyword: '雷霆' });
  assert.deepEqual(parseBookLookup('查 王都商人'), { kind: 'search', keyword: '王都商人' });
  // 旧写法不受影响
  assert.deepEqual(parseBookLookup('目录'), { kind: 'toc' });
  assert.deepEqual(parseBookLookup('第12章'), { kind: 'chapter', index: 11 });
  assert.equal(parseBookLookup('随便看看'), null);
});

test('补笔记的提示词：带书名/章名/正文，要求只写事实', () => {
  const p = chapterNotePrompt({ bookName: '放开那个女巫', title: '第三章', text: '罗兰走进大厅。' });
  assert.match(p, /放开那个女巫/);
  assert.match(p, /第三章/);
  assert.match(p, /罗兰走进大厅/);
  assert.match(p, /\[本章:/);
  assert.match(p, /事实/);
});
