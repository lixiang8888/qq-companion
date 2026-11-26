// 读书档案：每章存「剧情笔记 + 正文」，能按关键词翻出真原文；每本只留最近 N 章。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHAPTER_KEEP, appendChapter, formatRecall, hasMetaMatch, recentChapters, searchBooks, searchChapters,
} from '../src/novel-archive.js';

const dir = () => mkdtempSync(join(tmpdir(), 'qqc-novel-arch-'));
const BOOK = { bookUrl: 'http://x/1', name: '放开那个女巫' };

const chapter = (index, over = {}) => ({
  ...BOOK, index, num: index + 1, title: `第${index + 1}章`, at: 1000 + index,
  digest: '', text: '', ...over,
});

test('存一章：正文和剧情笔记都在，重复章覆盖不重复', () => {
  const d = dir();
  appendChapter(d, chapter(0, { title: '第一章 罗兰', digest: '罗兰发现自己穿越成了王子。', text: '罗兰睁开眼睛，看见中世纪的天花板。' }));
  appendChapter(d, chapter(1, { title: '第二章 安娜', digest: '安娜被女巫审判抓走。', text: '安娜被绑在木桩上，火把已经点燃。' }));
  assert.equal(recentChapters(d, BOOK.bookUrl, 5).length, 2);
  appendChapter(d, chapter(1, { title: '第二章 安娜（修订）', text: '安娜被绑在木桩上，火把已经点燃。' }));
  const list = recentChapters(d, BOOK.bookUrl, 5);
  assert.equal(list.length, 2);
  assert.equal(list[1].title, '第二章 安娜（修订）');
});

test(`只留最近 ${CHAPTER_KEEP} 章：旧的自动清掉`, () => {
  const d = dir();
  for (let i = 0; i < CHAPTER_KEEP + 3; i += 1) appendChapter(d, chapter(i), { keep: CHAPTER_KEEP, text: `第 ${i} 章正文` });
  const list = recentChapters(d, BOOK.bookUrl, CHAPTER_KEEP + 10);
  assert.equal(list.length, CHAPTER_KEEP);
  assert.equal(list[0].index, 3, '最旧的三章被清掉');
  assert.equal(list.at(-1).index, CHAPTER_KEEP + 2);
});

test('按人名翻：找到那一章的原文片段和笔记', () => {
  const d = dir();
  appendChapter(d, chapter(0, { text: '罗兰走进王都的大厅，商人们正在低声交谈。' }));
  appendChapter(d, chapter(1, { digest: '罗兰用转轮步枪吓住了使者团。', text: '罗兰把转轮步枪拍在桌上，屋里一下安静了。' }));
  appendChapter(d, chapter(2, { text: '夜莺在城外的小路上等他。' }));
  const hits = searchChapters(d, BOOK.bookUrl, '罗兰的枪是怎么吓住使者的', { limit: 2 });
  assert.equal(hits.length, 2);
  assert.ok(hits[0].snippet.includes('步枪'), '先命中更相关的那章');
  assert.equal(hits[0].index, 1);

  const byName = searchChapters(d, BOOK.bookUrl, '夜莺', { limit: 2 });
  assert.equal(byName.length, 1);
  assert.equal(byName[0].index, 2);
  assert.match(byName[0].snippet, /夜莺/);
});

test('翻不到就返回空；与书无关的词不硬凑', () => {
  const d = dir();
  appendChapter(d, chapter(0, { text: '罗兰走进王都的大厅。' }));
  assert.deepEqual(searchChapters(d, BOOK.bookUrl, '今天中午吃什么', { limit: 2 }), []);
  assert.deepEqual(searchChapters(d, BOOK.bookUrl, '', { limit: 2 }), []);
});

test('跨书翻：按书分别搜，结果带书名', () => {
  const d = dir();
  const a = { bookUrl: 'http://x/1', name: '放开那个女巫' };
  const b = { bookUrl: 'http://x/2', name: '遮天' };
  appendChapter(d, { ...a, index: 0, title: '第一章', text: '罗兰走进王都。' });
  appendChapter(d, { ...b, index: 0, title: '第一章', text: '叶凡在青铜古棺里醒来。' });
  const hits = searchBooks(d, [a, b], '叶凡 青铜古棺', { limit: 2 });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].bookName, '遮天');
});

test('触发判据：人名出现在标题/笔记里才算「聊到书了」，闲聊词不算', () => {
  const d = dir();
  appendChapter(d, chapter(1, { digest: '罗兰用转轮步枪吓住了使者团。', text: '罗兰把枪拍在桌上。' }));
  assert.equal(hasMetaMatch(d, BOOK.bookUrl, '你还记得罗兰吗'), true);
  assert.equal(hasMetaMatch(d, BOOK.bookUrl, '今天中午吃什么'), false);
  assert.equal(hasMetaMatch(d, 'http://x/none', '罗兰'), false);
});

test('拼进上下文：有书名、章、笔记、原文，有上限', () => {
  const d = dir();
  appendChapter(d, chapter(1, { digest: '罗兰用枪吓住使者。', text: '罗兰把转轮步枪拍在桌上。' }));
  const hits = searchChapters(d, BOOK.bookUrl, '罗兰', { limit: 1 }).map((h) => ({ ...h, bookName: BOOK.name }));
  const text = formatRecall(hits);
  assert.match(text, /【你读过的书里真写了的】/);
  assert.match(text, /《放开那个女巫》/);
  assert.match(text, /你的笔记：罗兰用枪吓住使者/);
  assert.match(text, /原文：罗兰把转轮步枪/);
  assert.ok(text.length <= 700);
  assert.equal(formatRecall([]), '');
});
