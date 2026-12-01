// 全量事件账：只追加、按月分文件、能按时间/类型/关键词翻。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEvent, fileOf, readEvents, searchEvents } from '../src/memory/timeline.js';

const at = (d, h, m = 0) => new Date(2026, 10, d, h, m, 0).getTime();

test('按月切文件；seq 在同一月里递增', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qqc-tl-'));
  appendEvent(dir, { at: at(9, 10), kind: 'novel', text: '第一百五十九章 最有力的说服' });
  appendEvent(dir, { at: at(9, 11), kind: 'novel', text: '第一百六十章 交锋' });
  appendEvent(dir, { at: at(10, 9), kind: 'game', text: '点灯赢了，7 步', refs: { game: 'lightsout' } });
  assert.deepEqual(readdirSync(dir).sort(), ['timeline-2026-11.jsonl']);
  const rows = readEvents(dir);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.kind), ['novel', 'novel', 'game']);
  assert.equal(rows[0].seq, 1);
  assert.equal(rows[1].seq, 2);
  assert.equal(rows[2].seq, 3);
  assert.deepEqual(rows[2].refs, { game: 'lightsout' });
});

test('按时间窗、类型筛；limit 取最后几条', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qqc-tl-'));
  for (let d = 1; d <= 5; d += 1) appendEvent(dir, { at: at(d, 10), kind: d % 2 ? 'game' : 'novel', text: `第 ${d} 天` });
  const games = readEvents(dir, { kinds: ['game'] });
  assert.equal(games.length, 3);
  const win = readEvents(dir, { from: at(2, 0), to: at(4, 13) });
  assert.deepEqual(win.map((r) => r.text), ['第 2 天', '第 3 天', '第 4 天']);
  assert.deepEqual(readEvents(dir, { limit: 2 }).map((r) => r.text), ['第 4 天', '第 5 天']);
});

test('坏行跳过，不把整本账读崩', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qqc-tl-'));
  appendEvent(dir, { at: at(9, 10), kind: 'game', text: '好行' });
  writeFileSync(join(dir, 'timeline-2026-11.jsonl'), `${readFileSync(join(dir, 'timeline-2026-11.jsonl'), 'utf8')}{坏行\n`, 'utf8');
  const rows = readEvents(dir);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, '好行');
});

test('关键词检索：事件账里翻旧事', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qqc-tl-'));
  appendEvent(dir, { at: at(9, 10), kind: 'game', text: '点灯 12 分钟，动了 15 下，时间到了' });
  appendEvent(dir, { at: at(9, 11), kind: 'novel', text: '读完《放开那个女巫》第一百五十九章' });
  const rows = readEvents(dir);
  const hit = searchEvents(rows, '女巫', { now: at(9, 21) });
  assert.equal(hit.length, 1);
  assert.match(hit[0].text, /女巫/);
  assert.deepEqual(searchEvents(rows, '完全不相关的东西'), []);
});

test('fileOf 按月落文件', () => {
  assert.match(fileOf('/x', at(9, 10)), /timeline-2026-11\.jsonl$/);
});
