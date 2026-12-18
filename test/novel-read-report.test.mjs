// 读一章的结构化报告：大事件/小事件/人物/情节/事件进展，和感想分开。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReadReport } from '../src/novel.js';

const LINE = (s) => s;

test('解析：大事件沿用、本章小事件、人物、情节、事件进展', () => {
  const reply = [
    LINE('[大事件:王都商人]'),
    LINE('[本章:罗兰用雷霆的名字试探商人，商人当场炸锅，场面压住。]'),
    LINE('[情节:让商人忌惮「雷霆」；钩子：女巫下落。]'),
    LINE('[人物:罗兰|王子/穿越者|精于算计，敢赌|这章主动设套拿商人立威]'),
    LINE('[人物:商人|王都商人|趋利，怕死|被雷霆名头震住，转向讨好]'),
    LINE('[事件进展:罗兰开始借「雷霆」的名头在王都做生意，商人开始站队。]'),
    LINE('「雷霆」这名字一出我也有点爽。[读:触动 2 继续]'),
  ].join('\n');
  const r = parseReadReport(reply);
  assert.equal(r.event.name, '王都商人');
  assert.equal(r.event.isNew, false);
  assert.match(r.chapter, /雷霆/);
  assert.match(r.plot, /钩子/);
  assert.equal(r.characters.length, 2);
  assert.deepEqual(r.characters[0], {
    name: '罗兰', identity: '王子/穿越者', traits: '精于算计，敢赌', relation: '这章主动设套拿商人立威',
  });
  assert.equal(r.characters[1].name, '商人');
  assert.equal(r.characters[1].traits, '趋利，怕死');
  assert.match(r.arcSummary, /王都做生意/);
  assert.doesNotMatch(r.rest, /\[大事件|\[本章|\[人物|\[情节|\[事件进展/);
  assert.match(r.rest, /\[读:触动 2 继续\]/);
  assert.match(r.rest, /「雷霆」这名字/);
});

test('解析：新大事件用 [大事件:新|名称]，没写事件就不换段', () => {
  const fresh = parseReadReport('[大事件:新|女巫审判]\n[本章:安娜被抓。]');
  assert.equal(fresh.event.isNew, true);
  assert.equal(fresh.event.name, '女巫审判');
  assert.equal(parseReadReport('[本章:只是过渡。]').event.name, '');
});

test('解析：标签被 token 截断的残片剥掉，感想不留垃圾', () => {
  const r = parseReadReport('好看。[本章:罗兰刚进王都\n[人物:罗兰|王子');
  assert.equal(r.chapter, '罗兰刚进王都');
  assert.doesNotMatch(r.rest, /\[本章|\[人物/);
});

test('解析：兼容老格式 [本章:…]（没有大事件/人物也能用）', () => {
  const r = parseReadReport('「那封信」看得发闷。[本章:他等了一夜没睡。]\n[读:闷 2]');
  assert.equal(r.chapter, '他等了一夜没睡。');
  assert.deepEqual(r.characters, []);
  assert.match(r.rest, /\[读:闷 2\]/);
});

test('解析：没闭合的标签不会留在感想里，也不会吞掉后面闭合的同类标签', () => {
  const r = parseReadReport('好看。[本章:罗兰刚进王都\n[人物:罗兰|王子|冷静]\n[读:触动 2] 后面还记得');
  assert.equal(r.chapter, '罗兰刚进王都');
  assert.equal(r.characters.length, 1);
  assert.equal(r.characters[0].traits, '冷静');
  assert.doesNotMatch(r.rest, /\[本章|\[人物/);
  assert.match(r.rest, /\[读:触动 2\]/);
});
