// 读书档案的剧情层：大事件线、人物表、读完后的回顾，以及删正文后还留下的东西。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  finishBook, formatLoreRecall, loadLore, lorePromptBlock, recordChapter, recentChapters, searchLore,
} from '../src/novel-archive.js';

const dir = () => mkdtempSync(join(tmpdir(), 'qqc-novel-lore-'));
const BOOK = { bookUrl: 'http://x/1', name: '放开那个女巫' };
const T = 1000;

const entry = (index, over = {}) => ({
  ...BOOK, index, num: index + 1, title: `第${index + 1}章`, at: T + index,
  text: '正文', ...over,
});

test('记一章：当前大事件、事件进展、小事件都进 lore', () => {
  const d = dir();
  const r = recordChapter(d, entry(0, {
    event: { name: '王都商人', isNew: false },
    note: '罗兰用雷霆的名字试探商人。',
    plot: '让商人忌惮雷霆；钩子女巫下落。',
    arcSummary: '罗兰开始借雷霆的名头在王都做生意。',
    characters: [{ name: '罗兰', identity: '王子', traits: '精于算计', relation: '主动设套' }],
  }));
  assert.equal(r.lore.currentArc.name, '王都商人');
  assert.match(r.lore.currentArc.summary, /王都做生意/);
  assert.equal(r.lore.currentArc.events.length, 1);
  assert.equal(r.lore.characters['罗兰'].traits, '精于算计');
  assert.equal(r.lore.characters['罗兰'].lastIndex, 0);
  // 正文也存着
  assert.equal(recentChapters(d, BOOK.bookUrl, 5).length, 1);
});

test('同一大事件接着读：进展覆盖、人物只更新变化、不新开一段', () => {
  const d = dir();
  recordChapter(d, entry(0, {
    event: { name: '王都商人' }, note: '第一小节', arcSummary: '开始做生意。',
    characters: [{ name: '罗兰', identity: '王子', traits: '精于算计', relation: '主动设套' }],
  }));
  recordChapter(d, entry(1, {
    event: { name: '王都商人' }, note: '第二小节', arcSummary: '商人开始站队。',
    characters: [{ name: '罗兰', traits: '精于算计，敢赌' }],
  }));
  const lore = loadLore(d, BOOK.bookUrl);
  assert.equal(lore.currentArc.name, '王都商人');
  assert.equal(lore.currentArc.startIndex, 0);
  assert.equal(lore.currentArc.endIndex, 1);
  assert.equal(lore.currentArc.events.length, 2);
  assert.match(lore.currentArc.summary, /商人开始站队/);
  assert.equal(lore.characters['罗兰'].traits, '精于算计，敢赌', '人物字段被更新');
  assert.equal(lore.characters['罗兰'].identity, '王子', '没提供的字段保留');
  assert.deepEqual(lore.arcs, [], '还没换事件');
});

test('换大事件：上一段收进 arcs，新的一段开始', () => {
  const d = dir();
  recordChapter(d, entry(0, { event: { name: '王都商人' }, note: '旧事件', arcSummary: '做生意。' }));
  recordChapter(d, entry(1, { event: { name: '女巫审判', isNew: true }, note: '安娜被抓。', arcSummary: '审判开场。' }));
  const lore = loadLore(d, BOOK.bookUrl);
  assert.equal(lore.arcs.length, 1);
  assert.equal(lore.arcs[0].name, '王都商人');
  assert.equal(lore.arcs[0].endIndex, 0);
  assert.equal(lore.currentArc.name, '女巫审判');
  assert.equal(lore.currentArc.startIndex, 1);
});

test('人物表有上限：只留最近出现的，不无限长', () => {
  const d = dir();
  for (let i = 0; i < 40; i += 1) {
    recordChapter(d, entry(i, {
      event: { name: '一段' },
      characters: [{ name: `路人${i}`, identity: '路人' }],
    }));
  }
  const lore = loadLore(d, BOOK.bookUrl);
  assert.equal(Object.keys(lore.characters).length, 30);
  assert.ok(lore.characters['路人39']);
  assert.ok(!lore.characters['路人0']);
});

test('读完：回顾存进 lore，正文删掉，但大事件/人物/回顾还能翻', () => {
  const d = dir();
  recordChapter(d, entry(0, {
    event: { name: '王都商人' }, note: '罗兰用雷霆的名字试探商人。', arcSummary: '罗兰在王都做生意。',
    characters: [{ name: '罗兰', identity: '王子', traits: '精于算计', relation: '和商人周旋' }],
  }));
  finishBook(d, BOOK.bookUrl, {
    at: T + 10,
    review: {
      main: '罗兰借雷霆的名头在王都立足。',
      people: '罗兰变得更敢赌；商人站队。',
      threads: '女巫下落没交代。',
      feel: '这段看得挺爽。',
    },
  });
  const lore = loadLore(d, BOOK.bookUrl);
  assert.ok(lore.finished);
  assert.match(lore.finished.review.main, /雷霆/);
  assert.equal(recentChapters(d, BOOK.bookUrl, 5).length, 0, '正文档案已清空');
  // 回顾和人物表还能被翻到
  const hits = searchLore(d, BOOK.bookUrl, '罗兰 雷霆', { limit: 3 });
  assert.ok(hits.length >= 1);
  assert.match(formatLoreRecall(hits), /《放开那个女巫》/);
});

test('给她读下一章用的材料：当前事件、进展、人物表、最近读过的', () => {
  const d = dir();
  recordChapter(d, entry(0, {
    event: { name: '王都商人' }, note: '罗兰用雷霆的名字试探商人。', arcSummary: '罗兰在王都做生意。',
    characters: [{ name: '罗兰', identity: '王子', traits: '精于算计', relation: '和商人周旋' }],
  }));
  const block = lorePromptBlock(d, BOOK.bookUrl);
  assert.match(block, /当前大事件：王都商人/);
  assert.match(block, /罗兰在王都做生意/);
  assert.match(block, /罗兰/);
  assert.match(block, /最近读过/);
});

test('找东西：人物/大事件都能被关键词翻到', () => {
  const d = dir();
  recordChapter(d, entry(0, {
    event: { name: '王都商人' },
    characters: [{ name: '安娜', identity: '女巫', traits: '倔强，怕火', relation: '被审判' }],
  }));
  const byName = searchLore(d, BOOK.bookUrl, '安娜 怕火', { limit: 2 });
  assert.ok(byName.some((h) => h.kind === 'character' && h.title === '安娜'));
  const byArc = searchLore(d, BOOK.bookUrl, '王都商人', { limit: 2 });
  assert.ok(byArc.some((h) => h.kind === 'arc' && h.title === '王都商人'));
});
