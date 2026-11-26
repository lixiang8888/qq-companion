// 首页/搜索结果里的视频卡片：读回来、去重、过滤广告占位。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readCards, scrollFeed, searchUrl } from '../src/bilibili/feed.js';

function fakeBrowser(result) {
  const calls = { evals: [] };
  return {
    calls,
    async evaluate(expr) {
      calls.evals.push(expr);
      return typeof result === 'function' ? result(expr) : result;
    },
  };
}

test('读卡片：过滤空项、按 bvid 去重、保留顺序', async () => {
  const raw = [
    { bvid: 'BV1aa', title: 'A', up: 'u', durText: '01:00', playsText: '1 万', href: 'h1' },
    { bvid: '', title: '', up: '', durText: '', playsText: '', href: '' },
    { bvid: 'BV1aa', title: 'A 重名', up: 'u', durText: '01:00', playsText: '1 万', href: 'h1' },
    { bvid: 'BV2bb', title: 'B', up: 'v', durText: '02:00', playsText: '2 万', href: 'h2' },
  ];
  const cards = await readCards(fakeBrowser(raw), { limit: 5 });
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((c) => c.bvid), ['BV1aa', 'BV2bb']);
  assert.equal(cards[0].title, 'A');
});

test('读卡片：超过上限截断，没有 bvid 的丢掉', async () => {
  const raw = [
    { bvid: 'BV1', title: 'A', href: 'h1' },
    { bvid: '', title: '没有 bvid', href: 'h2' },
    { bvid: 'BV2', title: 'B', href: 'h3' },
    { bvid: 'BV3', title: 'C', href: 'h4' },
  ];
  const cards = await readCards(fakeBrowser(raw), { limit: 2 });
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((c) => c.bvid), ['BV1', 'BV2']);
});

test('滚动：滚几轮就滚几次，每轮等页面缓一下', async () => {
  const b = fakeBrowser('ok');
  let slept = 0;
  await scrollFeed(b, { sleep: async () => { slept += 1; }, rounds: 2 });
  assert.equal(b.calls.evals.filter((e) => /scrollBy/.test(e)).length, 2);
  assert.equal(slept, 2);
});

test('搜索地址：关键词编码进 URL', () => {
  const url = searchUrl('罗翔 刑法');
  assert.ok(url.startsWith('https://search.bilibili.com/all?keyword='));
  assert.ok(url.includes('%E7%BD%97%E7%BF%94'));
  assert.ok(url.includes('%20'));
});
