// 语义记忆：从他嘴里学到的长期规矩/偏好，合并、检索、只注入相关的。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SEMANTIC_MAX, addKnowledge, createSemantic, extractSemantic, forgetSemantic, learnSemantic, objectOf,
  pruneSemantic, renderSemantic, sameTopic, selectSemantic,
} from '../src/memory/semantic.js';

const at = (d, h, m = 0) => new Date(2026, 10, d, h, m, 0).getTime();
const NOW = at(9, 21, 0);

test('抽偏好：带「我」的原话才算，转成第三人称、留原话当证据', () => {
  const got = extractSemantic('我不吃香菜。');
  assert.equal(got.length, 1);
  assert.equal(got[0].kind, 'preference');
  assert.equal(got[0].text, '他不吃香菜。');
  assert.equal(got[0].evidence, '我不吃香菜。');
  // 转述别人的偏好不算：句子不是以「我」开头
  assert.deepEqual(extractSemantic('他说我不吃香菜'), []);
  assert.deepEqual(extractSemantic('今天吃了黄焖鸡'), []);
});

test('抽要求：以后/下次/别再…开头的句子记成规矩', () => {
  const got = extractSemantic('以后别叫我宝宝了。');
  assert.equal(got.length, 1);
  assert.equal(got[0].kind, 'rule');
  assert.match(got[0].text, /以后别叫他宝宝/);
  assert.deepEqual(extractSemantic('下次再说吧'), [], '没有「别再/以后要怎样」的口气不算规矩');
});

test('一句话里两件事：分成两条', () => {
  const got = extractSemantic('我不吃香菜。我受不了烟味。');
  assert.equal(got.length, 2);
});

test('同一件事再说一次：合并成一条，不重复占位，后来的更长就用新的', () => {
  let r = learnSemantic(createSemantic(NOW), '我不吃香菜。', { now: at(8, 10), memoryId: 'm1' });
  assert.equal(r.state.records.length, 1);
  assert.equal(r.added.length, 1);
  r = learnSemantic(r.state, '我不吃香菜。', { now: at(9, 10), memoryId: 'm2' });
  assert.equal(r.state.records.length, 1);
  assert.equal(r.state.records[0].hits, 1);
  assert.equal(r.state.records[0].lastSeenAt, at(9, 10));
  r = learnSemantic(r.state, '我不吃香菜和葱。', { now: at(9, 11) });
  assert.equal(r.state.records.length, 1);
  assert.match(r.state.records[0].text, /香菜和葱/);
});

test('知识类单独进：游戏规则这种系统里发生过的事', () => {
  let s = addKnowledge(createSemantic(NOW), { text: '《点灯》：点一盏会翻转自己和上下左右', evidence: '游戏目录', now: NOW }).state;
  assert.equal(s.records.length, 1);
  assert.equal(s.records[0].kind, 'knowledge');
  assert.equal(s.records[0].source, 'seen');
  s = addKnowledge(s, { text: '《点灯》：点一盏会翻转自己和上下左右', now: NOW + 1 }).state;
  assert.equal(s.records.length, 1, '同一个知识点不重复记');
});

test('检索：只注入和他这句相关的，没有相关就一条不注入', () => {
  let s = learnSemantic(createSemantic(NOW), '我不吃香菜。', { now: NOW }).state;
  s = learnSemantic(s, '我讨厌烟味。', { now: NOW }).state;
  const hit = selectSemantic(s, { query: '今晚吃香菜吗', now: NOW });
  assert.equal(hit.picks.length, 1);
  assert.match(hit.text, /不吃香菜/);
  const none = selectSemantic(s, { query: '今天天气不错', now: NOW });
  assert.equal(none.picks.length, 0);
  assert.equal(none.text, '');
  assert.equal(renderSemantic(s, { query: '烟味', now: NOW }).includes('烟味'), true);
});

test('上限：满了丢最旧的，新学的不丢', () => {
  let s = createSemantic(NOW);
  const made = [];
  for (let i = 0; i < SEMANTIC_MAX + 5; i += 1) {
    // 每条两个字都不同，免得被「同一件事」合并掉
    const text = `知识${String.fromCharCode(0x4e00 + i)}${String.fromCharCode(0x6000 + i)}`;
    made.push(text);
    s = addKnowledge(s, { text, now: NOW + i, importance: 50 }).state;
  }
  assert.equal(s.records.length, SEMANTIC_MAX);
  assert.equal(s.records.some((r) => r.text === made[made.length - 1]), true, '新学的不丢');
  assert.equal(s.records.some((r) => r.text === made[0]), false, '最旧的先走');
});

test('同一件事的朴素判断（二元组重合度）', () => {
  assert.equal(sameTopic('他不吃香菜', '我不吃香菜'), true);
  assert.equal(sameTopic('他不吃香菜', '他喜欢猫'), false);
});

test('对什么：偏好句里取对象，「喜欢吃」的吃不是对象', () => {
  assert.equal(objectOf('他不吃香菜'), '香菜');
  assert.equal(objectOf('他不喜欢香菜了'), '香菜');
  assert.equal(objectOf('他讨厌吃香菜。'), '香菜');
  assert.equal(objectOf('他受不了烟味'), '烟味');
  assert.equal(objectOf('他对花生过敏'), '花生');
  assert.equal(objectOf('《点灯》：点一盏会翻转自己和上下左右'), '');
});

test('改口：同一件东西以最新说法为准，不并存两条打架的', () => {
  let s = learnSemantic(createSemantic(NOW), '我不吃香菜。', { now: at(8, 10), memoryId: 'm1' }).state;
  s = learnSemantic(s, '我不喜欢香菜了。', { now: at(9, 10), memoryId: 'm2' }).state;
  assert.equal(s.records.length, 1, '同一件东西只留一条');
  assert.equal(s.records[0].text, '他不喜欢香菜了。');
  assert.equal(s.records[0].evidence, '我不喜欢香菜了。');
  const hit = selectSemantic(s, { query: '晚上吃香菜吗', now: NOW });
  assert.match(hit.text, /不喜欢香菜/);
  assert.doesNotMatch(hit.text, /不吃香菜/, '旧的「不吃」不能还挂着');
});

test('改口：说回喜欢也只剩最新那条', () => {
  let s = learnSemantic(createSemantic(NOW), '我不吃香菜。', { now: at(8, 10) }).state;
  s = learnSemantic(s, '我喜欢吃香菜。', { now: at(9, 10) }).state;
  assert.equal(s.records.length, 1);
  assert.match(s.records[0].text, /喜欢吃香菜/);
});

test('删掉一条：玩笑被记成规矩了，面板能清掉', () => {
  let s = learnSemantic(createSemantic(NOW), '我不吃香菜。', { now: NOW }).state;
  s = learnSemantic(s, '我讨厌烟味。', { now: NOW }).state;
  const id = s.records.find((r) => /香菜/.test(r.text)).id;
  const after = forgetSemantic(s, id);
  assert.equal(after.records.length, 1);
  assert.equal(after.records.some((r) => /香菜/.test(r.text)), false);
  assert.equal(forgetSemantic(s, '').records.length, 2, '空 id 不删东西');
});
