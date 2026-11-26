// 她挑哪个视频：编号 / 搜关键词 / 挑不出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickPrompt, parsePick, chooseCard } from '../src/bilibili/choose.js';

const CARDS = [
  { bvid: 'BV1aa', title: '第一个视频', up: '甲', durText: '01:00' },
  { bvid: 'BV2bb', title: '第二个视频', up: '乙', durText: '02:00' },
];

test('提示词：候选带编号、标题、UP、时长；允许搜索', () => {
  const p = pickPrompt({ cards: CARDS, moodWord: '心情平常', recentTitles: ['上次看的'] });
  assert.match(p.user, /1\. 第一个视频/);
  assert.match(p.user, /2\. 第二个视频/);
  assert.match(p.user, /搜/);
  assert.match(p.user, /心情平常/);
  assert.match(p.user, /上次看的/);
  assert.ok(p.maxTokens > 0);
});

test('解析：只回编号选对应视频', () => {
  assert.deepEqual(parsePick('2', CARDS), { card: CARDS[1] });
  assert.deepEqual(parsePick('就 1 吧', CARDS), { card: CARDS[0] });
});

test('解析：搜关键词', () => {
  assert.deepEqual(parsePick('搜: 罗翔 刑法', CARDS), { search: '罗翔 刑法' });
  assert.deepEqual(parsePick('搜：猫猫视频', CARDS), { search: '猫猫视频' });
});

test('解析：编号越界/看不懂返回 null', () => {
  assert.equal(parsePick('9', CARDS), null);
  assert.equal(parsePick('都行', CARDS), null);
  assert.equal(parsePick('', CARDS), null);
  assert.equal(parsePick('1', []), null);
});

test('chooseCard：解析失败重问一次，仍不行返回 null', async () => {
  const asked = [];
  const ask = async (p) => { asked.push(p); return asked.length === 1 ? '不知道' : '2'; };
  assert.deepEqual(await chooseCard({ cards: CARDS, ask }), { card: CARDS[1] });
  assert.equal(asked.length, 2);

  const never = async () => '看不懂';
  assert.equal(await chooseCard({ cards: CARDS, ask: never }), null);
  assert.equal(await chooseCard({ cards: [], ask: never }), null);
});

test('chooseCard：ask 抛错也重试，不把整场带崩', async () => {
  let n = 0;
  const ask = async () => { n += 1; if (n === 1) throw new Error('模型超时'); return '1'; };
  assert.deepEqual(await chooseCard({ cards: CARDS, ask }), { card: CARDS[0] });
});
