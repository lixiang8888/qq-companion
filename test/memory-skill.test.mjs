// 技能记忆：局后学一条能带到下一局的打法，结果由系统绑定，下局只注入一两条。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SKILL_MAX_PER_GAME, createSkills, learnSkill, parseSkill, pruneSkills, renderSkills, skillLines, skillStats,
} from '../src/memory/skill.js';

const at = (d, h = 10) => new Date(2026, 10, d, h, 0, 0).getTime();
const NOW = at(9, 21);
const lose = { victory: false, reason: 'timeout', decisions: 15 };
const win = { victory: true, reason: 'victory', decisions: 7 };

test('从局后感想里剥出 [学到:…]', () => {
  const got = parseSkill('「点底行中间」那一下真解气。[玩:爽 2]\n[学到:先按行从上往下消，第一行定了别回头]');
  assert.equal(got.skill, '先按行从上往下消，第一行定了别回头');
  assert.equal(got.text, '「点底行中间」那一下真解气。[玩:爽 2]', '感想正文不动');
  assert.deepEqual(parseSkill('[学到:没有]'), { text: '', skill: '' });
  assert.deepEqual(parseSkill('没写就没有'), { text: '没写就没有', skill: '' });
});

test('学一条：和这局的真实结果绑在一起', () => {
  const r = learnSkill(createSkills(NOW), {
    gameId: 'lightsout', title: '点灯', text: '先按行消', at: NOW, result: lose,
  });
  const lesson = r.state.games.lightsout.lessons[0];
  assert.equal(lesson.text, '先按行消');
  assert.equal(lesson.result.victory, false);
  assert.equal(lesson.result.reason, 'timeout');
  assert.equal(lesson.wins, 0);
  assert.equal(r.added.text, '先按行消');
});

test('同一招再出现：合并成一条；赢过的记下赢过，输的那局不抹掉', () => {
  let s = learnSkill(createSkills(NOW), { gameId: 'g', text: '先按行消', at: NOW, result: lose }).state;
  s = learnSkill(s, { gameId: 'g', text: '先按行消', at: NOW + 1, result: lose }).state;
  assert.equal(s.games.g.lessons.length, 1);
  assert.equal(s.games.g.lessons[0].uses, 2);
  s = learnSkill(s, { gameId: 'g', text: '先按行消', at: NOW + 2, result: win }).state;
  assert.equal(s.games.g.lessons.length, 1);
  assert.equal(s.games.g.lessons[0].wins, 1);
  assert.equal(s.games.g.lessons[0].result.victory, true);
});

test('每款游戏有上限：先丢输了且最旧的', () => {
  let s = createSkills(NOW);
  const first = '走一甲';
  for (let i = 0; i < SKILL_MAX_PER_GAME + 2; i += 1) {
    // 每条用不同的字，免得被「同一招」合并
    const text = `走${String.fromCharCode(0x4e00 + i)}${String.fromCharCode(0x6000 + i)}`;
    s = learnSkill(s, { gameId: 'g', text, at: NOW + i, result: lose }).state;
  }
  assert.equal(s.games.g.lessons.length, SKILL_MAX_PER_GAME);
  assert.equal(s.games.g.lessons.some((l) => l.text === first), false, '最旧的输招先走');
});

test('注入：赢的优先、最多两条；没有就空串', () => {
  let s = learnSkill(createSkills(NOW), { gameId: 'g', text: '输招A', at: NOW - 100, result: lose }).state;
  s = learnSkill(s, { gameId: 'g', text: '赢招B', at: NOW - 2, result: win }).state;
  s = learnSkill(s, { gameId: 'g', text: '输招C', at: NOW - 1, result: lose }).state;
  const lines = skillLines(s, 'g', { now: NOW, max: 2 });
  assert.equal(lines.length, 2);
  assert.equal(lines[0], '赢招B', '赢的排第一');
  assert.match(renderSkills(s, 'g', { now: NOW }), /赢招B/);
  assert.equal(renderSkills(s, 'other', { now: NOW }), '');
});

test('输的招过期（14 天）自动清；赢的留着', () => {
  let s = learnSkill(createSkills(NOW), { gameId: 'g', text: '旧输招', at: NOW - 20 * 86400e3, result: lose }).state;
  s = learnSkill(s, { gameId: 'g', text: '旧赢招', at: NOW - 30 * 86400e3, result: win }).state;
  s = pruneSkills(s, NOW);
  assert.deepEqual(s.games.g.lessons.map((l) => l.text), ['旧赢招']);
});

test('面板统计：几款游戏、几条、几条赢过', () => {
  let s = learnSkill(createSkills(NOW), { gameId: 'g1', title: '点灯', text: '赢招', at: NOW, result: win }).state;
  s = learnSkill(s, { gameId: 'g1', title: '点灯', text: '输招', at: NOW, result: lose }).state;
  const st = skillStats(s, NOW);
  assert.equal(st.total, 2);
  assert.equal(st.games[0].games ?? st.games[0].lessons, 2);
  assert.equal(st.games[0].won, 1);
});

test('20 天前学会、今天还在用的招：不能按「学得早」清掉', () => {
  const old = NOW - 20 * 24 * 3600e3;
  let s = learnSkill(createSkills(old), { gameId: 'g1', title: '点灯', text: '先按行从下往上消', at: old, result: lose }).state;
  // 最近一局又用了同一招（合并只更新 lastAt/uses）
  s = learnSkill(s, { gameId: 'g1', title: '点灯', text: '先按行从下往上消', at: NOW, result: lose }).state;
  const p = pruneSkills(s, NOW);
  assert.equal(p.games.g1?.lessons.length, 1, '还在用的招要留着');
  assert.equal(skillLines(p, 'g1', { now: NOW }).length, 1, '下一局也该注入它');
});
